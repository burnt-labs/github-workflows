import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  OPS,
  runRequest,
  validateRequest,
  verifyRequest,
} from "../scripts/pr-request.mjs";

// Fleet requests are signed annotated tags on an orphan commit whose only file
// is the thin caller (docs/pr-request.md). These fixtures build real ones with
// throwaway ed25519 keys: A is the allowed signer, B is anyone else.

const policy = JSON.parse(fs.readFileSync("pr-request/policy.json", "utf8"));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pr-request-test-"));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));

const isolated = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
};

const key = (name) => {
  const file = path.join(root, name);
  execFileSync("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-C",
    name,
    "-f",
    file,
  ]);
  return file;
};
const keyA = key("key-a");
const keyB = key("key-b");
const allowedSignersFile = path.join(root, "allowed_signers");
fs.writeFileSync(
  allowedSignersFile,
  `fixture@example.com namespaces="git" ${fs.readFileSync(`${keyA}.pub`, "utf8")}`,
);

const CALLER = `name: PR request
on:
  push:
    tags: ["pr/**"]
permissions:
  contents: write
  pull-requests: write
jobs:
  request:
    uses: burnt-labs/github-workflows/.github/workflows/pr-request.yml@${"0".repeat(40)} # unreleased
`;

let counter = 0;
const newId = (bot = "burntbot") =>
  `${bot}-20261211T030405Z-${(++counter).toString(16).padStart(8, "0")}`;

const request = (id, overrides = {}) => ({
  v: 1,
  id,
  repo: "burnt-labs/demo-repository",
  bot: "burntbot",
  op: "open",
  head: "work/burntbot/sandbox",
  base: "main",
  title: "Sandbox",
  body: "line one\nline two",
  ...overrides,
});

// Builds one request in its own repository and returns what the flow sees.
function fixture({
  id = newId(),
  req,
  subject,
  tagKey = keyA,
  commitKey = keyA,
  tagKind = "signed",
  parent = false,
  extraFile = false,
  commitMessage,
  tagDate,
} = {}) {
  const body = req ?? request(id);
  const gitDir = fs.mkdtempSync(path.join(root, "repo-"));
  const git = (args, options = {}) =>
    execFileSync("git", ["-C", gitDir, ...args], {
      env: { ...isolated, ...options.env },
      input: options.input,
      encoding: "utf8",
    }).trim();
  git(["init", "-q"]);
  const signing = (file) => [
    "-c",
    "gpg.format=ssh",
    "-c",
    `user.signingkey=${file}`,
  ];

  const blob = git(["hash-object", "-w", "--stdin"], { input: CALLER });
  const workflows = git(["mktree"], {
    input: `100644 blob ${blob}\tpr-request.yml\n`,
  });
  const dotGithub = `040000 tree ${workflows}\tworkflows\n`;
  const github = git(["mktree"], { input: dotGithub });
  let top = `040000 tree ${github}\t.github\n`;
  if (extraFile) {
    const other = git(["hash-object", "-w", "--stdin"], { input: "x\n" });
    top += `100644 blob ${other}\tREADME.md\n`;
  }
  const tree = git(["mktree"], { input: top });
  const message = commitMessage ?? `pr-request ${id}`;
  const parentArgs = [];
  if (parent) {
    const base = git([
      ...signing(keyA),
      "commit-tree",
      "-S",
      tree,
      "-m",
      "base",
    ]);
    parentArgs.push("-p", base);
  }
  const commit = git([
    ...signing(commitKey),
    "commit-tree",
    ...(commitKey ? ["-S"] : []),
    ...parentArgs,
    tree,
    "-m",
    message,
  ]);

  const messageFile = path.join(gitDir, "tag-message");
  fs.writeFileSync(
    messageFile,
    `${subject ?? `pr-request v1 ${body.op} ${id}`}\n\n${JSON.stringify(body, null, 2)}\n`,
  );
  const ref = `refs/tags/pr/${id}`;
  const env = tagDate ? { GIT_COMMITTER_DATE: tagDate } : {};
  if (tagKind === "signed") {
    git(
      [...signing(tagKey), "tag", "-s", "-F", messageFile, `pr/${id}`, commit],
      { env },
    );
  } else if (tagKind === "unsigned") {
    git(
      [
        "-c",
        "tag.gpgsign=false",
        "tag",
        "-a",
        "-F",
        messageFile,
        `pr/${id}`,
        commit,
      ],
      {
        env,
      },
    );
  } else {
    git(["tag", `pr/${id}`, commit]);
  }
  return { gitDir, ref, sha: commit, id };
}

const verify = (built, overrides = {}) =>
  verifyRequest({
    gitDir: built.gitDir,
    ref: built.ref,
    sha: built.sha,
    repo: "burnt-labs/demo-repository",
    now: Date.now(),
    allowedSignersFile,
    policy,
    defaultBranch: "main",
    ...overrides,
  });

const refusedWith = async (promise, reason) => {
  await assert.rejects(promise, (error) => {
    assert.equal(error.reason, reason, error.message);
    return true;
  });
};

test("a fleet-signed open request verifies, and free text is carried as data", async () => {
  const hostile = "$(touch /tmp/pwn) `x` ${{ github.token }}";
  const id = newId();
  const built = fixture({ id, req: request(id, { title: hostile }) });
  const result = await verify(built);
  assert.equal(result.op, "open");
  assert.equal(result.title, hostile);
  assert.equal(result.body, "line one\nline two");
  assert.equal(result.draft, true);
  assert.equal(result.id, id);
});

test("a tag signed by another key is refused", async () => {
  await refusedWith(verify(fixture({ tagKey: keyB })), "bad_signature");
});

test("an unsigned annotated tag is refused", async () => {
  await refusedWith(verify(fixture({ tagKind: "unsigned" })), "bad_signature");
});

test("a lightweight tag is refused", async () => {
  await refusedWith(
    verify(fixture({ tagKind: "lightweight" })),
    "not_annotated",
  );
});

test("an allowed tag on a commit signed by another key is refused", async () => {
  await refusedWith(
    verify(fixture({ commitKey: keyB })),
    "bad_commit_signature",
  );
});

test("a commit with a parent is refused", async () => {
  await refusedWith(verify(fixture({ parent: true })), "not_orphan");
});

test("a tree with more than the caller is refused", async () => {
  await refusedWith(verify(fixture({ extraFile: true })), "bad_tree");
});

test("a request older than the policy window is refused", async () => {
  const old = new Date(Date.now() - 31 * 60 * 1000);
  const tagDate = `${Math.floor(old.getTime() / 1000)} +0000`;
  await refusedWith(verify(fixture({ tagDate })), "stale");
});

test("a request for another repository is refused", async () => {
  const id = newId();
  const built = fixture({ id, req: request(id, { repo: "burnt-labs/other" }) });
  await refusedWith(verify(built), "repo_mismatch");
});

test("the triggering sha must be the tagged commit", async () => {
  const built = fixture();
  await refusedWith(verify(built, { sha: "f".repeat(40) }), "sha_mismatch");
});

test("a ref outside the request namespace is refused", async () => {
  const built = fixture();
  await refusedWith(verify(built, { ref: "refs/tags/v1.0.0" }), "bad_ref");
});

test("the commit message must name the request", async () => {
  await refusedWith(
    verify(fixture({ commitMessage: "hello" })),
    "bad_commit_message",
  );
});

test("the subject must name the op and the id", async () => {
  await refusedWith(
    verify(fixture({ subject: "please open a PR" })),
    "bad_subject",
  );
});

const context = {
  repo: "burnt-labs/demo-repository",
  policy,
  defaultBranch: "main",
};

const refusal = (fn, reason) =>
  assert.throws(fn, (error) => {
    assert.equal(error.reason, reason, error.message);
    return true;
  });

test("approve and merge are not operations", () => {
  for (const op of ["approve", "merge"]) {
    refusal(
      () => validateRequest(request(newId(), { op }), context),
      "unknown_op",
    );
  }
});

test("unknown keys and control characters in a title are refused", () => {
  refusal(
    () => validateRequest(request(newId(), { auto_merge: true }), context),
    "bad_field",
  );
  refusal(
    () => validateRequest(request(newId(), { title: "a\nb" }), context),
    "bad_field",
  );
  refusal(
    () => validateRequest(request(newId(), { title: "" }), context),
    "bad_field",
  );
  refusal(
    () => validateRequest(request(newId(), { draft: "no" }), context),
    "bad_field",
  );
  refusal(
    () => validateRequest(request(newId(), { v: 2 }), context),
    "bad_version",
  );
});

test("bases follow the central policy", () => {
  const xion = { ...context, repo: "burnt-labs/xion" };
  refusal(
    () =>
      validateRequest(
        request(newId(), { repo: "burnt-labs/xion", base: "main" }),
        xion,
      ),
    "base_forbidden",
  );
  const ok = validateRequest(
    request(newId(), { repo: "burnt-labs/xion", base: "release/v37" }),
    xion,
  );
  assert.equal(ok.base, "release/v37");
  refusal(
    () =>
      validateRequest(
        request(newId(), { repo: "burnt-labs/xion", base: "release" }),
        xion,
      ),
    "base_forbidden",
  );
  refusal(
    () => validateRequest(request(newId(), { base: "develop" }), context),
    "base_forbidden",
  );
});

test("a bot may only open from its own work branch", () => {
  refusal(
    () =>
      validateRequest(
        request(newId(), { head: "work/burntkeeper/x" }),
        context,
      ),
    "head_not_bot_branch",
  );
  refusal(
    () =>
      validateRequest(
        request(newId(), { head: "work/burntbot/../main" }),
        context,
      ),
    "head_not_bot_branch",
  );
  refusal(
    () =>
      validateRequest(
        request(newId(), { bot: "mallory", head: "work/mallory/x" }),
        context,
      ),
    "bot_unknown",
  );
  refusal(
    () =>
      validateRequest(
        request(newId("burntdev"), { head: "work/burntbot/x" }),
        context,
      ),
    "id_mismatch",
  );
});

test("per-op fields are required and exclusive", () => {
  const base = (op, extra) => {
    const req = request(newId(), { op, ...extra });
    for (const key of ["head", "base", "title", "body"]) delete req[key];
    return { ...req, ...extra };
  };
  refusal(() => validateRequest(base("edit", { pr: 3 }), context), "bad_field");
  assert.equal(
    validateRequest(base("edit", { pr: 3, title: "t" }), context).pr,
    3,
  );
  refusal(
    () => validateRequest(base("ready", { pr: 0 }), context),
    "bad_field",
  );
  refusal(
    () => validateRequest(base("ready", { pr: 3, title: "t" }), context),
    "bad_field",
  );
  refusal(
    () => validateRequest(base("reply", { pr: 3, body: "b" }), context),
    "bad_field",
  );
  assert.equal(
    validateRequest(base("resolve", { pr: 3, comment_id: 9 }), context)
      .comment_id,
    9,
  );
});

// A recording fake of the REST and GraphQL calls.
function fakeGitHub(routes) {
  const calls = [];
  const api = async (method, apiPath, body) => {
    calls.push({ method, path: apiPath, body });
    for (const [pattern, handler] of routes) {
      const [m, p] = pattern.split(" ");
      if (
        m === method &&
        (p === apiPath ||
          (p.endsWith("*") && apiPath.startsWith(p.slice(0, -1))))
      ) {
        return typeof handler === "function" ? handler(body, apiPath) : handler;
      }
    }
    return { status: 404, data: { message: "Not Found" } };
  };
  const graphql = async (query, variables) => {
    calls.push({ method: "GRAPHQL", query, variables });
    const handler = routes.get("GRAPHQL");
    return handler(query, variables);
  };
  return { api, graphql, calls };
}

const R = "/repos/burnt-labs/demo-repository";
const openPr = (number, extra = {}) => ({
  status: 200,
  data: {
    number,
    state: "open",
    draft: true,
    node_id: `PR_${number}`,
    head: {
      ref: "work/burntbot/sandbox",
      repo: { full_name: "burnt-labs/demo-repository" },
    },
    ...extra,
  },
});

test("open posts exactly one draft pull request", async () => {
  const req = validateRequest(request(newId()), context);
  const gh = fakeGitHub(
    new Map([
      [`GET ${R}/branches/work/burntbot/sandbox`, { status: 200, data: {} }],
      [`GET ${R}/pulls?*`, { status: 200, data: [] }],
      [`POST ${R}/pulls`, { status: 201, data: { number: 12 } }],
    ]),
  );
  const result = await runRequest(req, gh);
  assert.equal(result.number, 12);
  const posts = gh.calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, `${R}/pulls`);
  assert.deepEqual(posts[0].body, {
    title: "Sandbox",
    head: "work/burntbot/sandbox",
    base: "main",
    body: "line one\nline two",
    draft: true,
  });
});

test("open refuses when the head already has an open pull request", async () => {
  const req = validateRequest(request(newId()), context);
  const gh = fakeGitHub(
    new Map([
      [`GET ${R}/branches/work/burntbot/sandbox`, { status: 200, data: {} }],
      [`GET ${R}/pulls?*`, { status: 200, data: [{ number: 4 }] }],
    ]),
  );
  await refusedWith(runRequest(req, gh), "exists");
  assert.equal(gh.calls.filter((c) => c.method === "POST").length, 0);
});

test("open refuses a head branch that does not exist", async () => {
  const req = validateRequest(request(newId()), context);
  const gh = fakeGitHub(new Map());
  await refusedWith(runRequest(req, gh), "head_missing");
});

const commentReq = (extra) => {
  const req = request(newId(), {
    op: "comment",
    pr: 7,
    body: "hello",
    ...extra,
  });
  delete req.head;
  delete req.base;
  delete req.title;
  return validateRequest(req, context);
};

test("comment appends the request marker and refuses a replay", async () => {
  const req = commentReq();
  const gh = fakeGitHub(
    new Map([
      [`GET ${R}/pulls/7`, openPr(7)],
      [`GET ${R}/issues/7/comments?*`, { status: 200, data: [] }],
      [`POST ${R}/issues/7/comments`, { status: 201, data: { id: 1 } }],
    ]),
  );
  await runRequest(req, gh);
  const post = gh.calls.find((c) => c.method === "POST");
  assert.ok(post.body.body.endsWith(`<!-- pr-request:${req.id} -->`));
  assert.ok(post.body.body.startsWith("hello"));

  const replay = fakeGitHub(
    new Map([
      [`GET ${R}/pulls/7`, openPr(7)],
      [
        `GET ${R}/issues/7/comments?*`,
        { status: 200, data: [{ body: post.body.body }] },
      ],
    ]),
  );
  await refusedWith(runRequest(req, replay), "duplicate");
  assert.equal(replay.calls.filter((c) => c.method === "POST").length, 0);
});

test("reply goes to the top of the thread; resolve of a resolved thread is a no-op", async () => {
  const req = request(newId(), {
    op: "reply",
    pr: 7,
    comment_id: 6,
    body: "done",
  });
  for (const key of ["head", "base", "title"]) delete req[key];
  const gh = fakeGitHub(
    new Map([
      [`GET ${R}/pulls/7`, openPr(7)],
      [
        `GET ${R}/pulls/comments/6`,
        {
          status: 200,
          data: {
            id: 6,
            in_reply_to_id: 5,
            pull_request_url: `https://api.github.com${R}/pulls/7`,
          },
        },
      ],
      [`GET ${R}/pulls/7/comments?*`, { status: 200, data: [] }],
      [
        `POST ${R}/pulls/7/comments/5/replies`,
        { status: 201, data: { id: 8 } },
      ],
    ]),
  );
  await runRequest(validateRequest(req, context), gh);
  const post = gh.calls.find((c) => c.method === "POST");
  assert.equal(post.path, `${R}/pulls/7/comments/5/replies`);

  const resolve = request(newId(), { op: "resolve", pr: 7, comment_id: 6 });
  for (const key of ["head", "base", "title", "body"]) delete resolve[key];
  const graph = fakeGitHub(
    new Map([
      [`GET ${R}/pulls/7`, openPr(7)],
      [
        "GRAPHQL",
        () => ({
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: "T1",
                    isResolved: true,
                    comments: { nodes: [{ databaseId: 6 }] },
                  },
                ],
              },
            },
          },
        }),
      ],
    ]),
  );
  const result = await runRequest(validateRequest(resolve, context), graph);
  assert.equal(result.number, 7);
  const mutations = graph.calls.filter(
    (c) => c.method === "GRAPHQL" && /mutation/.test(c.query),
  );
  assert.equal(mutations.length, 0);
});

test("ready and edit act only on open bot pull requests", async () => {
  const ready = request(newId(), { op: "ready", pr: 7 });
  for (const key of ["head", "base", "title", "body"]) delete ready[key];
  const closed = fakeGitHub(
    new Map([[`GET ${R}/pulls/7`, openPr(7, { state: "closed" })]]),
  );
  await refusedWith(
    runRequest(validateRequest(ready, context), closed),
    "pr_not_open",
  );
  const foreign = fakeGitHub(
    new Map([
      [
        `GET ${R}/pulls/7`,
        openPr(7, {
          head: {
            ref: "feature/x",
            repo: { full_name: "burnt-labs/demo-repository" },
          },
        }),
      ],
    ]),
  );
  await refusedWith(
    runRequest(validateRequest(ready, context), foreign),
    "pr_not_bot_branch",
  );
  const gh = fakeGitHub(
    new Map([
      [`GET ${R}/pulls/7`, openPr(7)],
      [
        "GRAPHQL",
        () => ({
          markPullRequestReadyForReview: { pullRequest: { isDraft: false } },
        }),
      ],
    ]),
  );
  await runRequest(validateRequest(ready, context), gh);
  const mutation = gh.calls.find((c) => c.method === "GRAPHQL");
  assert.match(mutation.query, /markPullRequestReadyForReview/);
  assert.equal(mutation.variables.id, "PR_7");
});

// The workflow's own steps, end to end against a local remote and a local API:
// the tag is fetched shallow into an empty repository, stays annotated, and
// verifies; the run opens the PR; delete-tag removes the request tag.
test("verify, run and delete-tag work as the workflow runs them", async (t) => {
  const id = newId();
  const built = fixture({ id });
  const server = path.join(root, "server");
  const remote = path.join(server, "burnt-labs", "demo-repository");
  fs.mkdirSync(path.dirname(remote), { recursive: true });
  execFileSync("git", ["clone", "-q", "--bare", built.gitDir, remote], {
    env: isolated,
  });
  const runnerTemp = fs.mkdtempSync(path.join(root, "runner-"));
  const summary = path.join(runnerTemp, "summary.md");
  const calls = [];
  const http = await import("node:http");
  const api = http.createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      calls.push({
        method: request.method,
        url: request.url,
        body: text,
        auth: request.headers.authorization,
      });
      const send = (status, data) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(data === undefined ? "" : JSON.stringify(data));
      };
      if (request.url === "/repos/burnt-labs/demo-repository")
        return send(200, { default_branch: "main" });
      if (request.url.startsWith("/repos/burnt-labs/demo-repository/branches/"))
        return send(200, {});
      if (request.url.startsWith("/repos/burnt-labs/demo-repository/pulls?"))
        return send(200, []);
      if (
        request.method === "POST" &&
        request.url === "/repos/burnt-labs/demo-repository/pulls"
      )
        return send(201, { number: 31 });
      if (request.method === "DELETE") return send(204);
      return send(404, { message: "Not Found" });
    });
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  t.after(() => api.close());
  const env = {
    ...process.env,
    GITHUB_REF: built.ref,
    GITHUB_SHA: built.sha,
    GITHUB_REPOSITORY: "burnt-labs/demo-repository",
    GITHUB_SERVER_URL: `file://${server}`,
    GITHUB_API_URL: `http://127.0.0.1:${api.address().port}`,
    GITHUB_STEP_SUMMARY: summary,
    GH_TOKEN: "test-token",
    RUNNER_TEMP: runnerTemp,
  };
  // A copy of the platform checkout whose trust anchor is the test key.
  const platform = fs.mkdtempSync(path.join(root, "platform-"));
  fs.mkdirSync(path.join(platform, "scripts"));
  fs.cpSync("pr-request", path.join(platform, "pr-request"), {
    recursive: true,
  });
  fs.copyFileSync(
    "scripts/pr-request.mjs",
    path.join(platform, "scripts/pr-request.mjs"),
  );
  fs.copyFileSync(
    allowedSignersFile,
    path.join(platform, "pr-request/allowed_signers"),
  );
  const step = (command, checkout = platform) =>
    new Promise((resolve) => {
      const script = path.join(checkout, "scripts/pr-request.mjs");
      const child = spawn(process.execPath, [script, command], { env });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", (code) => resolve({ code, out }));
    });

  // The test key is not the fleet key, so the real trust anchor refuses it.
  const refused = await step("verify", process.cwd());
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /::error title=pr-request refused::bad_signature/);
  assert.match(refused.out, /pr-request: refused: bad_signature/);
  assert.doesNotMatch(refused.out, /test-token/);

  // Against the test anchor it verifies and runs.
  const verified = await step("verify");
  assert.equal(verified.code, 0, verified.out);
  const saved = path.join(runnerTemp, "pr-request.json");
  assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(saved, "utf8")).id, id);

  const ran = await step("run");
  assert.equal(ran.code, 0, ran.out);
  assert.match(
    ran.out,
    /pr-request: done: open burnt-labs\/demo-repository#31/,
  );
  assert.match(fs.readFileSync(summary, "utf8"), /done: open/);
  assert.ok(calls.every((call) => call.auth === "Bearer test-token"));

  const deleted = await step("delete-tag");
  assert.equal(deleted.code, 0, deleted.out);
  const del = calls.find((call) => call.method === "DELETE");
  assert.equal(
    del.url,
    `/repos/burnt-labs/demo-repository/git/refs/tags/pr/${id}`,
  );
});

test("the flow can neither approve nor merge", () => {
  const source = fs.readFileSync("scripts/pr-request.mjs", "utf8");
  assert.doesNotMatch(
    source,
    /\/merge\b|APPROVE|REQUEST_CHANGES|mergePullRequest|enablePullRequestAutoMerge|addPullRequestReview|submitPullRequestReview|\/reviews\b/,
  );
  assert.deepEqual(OPS, [
    "open",
    "edit",
    "ready",
    "draft",
    "comment",
    "reply",
    "resolve",
  ]);
  assert.ok(Object.isFrozen(OPS));
});

test("the trust anchor is exactly the fleet key", () => {
  const lines = fs
    .readFileSync("pr-request/allowed_signers", "utf8")
    .split("\n")
    .filter((line) => line.trim());
  assert.equal(lines.length, 1);
  const [, , type, blob] = lines[0].split(/\s+/);
  const pub = path.join(root, "anchor.pub");
  fs.writeFileSync(pub, `${type} ${blob}\n`);
  const fingerprint = execFileSync("ssh-keygen", ["-lf", pub], {
    encoding: "utf8",
  });
  assert.match(
    fingerprint,
    /SHA256:QUlKeXWiSXK1r6rCtC3OpwFmVoABDESbuNHqlmdyC5Q/,
  );
});
