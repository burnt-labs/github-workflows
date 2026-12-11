// The release graph: which burnt-labs repository publishes what, and which
// repositories consume it. `release-graph.jsonc` at the repository root is the
// reviewable source; this file validates it and computes the read-only drift
// report (consumer pins behind the upstream's published version).
//
// Nothing here writes anywhere. Pins move through each consumer's Dependabot
// configuration (AGENTS.md: workflows never commit or push); this report is
// what shows whether they did. All network access goes through an injected
// `source`, so the logic is tested without the network.
import fs from "node:fs";
import path from "node:path";
import { getNodeValue, parseTree } from "jsonc-parser";
import semver from "semver";

const repoName = /^[A-Za-z0-9_.-]+$/;
const npmName = /^@[a-z0-9-~][a-z0-9-._~]*\/[a-z0-9-~][a-z0-9-._~]*$/;
const repoPath = /^(?!\/)(?!.*\.\.)[A-Za-z0-9_.@/+-]+$/;
const distTag = /^[a-z][a-z0-9-]*$/;
const edgeKinds = ["dispatch", "bump-pr", "manual"];
const checkTypes = ["npm", "cask", "cargo-git-rev"];
const dependencyFields = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];
const lockfileNames = [
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];

function check(condition, message) {
  if (!condition) throw new Error(`Release graph ${message}`);
}

function object(value, keys, label) {
  check(
    value && typeof value === "object" && !Array.isArray(value),
    `${label} must be an object`,
  );
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  check(unknown.length === 0, `${label} has unknown fields: ${unknown}`);
}

function text(value, pattern, label) {
  check(
    typeof value === "string" && pattern.test(value),
    `${label} is invalid`,
  );
}

function list(value, label) {
  check(Array.isArray(value) && value.length > 0, `${label} must be a list`);
}

function validateArtifact(artifact, label) {
  object(artifact, ["type", "name", "track", "path"], label);
  if (artifact.type === "npm") {
    text(artifact.name, npmName, `${label}.name`);
    if (artifact.track !== undefined)
      text(artifact.track, distTag, `${label}.track`);
    check(artifact.path === undefined, `${label}.path is for casks only`);
  } else if (artifact.type === "github-release") {
    check(
      artifact.name === undefined &&
        artifact.track === undefined &&
        artifact.path === undefined,
      `${label}: a github-release artifact takes no other fields`,
    );
  } else {
    check(false, `${label}.type must be npm or github-release`);
  }
}

function validateCheck(value, edge, nodes, label) {
  object(value, ["type", "artifact", "manifests", "path", "crate"], label);
  check(
    checkTypes.includes(value.type),
    `${label}.type must be ${checkTypes.join(", ")}`,
  );
  const origin = nodes[edge.from];
  if (value.type === "npm") {
    check(
      origin.artifacts.some(
        (a) => a.type === "npm" && a.name === value.artifact,
      ),
      `${label}.artifact must be an npm artifact of ${edge.from}`,
    );
    list(value.manifests, `${label}.manifests`);
    for (const manifest of value.manifests) {
      text(manifest, repoPath, `${label}.manifests entry`);
      check(
        path.posix.basename(manifest) === "package.json",
        `${label}.manifests entries must name package.json files`,
      );
    }
    check(
      value.path === undefined && value.crate === undefined,
      `${label}: an npm check takes artifact and manifests only`,
    );
  } else {
    check(
      origin.artifacts.some((a) => a.type === "github-release"),
      `${label} needs ${edge.from} to publish a github-release`,
    );
    text(value.path, repoPath, `${label}.path`);
    check(value.manifests === undefined, `${label}.manifests is for npm`);
    check(value.artifact === undefined, `${label}.artifact is for npm`);
    if (value.type === "cargo-git-rev")
      text(value.crate, /^[A-Za-z0-9_-]+$/, `${label}.crate`);
    else check(value.crate === undefined, `${label}.crate is for cargo`);
  }
}

export function validateGraph(graph) {
  object(graph, ["schemaVersion", "owner", "nodes", "edges"], "graph");
  check(graph.schemaVersion === 1, "schemaVersion must be 1");
  text(graph.owner, repoName, "owner");
  object(graph.nodes, Object.keys(graph.nodes ?? {}), "nodes");
  check(Object.keys(graph.nodes).length > 0, "nodes must not be empty");
  for (const [name, node] of Object.entries(graph.nodes)) {
    text(name, repoName, `node name ${name}`);
    object(node, ["artifacts", "notes"], `nodes.${name}`);
    list(node.artifacts, `nodes.${name}.artifacts`);
    node.artifacts.forEach((artifact, index) =>
      validateArtifact(artifact, `nodes.${name}.artifacts[${index}]`),
    );
  }
  list(graph.edges, "edges");
  const seen = new Set();
  graph.edges.forEach((edge, index) => {
    const label = `edges[${index}]`;
    object(edge, ["from", "to", "kind", "via", "check", "notes"], label);
    check(graph.nodes[edge.from], `${label}.from must name a node`);
    text(edge.to, repoName, `${label}.to`);
    check(edge.to !== edge.from, `${label} must not point at itself`);
    check(
      edgeKinds.includes(edge.kind),
      `${label}.kind must be ${edgeKinds.join(", ")}`,
    );
    if (edge.via !== undefined) text(edge.via, repoPath, `${label}.via`);
    if (edge.notes !== undefined)
      check(typeof edge.notes === "string", `${label}.notes must be text`);
    if (edge.check !== undefined)
      validateCheck(edge.check, edge, graph.nodes, `${label}.check`);
    check(
      edge.kind !== "bump-pr" || edge.check,
      `${label}: a bump-pr edge needs a check, or nothing can report its drift`,
    );
    const key = JSON.stringify([
      edge.from,
      edge.to,
      edge.kind,
      edge.via,
      edge.check?.type,
      edge.check?.artifact,
      edge.check?.path,
    ]);
    check(!seen.has(key), `${label} duplicates an earlier edge`);
    seen.add(key);
  });
  return graph;
}

export function parseGraph(source, label = "release-graph.jsonc") {
  const errors = [];
  const tree = parseTree(source, errors, { allowTrailingComma: true });
  check(errors.length === 0 && tree, `${label} is not valid JSONC`);
  return validateGraph(getNodeValue(tree));
}

export function loadGraph(file) {
  return parseGraph(fs.readFileSync(file, "utf8"), path.basename(file));
}

// Every version of `name` a lockfile resolves, whatever the lockfile's
// format. A binary lockfile (bun.lockb) cannot be read and returns null, so
// the report says "unreadable" rather than guessing.
export function lockedVersions(lockfile, content, name) {
  const base = path.posix.basename(lockfile);
  const found = new Set();
  const add = (version) => {
    const clean = semver.valid(version);
    if (clean) found.add(clean);
  };
  const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  if (base === "bun.lockb") return null;
  if (base === "package-lock.json") {
    const lock = JSON.parse(content);
    for (const [key, value] of Object.entries(lock.packages ?? {}))
      if (
        key === `node_modules/${name}` ||
        key.endsWith(`/node_modules/${name}`)
      )
        add(value.version);
    const walk = (deps) => {
      for (const [key, value] of Object.entries(deps ?? {})) {
        if (key === name) add(value.version);
        walk(value.dependencies);
      }
    };
    walk(lock.dependencies);
  } else if (base === "yarn.lock") {
    for (const block of content.split(/\n\s*\n/)) {
      const header = block.split("\n").find((line) => !line.startsWith("#"));
      if (!header || !new RegExp(`(^|[\\s",])"?${escaped}@`).test(header))
        continue;
      const version = block.match(/^\s+version:?\s+"?([^"\s]+)"?/m);
      if (version) add(version[1]);
    }
  } else {
    // pnpm v6-v9 (`name@1.2.3`, with or without a leading slash or a peer
    // suffix), pnpm v5 (`/name/1.2.3:`), and bun.lock (`"name@1.2.3"`).
    const at = new RegExp(`(?:^|[\\s'"/])${escaped}@(\\d[^\\s'":(),]*)`, "gm");
    for (const match of content.matchAll(at)) add(match[1]);
    const slash = new RegExp(`(?:^|\\s)/${escaped}/(\\d[^\\s'":(_]*)`, "gm");
    for (const match of content.matchAll(slash)) add(match[1]);
  }
  return [...found].sort(semver.compare);
}

function findLockfile(paths, manifest) {
  let directory = path.posix.dirname(manifest);
  for (;;) {
    for (const name of lockfileNames) {
      const candidate =
        directory === "." ? name : path.posix.join(directory, name);
      if (paths.has(candidate)) return candidate;
    }
    if (directory === ".") return null;
    directory = path.posix.dirname(directory);
  }
}

// Classify one manifest spec against the tracked published version.
// `pin-behind`: the spec excludes the published version; only a change to the
// spec moves it. `lock-behind`: the spec admits it but the lockfile still
// resolves an older version somewhere; the next install or Dependabot run
// moves it. `inverted`: the spec's floor sorts above the published version, so
// semver-driven tools (Dependabot, `npm update`) will never propose it.
export function classifyNpm({ spec, published, locked }) {
  if (/^(workspace|link|file|portal|git|github|https?):/.test(spec))
    return { status: "local", reason: `not a registry spec (${spec})` };
  const range = semver.validRange(spec);
  if (!range) return { status: "unknown", reason: `unparsed spec ${spec}` };
  const floor = semver.minVersion(range);
  const inverted = Boolean(floor && semver.gt(floor, published));
  // npm's own semantics, as npm install applies them: a range admits a
  // prerelease only on the same major.minor.patch as a prerelease it names.
  if (!semver.satisfies(published, range))
    return { status: "pin-behind", inverted };
  // An exact pin is current once the lockfile also resolves the published
  // version, whatever older ones it holds for other workspaces. A lockfile
  // holding only older resolutions is behind its own manifest.
  if (
    semver.valid(spec) &&
    locked?.some((version) => semver.eq(version, published))
  )
    return { status: "current", inverted };
  if (locked === null)
    return { status: "unknown", reason: "lockfile is binary", inverted };
  // Lockfiles are read whole, not per workspace, so any resolution older than
  // the published version counts: something still installs the old one.
  if (locked?.some((version) => semver.lt(version, published)))
    return { status: "lock-behind", inverted };
  return { status: "current", inverted };
}

function readSpec(manifest, name) {
  const found = [];
  for (const field of dependencyFields) {
    const spec = manifest[field]?.[name];
    if (typeof spec === "string") found.push({ field, spec });
  }
  return found;
}

async function npmRows(edge, graph, source, cache) {
  const { artifact, manifests } = edge.check;
  const origin = graph.nodes[edge.from].artifacts.find(
    (a) => a.type === "npm" && a.name === artifact,
  );
  const track = origin.track ?? "latest";
  const tags = await cache(`npm:${artifact}`, () =>
    source.npmDistTags(artifact),
  );
  const published = tags?.[track];
  if (!published)
    throw new Error(`${artifact} has no "${track}" dist-tag on the registry`);
  const repo = await cache(`repo:${edge.to}`, () =>
    source.repository(graph.owner, edge.to),
  );
  const rows = [];
  for (const manifestPath of manifests) {
    const base = {
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
      artifact,
      file: manifestPath,
      published: `${published} (${track})`,
    };
    if (!repo.paths.has(manifestPath)) {
      rows.push({
        ...base,
        status: "error",
        reason: "manifest not on the default branch",
      });
      continue;
    }
    const manifest = JSON.parse(
      await source.file(graph.owner, edge.to, repo.sha, manifestPath),
    );
    const specs = readSpec(manifest, artifact);
    if (specs.length === 0) {
      rows.push({
        ...base,
        status: "error",
        reason: `manifest no longer depends on ${artifact}`,
      });
      continue;
    }
    const lockfile = findLockfile(repo.paths, manifestPath);
    let locked;
    if (lockfile) {
      const content = lockfile.endsWith(".lockb")
        ? ""
        : await cache(`file:${edge.to}:${lockfile}`, () =>
            source.file(graph.owner, edge.to, repo.sha, lockfile),
          );
      locked = lockedVersions(lockfile, content, artifact);
    }
    for (const { field, spec } of specs) {
      const result = classifyNpm({ spec, published, locked });
      rows.push({
        ...base,
        field,
        spec,
        locked:
          locked === undefined ? "no lockfile" : locked?.join(", ") || "-",
        lockfile: lockfile ?? undefined,
        ...result,
      });
    }
  }
  return rows;
}

function stripV(tag) {
  return tag.replace(/^v/, "");
}

async function releaseRows(edge, graph, source, cache) {
  const release = await cache(`release:${edge.from}`, () =>
    source.latestRelease(graph.owner, edge.from),
  );
  if (!release) throw new Error(`${edge.from} has no published release`);
  const repo = await cache(`repo:${edge.to}`, () =>
    source.repository(graph.owner, edge.to),
  );
  const base = {
    from: edge.from,
    to: edge.to,
    kind: edge.kind,
    artifact: `${edge.from} release`,
    file: edge.check.path,
    published: release.tag,
  };
  if (!repo.paths.has(edge.check.path))
    return [
      { ...base, status: "error", reason: "file not on the default branch" },
    ];
  const content = await source.file(
    graph.owner,
    edge.to,
    repo.sha,
    edge.check.path,
  );
  if (edge.check.type === "cask") {
    const version = content.match(/^\s*version\s+"([^"]+)"/m)?.[1];
    if (!version)
      return [{ ...base, status: "error", reason: "no version line in cask" }];
    return [
      {
        ...base,
        spec: version,
        status: version === stripV(release.tag) ? "current" : "pin-behind",
      },
    ];
  }
  const crate = edge.check.crate;
  const line = content
    .split("\n")
    .find((l) => new RegExp(`^\\s*${crate}\\s*=`).test(l));
  const rev = line?.match(/rev\s*=\s*"([0-9a-f]{7,40})"/)?.[1];
  if (!rev)
    return [
      {
        ...base,
        spec: line?.trim() ?? "-",
        status: "error",
        reason: `${crate} is not pinned by rev`,
      },
    ];
  const commit = await cache(`tag:${edge.from}:${release.tag}`, () =>
    source.tagCommit(graph.owner, edge.from, release.tag),
  );
  return [
    {
      ...base,
      spec: rev.slice(0, 12),
      published: `${release.tag} (${commit.slice(0, 12)})`,
      status: commit.startsWith(rev) ? "current" : "pin-behind",
    },
  ];
}

// Read-only drift report. Edges without a check are listed as unchecked so
// the report also says what it does not cover.
export async function driftReport(graph, source) {
  const memo = new Map();
  const cache = (key, load) => {
    if (!memo.has(key)) memo.set(key, Promise.resolve().then(load));
    return memo.get(key);
  };
  const perEdge = await Promise.all(
    graph.edges.map(async (edge) => {
      if (!edge.check)
        return [
          {
            from: edge.from,
            to: edge.to,
            kind: edge.kind,
            status: "unchecked",
            reason: edge.via ? `via ${edge.via}` : undefined,
          },
        ];
      try {
        return edge.check.type === "npm"
          ? await npmRows(edge, graph, source, cache)
          : await releaseRows(edge, graph, source, cache);
      } catch (error) {
        return [
          {
            from: edge.from,
            to: edge.to,
            kind: edge.kind,
            artifact: edge.check.artifact,
            status: "error",
            reason: error.message,
          },
        ];
      }
    }),
  );
  const rows = perEdge.flat();
  const consumers = [...new Set(graph.edges.map((edge) => edge.to))].sort();
  const dependabot = {};
  await Promise.all(
    consumers.map(async (repo) => {
      try {
        const info = await cache(`repo:${repo}`, () =>
          source.repository(graph.owner, repo),
        );
        const file = [".github/dependabot.yml", ".github/dependabot.yaml"].find(
          (p) => info.paths.has(p),
        );
        if (!file) dependabot[repo] = "none";
        else {
          const content = await source.file(graph.owner, repo, info.sha, file);
          dependabot[repo] = /package-ecosystem:\s*["']?npm/.test(content)
            ? "npm"
            : "no npm";
        }
      } catch (error) {
        dependabot[repo] = `error: ${error.message}`;
      }
    }),
  );
  return {
    rows,
    dependabot: Object.fromEntries(consumers.map((r) => [r, dependabot[r]])),
  };
}

const order = {
  error: 0,
  "pin-behind": 1,
  "lock-behind": 2,
  unknown: 3,
  current: 4,
  local: 5,
  unchecked: 6,
};

export function summarize(report) {
  const counts = {};
  for (const row of report.rows)
    counts[row.status] = (counts[row.status] ?? 0) + 1;
  return counts;
}

export function renderMarkdown(report) {
  const cell = (value) => String(value ?? "").replaceAll("|", "\\|");
  const rows = [...report.rows].sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      a.to.localeCompare(b.to) ||
      String(a.file).localeCompare(String(b.file)),
  );
  const counts = summarize(report);
  const lines = [
    "## Release graph drift",
    "",
    Object.entries(counts)
      .sort(([a], [b]) => order[a] - order[b])
      .map(([status, count]) => `${status}: ${count}`)
      .join(" · "),
    "",
    "| Status | From | Consumer | Artifact | File | Spec | Locked | Published | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const notes = [
      row.inverted
        ? "pin sorts above published: Dependabot will not move it"
        : "",
      row.reason ?? "",
      row.field && row.field !== "dependencies" ? row.field : "",
    ]
      .filter(Boolean)
      .join("; ");
    lines.push(
      `| ${[
        row.status,
        row.from,
        row.to,
        row.artifact,
        row.file ? `\`${row.file}\`` : "",
        row.spec,
        row.locked,
        row.published,
        notes,
      ]
        .map(cell)
        .join(" | ")} |`,
    );
  }
  lines.push("", "### Dependabot npm configuration per consumer", "");
  for (const [repo, state] of Object.entries(report.dependabot))
    lines.push(`- ${repo}: ${state}`);
  return lines.join("\n") + "\n";
}
