import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyNpm,
  driftReport,
  loadGraph,
  lockedVersions,
  parseGraph,
  renderMarkdown,
  summarize,
  validateGraph,
} from "../scripts/release-graph.mjs";

const graph = () => ({
  schemaVersion: 1,
  owner: "burnt-labs",
  nodes: {
    xion: { artifacts: [{ type: "github-release" }] },
    "xion.js": {
      artifacts: [
        { type: "npm", name: "@burnt-labs/abstraxion-react" },
        { type: "npm", name: "@burnt-labs/account-management", track: "alpha" },
      ],
    },
  },
  edges: [
    {
      from: "xion",
      to: "xion-types",
      kind: "dispatch",
      via: ".github/workflows/publish-release.yaml",
    },
    {
      from: "xion",
      to: "homebrew-xion",
      kind: "manual",
      check: { type: "cask", path: "Casks/xiond.rb" },
    },
    {
      from: "xion.js",
      to: "app",
      kind: "bump-pr",
      check: {
        type: "npm",
        artifact: "@burnt-labs/abstraxion-react",
        manifests: ["package.json", "apps/web/package.json"],
      },
    },
  ],
});

test("the committed graph validates", () => {
  const committed = loadGraph("release-graph.jsonc");
  assert.ok(committed.edges.length > 0);
});

test("a complete graph validates; unknown fields and bad references fail", () => {
  assert.doesNotThrow(() => validateGraph(graph()));
  const bad = (mutate, message) => {
    const value = graph();
    mutate(value);
    assert.throws(() => validateGraph(value), message);
  };
  bad((g) => (g.extra = 1), /unknown fields/);
  bad((g) => (g.schemaVersion = 2), /schemaVersion/);
  bad((g) => (g.edges[0].from = "nope"), /must name a node/);
  bad((g) => (g.edges[0].kind = "auto"), /kind must be/);
  bad((g) => (g.edges[0].to = "xion"), /itself/);
  bad((g) => delete g.edges[2].check, /needs a check/);
  bad(
    (g) => (g.edges[2].check.artifact = "@burnt-labs/xion-types"),
    /npm artifact of xion.js/,
  );
  bad(
    (g) => (g.edges[2].check.manifests = ["../package.json"]),
    /manifests entry is invalid/,
  );
  bad(
    (g) => (g.edges[2].check.manifests = ["Cargo.toml"]),
    /package.json files/,
  );
  bad((g) => (g.edges[1].check.type = "go"), /check.type must be/);
  bad((g) => g.edges.push({ ...g.edges[0] }), /duplicates/);
  bad((g) => (g.nodes.xion.artifacts = [{ type: "crate" }]), /type must be/);
  bad(
    (g) => (g.edges[1].from = "xion.js"),
    /needs xion.js to publish a github-release/,
  );
});

test("JSONC comments and trailing commas parse; broken JSONC fails", () => {
  const text = JSON.stringify(graph()).replace("{", "{ // comment\n");
  assert.doesNotThrow(() => parseGraph(text.replace(/}$/, ",}")));
  assert.throws(() => parseGraph("{"), /not valid JSONC/);
});

test("lockfile versions are read from every supported format", () => {
  const name = "@burnt-labs/abstraxion-core";
  const pnpm9 = [
    "importers:",
    "  .:",
    "    dependencies:",
    "      '@burnt-labs/abstraxion-core':",
    "        specifier: ^1.0.0-alpha.73",
    "        version: 1.0.0-alpha.74(react@18.3.1)",
    "packages:",
    "  '@burnt-labs/abstraxion-core@1.0.0-alpha.74':",
    "  '@burnt-labs/abstraxion-core@1.0.0-alpha.73(react@18.3.1)':",
    "  '@burnt-labs/abstraxion-core-extra@9.9.9':",
  ].join("\n");
  assert.deepEqual(lockedVersions("pnpm-lock.yaml", pnpm9, name), [
    "1.0.0-alpha.73",
    "1.0.0-alpha.74",
  ]);
  const pnpm6 = "  /@burnt-labs/abstraxion-core@1.0.0-alpha.70:\n";
  assert.deepEqual(lockedVersions("pnpm-lock.yaml", pnpm6, name), [
    "1.0.0-alpha.70",
  ]);
  const pnpm5 = "  /@burnt-labs/abstraxion-core/1.0.0-alpha.60:\n";
  assert.deepEqual(lockedVersions("pnpm-lock.yaml", pnpm5, name), [
    "1.0.0-alpha.60",
  ]);
  const npmLock = JSON.stringify({
    packages: {
      "": { dependencies: { [name]: "^1.0.0-alpha.73" } },
      [`node_modules/${name}`]: { version: "1.0.0-alpha.75" },
      [`node_modules/x/node_modules/${name}`]: { version: "1.0.0-alpha.71" },
      [`node_modules/${name}-extra`]: { version: "9.9.9" },
    },
  });
  assert.deepEqual(lockedVersions("package-lock.json", npmLock, name), [
    "1.0.0-alpha.71",
    "1.0.0-alpha.75",
  ]);
  const yarn1 = [
    `"${name}@^1.0.0-alpha.73":`,
    '  version "1.0.0-alpha.74"',
    "",
    `"${name}-extra@^9":`,
    '  version "9.9.9"',
  ].join("\n");
  assert.deepEqual(lockedVersions("yarn.lock", yarn1, name), [
    "1.0.0-alpha.74",
  ]);
  const berry = `"${name}@npm:^1.0.0-alpha.73":\n  version: 1.0.0-alpha.75\n`;
  assert.deepEqual(lockedVersions("yarn.lock", berry, name), [
    "1.0.0-alpha.75",
  ]);
  const bun = `"${name}": ["${name}@1.0.0-alpha.72", "", {}],`;
  assert.deepEqual(lockedVersions("bun.lock", bun, name), ["1.0.0-alpha.72"]);
  assert.equal(lockedVersions("bun.lockb", "", name), null);
});

test("specs are classified against the published version", () => {
  const c = (spec, locked, published = "1.0.0-alpha.85") =>
    classifyNpm({ spec, published, locked });
  assert.equal(c("1.0.0-alpha.82", ["1.0.0-alpha.82"]).status, "pin-behind");
  assert.equal(c("1.0.0-alpha.85", ["1.0.0-alpha.85"]).status, "current");
  assert.equal(c("^1.0.0-alpha.82", ["1.0.0-alpha.82"]).status, "lock-behind");
  assert.equal(c("^1.0.0-alpha.82", ["1.0.0-alpha.85"]).status, "current");
  assert.equal(
    c("^1.0.0-alpha.82", ["1.0.0-alpha.82", "1.0.0-alpha.85"]).status,
    "lock-behind",
  );
  assert.equal(
    c("1.0.0-alpha.85", ["1.0.0-alpha.82", "1.0.0-alpha.85"]).status,
    "current",
  );
  // An exact pin whose own lockfile still resolves an older version.
  assert.equal(c("1.0.0-alpha.85", ["1.0.0-alpha.82"]).status, "lock-behind");
  assert.equal(c("1.0.0-alpha.85", null).status, "unknown");
  assert.equal(c("1.0.0-alpha.85", undefined).status, "current");
  // npm range semantics: a stable range does not admit a prerelease, and a
  // prerelease range admits only prereleases on its own version tuple.
  assert.equal(c("^25.0.2", ["25.0.2"], "25.1.0-rc.1").status, "pin-behind");
  assert.equal(
    c("^1.0.0-alpha.82", ["1.0.0-alpha.82"], "1.1.0-alpha.1").status,
    "pin-behind",
  );
  assert.equal(c("^25.0.2", ["25.0.2"], "25.1.0").status, "lock-behind");
  assert.equal(c("^1.0.0-alpha.82", undefined).status, "current");
  assert.equal(c("^1.0.0-alpha.82", []).status, "current");
  assert.equal(c("^1.0.0-alpha.82", null).status, "unknown");
  assert.equal(c("workspace:*", []).status, "local");
  assert.equal(c("not a range", []).status, "unknown");
  // xion-types moved from 30.0.0-rc1 to 0.33.x: the old pin sorts above the
  // new release, which semver-driven updaters never propose.
  const inverted = c("30.0.0-rc1", ["30.0.0-rc1"], "0.33.2-202ce1c-3d49b1d");
  assert.equal(inverted.status, "pin-behind");
  assert.equal(inverted.inverted, true);
  assert.equal(c("1.0.0-alpha.82", []).inverted, false);
});

function fakeSource(files, { tags, release, commit } = {}) {
  const calls = [];
  return {
    calls,
    async npmDistTags(name) {
      calls.push(`npm:${name}`);
      return tags?.[name];
    },
    async repository(owner, repo) {
      calls.push(`repo:${repo}`);
      const paths = Object.keys(files[repo] ?? {});
      if (!files[repo]) throw new Error(`${owner}/${repo} is not readable`);
      return { sha: "abc", paths: new Set(paths) };
    },
    async file(owner, repo, sha, path) {
      return files[repo][path];
    },
    async latestRelease() {
      return release;
    },
    async tagCommit() {
      return commit;
    },
  };
}

test("the drift report reads manifests, lockfiles, casks and git revs", async () => {
  const value = graph();
  value.nodes["xion-types"] = {
    artifacts: [
      { type: "npm", name: "@burnt-labs/xion-types" },
      { type: "github-release" },
    ],
  };
  value.edges.push({
    from: "xion-types",
    to: "mob",
    kind: "bump-pr",
    check: {
      type: "cargo-git-rev",
      path: "core/Cargo.toml",
      crate: "xion-types",
    },
  });
  const source = fakeSource(
    {
      app: {
        "package.json": JSON.stringify({
          dependencies: { "@burnt-labs/abstraxion-react": "^1.0.0-alpha.82" },
        }),
        "apps/web/package.json": JSON.stringify({
          devDependencies: { "@burnt-labs/abstraxion-react": "1.0.0-alpha.85" },
        }),
        "pnpm-lock.yaml":
          "  '@burnt-labs/abstraxion-react@1.0.0-alpha.82':\n  '@burnt-labs/abstraxion-react@1.0.0-alpha.85':\n",
        ".github/dependabot.yml": "updates:\n  - package-ecosystem: npm\n",
      },
      "homebrew-xion": {
        "Casks/xiond.rb": 'cask "xiond" do\n  version "33.0.1"\n',
      },
      mob: {
        "core/Cargo.toml":
          'xion-types = { git = "https://github.com/burnt-labs/xion-types", rev = "7adc0ecf16" }\n',
        ".github/dependabot.yml": "updates:\n  - package-ecosystem: cargo\n",
      },
    },
    {
      tags: { "@burnt-labs/abstraxion-react": { latest: "1.0.0-alpha.85" } },
      release: { tag: "v33.0.2" },
      commit: "7adc0ecf1695c5a9540bb02dcd141593da1fdccc",
    },
  );
  const report = await driftReport(value, source);
  const by = (to, file) =>
    report.rows.find((row) => row.to === to && row.file === file);
  assert.equal(by("app", "package.json").status, "lock-behind");
  assert.equal(by("app", "apps/web/package.json").status, "current");
  assert.equal(by("app", "apps/web/package.json").field, "devDependencies");
  assert.equal(by("app", "apps/web/package.json").lockfile, "pnpm-lock.yaml");
  assert.equal(by("homebrew-xion", "Casks/xiond.rb").status, "pin-behind");
  assert.equal(by("mob", "core/Cargo.toml").status, "current");
  assert.equal(
    report.rows.find((row) => row.to === "xion-types").status,
    "unchecked",
  );
  assert.deepEqual(report.dependabot, {
    app: "npm",
    "homebrew-xion": "none",
    mob: "no npm",
    "xion-types": "error: burnt-labs/xion-types is not readable",
  });
  // One registry and one repository read per artifact and consumer.
  assert.equal(source.calls.filter((call) => call === "repo:app").length, 1);
  const markdown = renderMarkdown(report);
  assert.match(markdown, /^## Release graph drift/);
  assert.ok(
    markdown.indexOf("pin-behind") < markdown.indexOf("| current |"),
    "drift sorts before current rows",
  );
});

test("a graph that no longer matches a repository is an error, not drift", async () => {
  const value = graph();
  value.edges = value.edges.slice(2);
  const source = fakeSource(
    {
      app: {
        "package.json": JSON.stringify({ dependencies: {} }),
      },
    },
    { tags: { "@burnt-labs/abstraxion-react": { latest: "1.0.0-alpha.85" } } },
  );
  const report = await driftReport(value, source);
  assert.deepEqual(
    report.rows.map((row) => [row.file, row.status, row.reason]),
    [
      [
        "package.json",
        "error",
        "manifest no longer depends on @burnt-labs/abstraxion-react",
      ],
      ["apps/web/package.json", "error", "manifest not on the default branch"],
    ],
  );
  assert.equal(summarize(report).error, 2);
});

test("a missing dist-tag fails the edge instead of reporting it current", async () => {
  const value = graph();
  value.edges = value.edges.slice(2);
  const source = fakeSource({ app: {} }, { tags: {} });
  const report = await driftReport(value, source);
  assert.equal(report.rows[0].status, "error");
  assert.match(report.rows[0].reason, /no "latest" dist-tag/);
});
