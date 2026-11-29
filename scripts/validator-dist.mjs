// Publishing built release binaries to the validator distribution service
// (burnt-labs/xion-validator-dist: a Worker over a private R2 bucket). The
// consumer declares what to publish in `.github/dist-policy.jsonc`; this file
// owns validation, packaging, upload and verification. The credential is read
// from the environment by the CLI at the last step and never passes through
// policy, logs or consumer commands.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { getNodeValue, parseTree } from "jsonc-parser";

// A Worker request body is capped at 100 MB; stay under it.
export const maxFileBytes = 95 * 1024 * 1024;
const checksumFile = "SHA256SUMS";
const innerChecksumFile = "BINARIES-SHA256SUMS";

const segment = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const environmentName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

function check(condition, message) {
  if (!condition) throw new Error(`Distribution ${message}`);
}

function object(value, keys, label) {
  check(
    value && typeof value === "object" && !Array.isArray(value),
    `${label} must be an object`,
  );
  check(
    Object.keys(value).every((key) => keys.includes(key)),
    `${label} has unknown fields`,
  );
}

function text(value, pattern, label) {
  check(
    typeof value === "string" && pattern.test(value),
    `${label} is invalid`,
  );
}

export function validateDistPolicy(policy) {
  object(
    policy,
    [
      "schemaVersion",
      "repository",
      "baseUrl",
      "adminId",
      "adminTokenSecret",
      "githubEnvironment",
      "tagPattern",
      "artifactPattern",
      "files",
    ],
    "policy",
  );
  check(policy.schemaVersion === 1, "schemaVersion must be 1");
  text(policy.repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repository");
  text(
    policy.baseUrl,
    /^https:\/\/[a-z0-9.-]+$/,
    "baseUrl (a bare https origin)",
  );
  text(policy.adminId, /^[a-z0-9][a-z0-9-]{0,62}$/, "adminId");
  text(policy.adminTokenSecret, /^[A-Z][A-Z0-9_]*$/, "adminTokenSecret");
  check(
    !/^(?:GITHUB_TOKEN|ACTIONS_|GITHUB_)/.test(policy.adminTokenSecret),
    "adminTokenSecret must name a dedicated secret",
  );
  text(policy.githubEnvironment, environmentName, "githubEnvironment");
  check(
    policy.githubEnvironment !== "preview" &&
      !policy.githubEnvironment.startsWith("preview-"),
    "githubEnvironment must not be a preview environment",
  );
  check(typeof policy.tagPattern === "string", "tagPattern must be a string");
  try {
    new RegExp(policy.tagPattern);
  } catch {
    check(false, "tagPattern must be a regular expression");
  }
  check(
    policy.tagPattern.startsWith("^") && policy.tagPattern.endsWith("$"),
    "tagPattern must be anchored with ^ and $",
  );
  text(policy.artifactPattern, /^[A-Za-z0-9_.*-]+$/, "artifactPattern");
  check(
    Array.isArray(policy.files) &&
      policy.files.length > 0 &&
      policy.files.length <= 16,
    "files must list 1 to 16 entries",
  );
  const names = new Set();
  for (const file of policy.files) {
    object(file, ["source", "name", "archive", "member"], "file");
    text(file.source, segment, "file source");
    text(file.name, /^[A-Za-z0-9{][A-Za-z0-9._+{}-]{0,127}$/, "file name");
    check(
      file.name.replaceAll("{tag}", "").match(/[{}]/) === null,
      "file name may only use the {tag} placeholder",
    );
    check(
      ["tar.gz", "none"].includes(file.archive),
      "file archive must be tar.gz or none",
    );
    if (file.archive === "tar.gz") {
      text(file.member, segment, "file member");
      check(
        file.name.endsWith(".tar.gz"),
        "an archived file name must end in .tar.gz",
      );
    } else {
      check(file.member === undefined, "member is only for archived files");
    }
    check(!names.has(file.name), "file names must be unique");
    names.add(file.name);
    check(
      ![checksumFile, innerChecksumFile].includes(file.name),
      "file name collides with a generated checksum file",
    );
  }
  return policy;
}

export function loadDistPolicy(root, policyPath = ".github/dist-policy.jsonc") {
  check(
    typeof policyPath === "string" &&
      /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/.test(policyPath) &&
      !policyPath.split("/").includes(".."),
    "policy path must be repository-relative",
  );
  const resolved = path.resolve(root, policyPath);
  check(
    resolved.startsWith(path.resolve(root) + path.sep),
    "policy path escapes the repository",
  );
  const source = fs.readFileSync(resolved, "utf8");
  const errors = [];
  const tree = parseTree(source, errors, { allowTrailingComma: true });
  check(tree && errors.length === 0, "policy is not valid JSONC");
  return validateDistPolicy(getNodeValue(tree));
}

/**
 * Only a release tag in the policy's repository may publish. A branch, a pull
 * request or another repository never reaches the credential.
 */
export function assertPublishContext(policy, { repository, refType, refName }) {
  check(
    repository === policy.repository,
    `publishes only from ${policy.repository}`,
  );
  check(
    refType === "tag",
    "publishes only from a release tag, not a branch or pull request",
  );
  check(
    new RegExp(policy.tagPattern).test(refName ?? ""),
    "tag does not match the policy tagPattern",
  );
}

export function expandName(template, tag) {
  return template.replaceAll("{tag}", tag);
}

export function planFor(policy) {
  return {
    githubEnvironment: policy.githubEnvironment,
    artifactPattern: policy.artifactPattern,
    adminTokenSecret: policy.adminTokenSecret,
  };
}

function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;)
      hash.update(buffer.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function find(root, name) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.name === name) found.push(full);
    }
  };
  walk(root);
  return found;
}

/**
 * Build the upload set in `outDir`: each declared file (archived reproducibly
 * when asked), SHA256SUMS over what is uploaded, and BINARIES-SHA256SUMS over
 * the archived members. Returns [{ name, file, size, sha256 }].
 */
export function stage(policy, { tag, artifactDir, outDir }) {
  // Names are unique and non-reserved only as templates; a literal name can
  // still equal an expanded one, so check the real output names before
  // anything is written.
  const names = new Set();
  const files = policy.files.map((file) => {
    const name = expandName(file.name, tag);
    check(segment.test(name), `file name ${name} is invalid`);
    check(!names.has(name), "file names must be unique");
    names.add(name);
    check(
      ![checksumFile, innerChecksumFile].includes(name),
      "file name collides with a generated checksum file",
    );
    return { file, name };
  });
  fs.mkdirSync(outDir, { recursive: true });
  const staged = [];
  const inner = [];
  for (const { file, name } of files) {
    const matches = find(artifactDir, file.source);
    check(
      matches.length === 1,
      `expected exactly one ${file.source} in the build artifacts, found ${matches.length}`,
    );
    const target = path.join(outDir, name);
    if (file.archive === "tar.gz") {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "dist-member-"));
      try {
        fs.copyFileSync(matches[0], path.join(work, file.member));
        fs.chmodSync(path.join(work, file.member), 0o755);
        const tar = spawnSync(
          "bash",
          [
            "-ec",
            'tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - -C "$1" "$2" | gzip -n -9 > "$3"',
            "stage",
            work,
            file.member,
            target,
          ],
          { encoding: "utf8" },
        );
        check(tar.status === 0, "could not create the archive");
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
      inner.push(`${sha256File(matches[0])}  ${file.member}  (${name})`);
    } else {
      fs.copyFileSync(matches[0], target);
    }
    const size = fs.statSync(target).size;
    check(
      size > 0 && size <= maxFileBytes,
      `${name} must be between 1 byte and ${maxFileBytes} bytes (is ${size})`,
    );
    staged.push({ name, file: target, size, sha256: sha256File(target) });
  }
  const write = (name, body) => {
    const target = path.join(outDir, name);
    fs.writeFileSync(target, body);
    return {
      name,
      file: target,
      size: Buffer.byteLength(body),
      sha256: sha256File(target),
    };
  };
  const sums = write(
    checksumFile,
    staged.map((f) => `${f.sha256}  ${f.name}`).join("\n") + "\n",
  );
  const binaries = inner.length
    ? write(innerChecksumFile, inner.join("\n") + "\n")
    : null;
  return [...staged, sums, ...(binaries ? [binaries] : [])];
}

function basic(id, token) {
  return "Basic " + Buffer.from(`${id}:${token}`).toString("base64");
}

/**
 * Upload every staged file under <tag>/, then prove it: each object's size by
 * HEAD and SHA256SUMS by content. A re-run is safe: an existing object with the
 * same size and hash passes; a different one fails (releases are immutable).
 */
export async function publish(
  policy,
  tag,
  files,
  { token, fetchImpl = fetch },
) {
  check(
    typeof token === "string" && token.length >= 32,
    "admin token is missing",
  );
  const headers = { authorization: basic(policy.adminId, token) };
  const url = (name) => `${policy.baseUrl}/${tag}/${name}`;
  const results = [];
  for (const f of files) {
    const body = fs.readFileSync(f.file);
    let res = await fetchImpl(url(f.name), {
      method: "PUT",
      headers: { ...headers, "content-type": "application/octet-stream" },
      body,
    });
    if (res.status === 409) {
      // Already there: acceptable only if it is byte-identical.
      const existing = await fetchImpl(url(f.name), { headers });
      check(
        existing.status === 200,
        `${f.name} exists but cannot be read back (${existing.status})`,
      );
      const got = crypto
        .createHash("sha256")
        .update(Buffer.from(await existing.arrayBuffer()))
        .digest("hex");
      check(
        got === f.sha256,
        `${f.name} already exists with different content; releases are immutable`,
      );
      results.push({ name: f.name, status: "unchanged" });
      continue;
    }
    check(res.status === 201, `upload of ${f.name} failed with ${res.status}`);
    results.push({ name: f.name, status: "uploaded" });
  }
  for (const f of files) {
    const res = await fetchImpl(url(f.name), { method: "HEAD", headers });
    check(
      res.status === 200,
      `${f.name} is not readable after upload (${res.status})`,
    );
    check(
      Number(res.headers.get("content-length")) === f.size,
      `${f.name} has the wrong size after upload`,
    );
  }
  const sums = files.find((f) => f.name === checksumFile);
  const back = await fetchImpl(url(checksumFile), { headers });
  check(back.status === 200, `${checksumFile} is not readable after upload`);
  const downloaded = crypto
    .createHash("sha256")
    .update(Buffer.from(await back.arrayBuffer()))
    .digest("hex");
  check(downloaded === sums.sha256, `${checksumFile} differs after upload`);
  return { results, checksumsSha256: sums.sha256 };
}
