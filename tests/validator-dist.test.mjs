import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  assertPublishContext,
  expandName,
  loadDistPolicy,
  maxFileBytes,
  publish,
  stage,
  validateDistPolicy,
} from "../scripts/validator-dist.mjs";

const valid = () => ({
  schemaVersion: 1,
  repository: "burnt-labs/xion_private",
  baseUrl: "https://validators.xion.burnt.com",
  adminId: "ci",
  adminTokenSecret: "VALIDATOR_DIST_ADMIN_TOKEN",
  githubEnvironment: "validator-release",
  tagPattern: "^v[0-9]+\\.[0-9]+\\.[0-9]+-sec(-rc[0-9]+)?$",
  artifactPattern: "xiond-linux-*",
  files: [
    {
      source: "xiond-linux-amd64",
      name: "xiond_{tag}_linux_amd64.tar.gz",
      archive: "tar.gz",
      member: "xiond",
    },
    {
      source: "xiond-linux-arm64",
      name: "xiond_{tag}_linux_arm64.tar.gz",
      archive: "tar.gz",
      member: "xiond",
    },
  ],
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "dist-test-"));
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

test("a complete policy validates and unknown fields are refused", () => {
  assert.doesNotThrow(() => validateDistPolicy(valid()));
  assert.throws(
    () => validateDistPolicy({ ...valid(), extra: 1 }),
    /unknown fields/,
  );
  assert.throws(
    () => validateDistPolicy({ ...valid(), schemaVersion: 2 }),
    /schemaVersion/,
  );
});

test("policy values are constrained", () => {
  const bad = (patch, message) =>
    assert.throws(() => validateDistPolicy({ ...valid(), ...patch }), message);
  bad({ baseUrl: "http://validators.xion.burnt.com" }, /baseUrl/);
  bad({ baseUrl: "https://validators.xion.burnt.com:8443" }, /baseUrl/);
  bad({ baseUrl: "https://validators.xion.burnt.com/path" }, /baseUrl/);
  bad({ adminTokenSecret: "GITHUB_TOKEN" }, /dedicated secret/);
  bad({ adminTokenSecret: "lowercase" }, /adminTokenSecret/);
  bad({ githubEnvironment: "preview" }, /preview/);
  bad({ tagPattern: "v1" }, /anchored/);
  bad({ tagPattern: "^(" }, /regular expression/);
  bad({ artifactPattern: "../x" }, /artifactPattern/);
  bad({ files: [] }, /files/);
  bad({ files: [{ source: "a/b", name: "x", archive: "none" }] }, /source/);
  bad(
    { files: [{ source: "a", name: "{evil}", archive: "none" }] },
    /placeholder/,
  );
  bad(
    { files: [{ source: "a", name: "SHA256SUMS", archive: "none" }] },
    /collides/,
  );
  bad(
    { files: [{ source: "a", name: "x.tar.gz", archive: "tar.gz" }] },
    /member/,
  );
  bad(
    { files: [{ source: "a", name: "x.bin", archive: "tar.gz", member: "m" }] },
    /\.tar\.gz/,
  );
  bad(
    { files: [{ source: "a", name: "x", archive: "none", member: "m" }] },
    /member is only/,
  );
  const dup = valid();
  dup.files[1].name = dup.files[0].name;
  assert.throws(() => validateDistPolicy(dup), /unique/);
});

test("the policy loads as JSONC and cannot escape the repository", () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, ".github"));
  fs.writeFileSync(
    path.join(root, ".github/dist-policy.jsonc"),
    `// comment\n${JSON.stringify(valid(), null, 2).replace(/\n}$/, ",\n}")}\n`,
  );
  assert.equal(loadDistPolicy(root).adminId, "ci");
  // The parser recovers from syntax errors; a recovered tree must not load.
  const policyFile = path.join(root, ".github/dist-policy.jsonc");
  const text = JSON.stringify(valid(), null, 2);
  fs.writeFileSync(policyFile, `${text}\n${text}\n`);
  assert.throws(() => loadDistPolicy(root), /not valid JSONC/);
  fs.writeFileSync(policyFile, text.replace(/\n}$/, ""));
  assert.throws(() => loadDistPolicy(root), /not valid JSONC/);
  assert.throws(
    () => loadDistPolicy(root, "../outside.jsonc"),
    /repository-relative/,
  );
  assert.throws(
    () => loadDistPolicy(root, "/etc/passwd"),
    /repository-relative/,
  );
});

test("only a matching release tag in the policy repository may publish", () => {
  const policy = valid();
  const ok = {
    repository: policy.repository,
    refType: "tag",
    refName: "v34.0.0-sec-rc1",
  };
  assert.doesNotThrow(() => assertPublishContext(policy, ok));
  assert.doesNotThrow(() =>
    assertPublishContext(policy, { ...ok, refName: "v34.0.0-sec" }),
  );
  assert.throws(
    () =>
      assertPublishContext(policy, { ...ok, repository: "burnt-labs/xion" }),
    /publishes only from/,
  );
  assert.throws(
    () => assertPublishContext(policy, { ...ok, refType: "branch" }),
    /release tag/,
  );
  assert.throws(
    () => assertPublishContext(policy, { ...ok, refName: "v34.0.0" }),
    /tagPattern/,
  );
  assert.throws(
    () =>
      assertPublishContext(policy, { ...ok, refName: "v34.0.0-sec-rc1;rm" }),
    /tagPattern/,
  );
  assert.equal(expandName("x_{tag}_{tag}", "v1"), "x_v1_v1");
});

function artifacts(root) {
  fs.mkdirSync(path.join(root, "xiond-linux-amd64"), { recursive: true });
  fs.mkdirSync(path.join(root, "xiond-linux-arm64"), { recursive: true });
  const amd = crypto.randomBytes(300_000);
  const arm = crypto.randomBytes(200_000);
  fs.writeFileSync(path.join(root, "xiond-linux-amd64/xiond-linux-amd64"), amd);
  fs.writeFileSync(path.join(root, "xiond-linux-arm64/xiond-linux-arm64"), arm);
  return { amd, arm };
}

test("stage rejects names that collide only after the tag is expanded", () => {
  const root = tmp();
  artifacts(root);
  const stageWith = (names, tag) => {
    const policy = valid();
    policy.files = names.map((name, i) => ({
      ...policy.files[i % 2],
      name,
    }));
    const outDir = tmp();
    return {
      run: () => stage(policy, { tag, artifactDir: root, outDir }),
      outDir,
    };
  };
  const dup = stageWith(["x_{tag}.tar.gz", "x_v1.tar.gz"], "v1");
  assert.throws(dup.run, /unique/);
  assert.deepEqual(fs.readdirSync(dup.outDir), [], "nothing is written");
  const reserved = valid();
  reserved.files = [
    { source: "xiond-linux-amd64", name: "{tag}", archive: "none" },
  ];
  assert.throws(
    () =>
      stage(reserved, { tag: "SHA256SUMS", artifactDir: root, outDir: tmp() }),
    /collides/,
  );
});

test("stage builds reproducible archives and checksum files", () => {
  const policy = valid();
  const root = tmp();
  const { amd } = artifacts(root);
  const a = stage(policy, {
    tag: "v34.0.0-sec-rc1",
    artifactDir: root,
    outDir: tmp(),
  });
  const b = stage(policy, {
    tag: "v34.0.0-sec-rc1",
    artifactDir: root,
    outDir: tmp(),
  });
  assert.deepEqual(
    a.map((f) => [f.name, f.sha256]),
    b.map((f) => [f.name, f.sha256]),
    "archives are byte-for-byte reproducible",
  );
  assert.deepEqual(
    a.map((f) => f.name),
    [
      "xiond_v34.0.0-sec-rc1_linux_amd64.tar.gz",
      "xiond_v34.0.0-sec-rc1_linux_arm64.tar.gz",
      "SHA256SUMS",
      "BINARIES-SHA256SUMS",
    ],
  );
  const sums = fs.readFileSync(a[2].file, "utf8");
  for (const f of a.slice(0, 2))
    assert.ok(sums.includes(`${f.sha256}  ${f.name}\n`));
  assert.ok(
    fs.readFileSync(a[3].file, "utf8").includes(`${sha(amd)}  xiond  (`),
  );

  // The archive holds one executable member that matches the build.
  const out = tmp();
  const x = spawnSync("tar", ["-xzf", a[0].file, "-C", out]);
  assert.equal(x.status, 0);
  assert.deepEqual(fs.readdirSync(out), ["xiond"]);
  assert.equal(sha(fs.readFileSync(path.join(out, "xiond"))), sha(amd));
  assert.ok(fs.statSync(path.join(out, "xiond")).mode & 0o100);
});

test("stage refuses a missing, duplicated or oversized artifact", () => {
  const policy = valid();
  const root = tmp();
  artifacts(root);
  fs.mkdirSync(path.join(root, "other"));
  fs.writeFileSync(path.join(root, "other/xiond-linux-amd64"), "dup");
  assert.throws(
    () => stage(policy, { tag: "v1-sec", artifactDir: root, outDir: tmp() }),
    /exactly one xiond-linux-amd64/,
  );
  const empty = tmp();
  assert.throws(
    () => stage(policy, { tag: "v1-sec", artifactDir: empty, outDir: tmp() }),
    /exactly one/,
  );
  assert.ok(maxFileBytes < 100 * 1024 * 1024);
});

// A tiny stand-in for the distribution Worker.
function service({ token = "t".repeat(40), existing = new Map() } = {}) {
  const store = new Map(existing);
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push([method, new URL(url).pathname]);
    const auth = init.headers?.authorization ?? "";
    if (auth !== "Basic " + Buffer.from(`ci:${token}`).toString("base64"))
      return new Response("no", { status: 401 });
    const key = new URL(url).pathname;
    if (method === "PUT") {
      if (store.has(key)) return new Response("exists", { status: 409 });
      store.set(key, Buffer.from(init.body));
      return new Response("{}", { status: 201 });
    }
    const body = store.get(key);
    if (!body) return new Response("nf", { status: 404 });
    if (method === "HEAD")
      return new Response(null, {
        status: 200,
        headers: { "content-length": String(body.length) },
      });
    return new Response(body, { status: 200 });
  };
  return { store, calls, fetchImpl, token };
}

test("publish uploads, verifies sizes and SHA256SUMS, and returns the checksum hash", async () => {
  const policy = valid();
  const root = tmp();
  artifacts(root);
  const files = stage(policy, {
    tag: "v34.0.0-sec-rc1",
    artifactDir: root,
    outDir: tmp(),
  });
  const svc = service();
  const out = await publish(policy, "v34.0.0-sec-rc1", files, {
    token: svc.token,
    fetchImpl: svc.fetchImpl,
  });
  assert.equal(
    out.checksumsSha256,
    files.find((f) => f.name === "SHA256SUMS").sha256,
  );
  assert.equal(svc.store.size, 4);
  assert.ok(svc.store.has("/v34.0.0-sec-rc1/SHA256SUMS"));
  assert.ok(out.results.every((r) => r.status === "uploaded"));
});

test("a re-run over identical objects passes; different content is refused", async () => {
  const policy = valid();
  const root = tmp();
  artifacts(root);
  const files = stage(policy, {
    tag: "v1-sec-rc1",
    artifactDir: root,
    outDir: tmp(),
  });
  const svc = service();
  await publish(policy, "v1-sec-rc1", files, {
    token: svc.token,
    fetchImpl: svc.fetchImpl,
  });
  const again = await publish(policy, "v1-sec-rc1", files, {
    token: svc.token,
    fetchImpl: svc.fetchImpl,
  });
  assert.ok(again.results.every((r) => r.status === "unchanged"));
  svc.store.set("/v1-sec-rc1/SHA256SUMS", Buffer.from("tampered"));
  await assert.rejects(
    publish(policy, "v1-sec-rc1", files, {
      token: svc.token,
      fetchImpl: svc.fetchImpl,
    }),
    /different content/,
  );
});

test("publish fails on a bad credential, a rejected upload and a short token", async () => {
  const policy = valid();
  const root = tmp();
  artifacts(root);
  const files = stage(policy, {
    tag: "v1-sec",
    artifactDir: root,
    outDir: tmp(),
  });
  const svc = service();
  await assert.rejects(
    publish(policy, "v1-sec", files, {
      token: "x".repeat(40),
      fetchImpl: svc.fetchImpl,
    }),
    /401/,
  );
  await assert.rejects(
    publish(policy, "v1-sec", files, { token: "", fetchImpl: svc.fetchImpl }),
    /token is missing/,
  );
  assert.equal(svc.store.size, 0);
});

test("a truncated upload is caught by the post-upload size check", async () => {
  const policy = valid();
  const root = tmp();
  artifacts(root);
  const files = stage(policy, {
    tag: "v1-sec",
    artifactDir: root,
    outDir: tmp(),
  });
  const svc = service();
  const lossy = async (url, init = {}) => {
    if (init.method === "PUT") {
      const res = await svc.fetchImpl(url, {
        ...init,
        body: Buffer.from(init.body).subarray(0, 10),
      });
      return res;
    }
    return svc.fetchImpl(url, init);
  };
  await assert.rejects(
    publish(policy, "v1-sec", files, { token: svc.token, fetchImpl: lossy }),
    /wrong size/,
  );
});
