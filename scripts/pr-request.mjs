#!/usr/bin/env node
// Fleet pull-request requests (ENG-2181). A bot asks for one PR operation by
// pushing a fleet-key-signed annotated tag pr/<id> on an orphan commit that
// holds only the thin caller. This script checks the request and carries it
// out with the job's own GITHUB_TOKEN. Request format, refusals and the caller
// are in docs/pr-request.md.
//
// Node builtins only: it runs straight from the platform checkout.
//
// Free text (title, body) is read from git with execFile (no shell), parsed as
// JSON and sent to GitHub inside a JSON body. It is never printed, never put in
// an expression and never passed to a shell.
//
// There is deliberately no way to approve, request changes on, or merge a pull
// request here; tests/pr-request.test.mjs scans this file to keep it that way.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const OPS = Object.freeze([
  "open",
  "edit",
  "ready",
  "draft",
  "comment",
  "reply",
  "resolve",
]);

export const REASONS = Object.freeze([
  "bad_ref",
  "not_annotated",
  "sha_mismatch",
  "bad_signature",
  "bad_commit_signature",
  "not_orphan",
  "bad_tree",
  "bad_commit_message",
  "stale",
  "bad_subject",
  "bad_json",
  "bad_version",
  "unknown_op",
  "bad_field",
  "id_mismatch",
  "repo_mismatch",
  "bot_unknown",
  "head_not_bot_branch",
  "base_forbidden",
  "head_missing",
  "exists",
  "pr_not_open",
  "pr_not_bot_branch",
  "duplicate",
  "comment_not_found",
]);

const ID = /^[a-z0-9-]{1,40}-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$/;
const REF = /^refs\/tags\/pr\/([^/]+)$/;
const CALLER_PATH = ".github/workflows/pr-request.yml";
const MAX_MESSAGE = 65536;
const MAX_BODY = 60000;
const MAX_TITLE = 256;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const OWNER = "burnt-labs";

const COMMON = ["v", "id", "repo", "bot", "op"];
const FIELDS = {
  open: { required: ["head", "base", "title", "body"], optional: ["draft"] },
  edit: { required: ["pr"], optional: ["title", "body"] },
  ready: { required: ["pr"], optional: [] },
  draft: { required: ["pr"], optional: [] },
  comment: { required: ["pr", "body"], optional: [] },
  reply: { required: ["pr", "comment_id", "body"], optional: [] },
  resolve: { required: ["pr", "comment_id"], optional: [] },
};

export class Refusal extends Error {
  constructor(reason, detail = "") {
    super(detail ? `${reason}: ${detail}` : reason);
    if (!REASONS.includes(reason)) throw new Error(`unknown reason ${reason}`);
    this.reason = reason;
    this.detail = detail;
  }
}

const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};

// git with no user or system configuration, so nothing on the runner (or a
// developer machine running the tests) changes how signatures are checked.
function git(gitDir, args, { allowFailure = false, env = {} } = {}) {
  const result = spawnSync("git", ["-C", gitDir, ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME ?? "/nonexistent",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      ...env,
    },
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!allowFailure && result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  }
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

const globMatch = (pattern, name) =>
  pattern.endsWith("/**")
    ? name.startsWith(pattern.slice(0, -2)) && name.length > pattern.length - 2
    : pattern === name;

const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;

const checkText = (value, { max, allowNewlines, allowEmpty }) =>
  typeof value === "string" &&
  value.length <= max &&
  (allowEmpty || value.length > 0) &&
  (allowNewlines
    ? !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
    : !CONTROL.test(value));

// Checks a parsed request against the v1 schema and the central policy.
// Returns a normalized copy; throws a Refusal naming the first broken rule.
export function validateRequest(obj, { repo, policy, defaultBranch, id }) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    refuse("bad_json", "not an object");
  }
  if (obj.v !== 1) refuse("bad_version");
  if (!OPS.includes(obj.op)) refuse("unknown_op");
  const spec = FIELDS[obj.op];
  const allowed = new Set([...COMMON, ...spec.required, ...spec.optional]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) refuse("bad_field", "unknown key");
  }
  for (const key of [...COMMON, ...spec.required]) {
    if (!(key in obj)) refuse("bad_field", `missing ${key}`);
  }
  if (typeof obj.id !== "string" || !ID.test(obj.id)) refuse("bad_field", "id");
  if (id !== undefined && obj.id !== id) refuse("id_mismatch");
  if (
    typeof obj.repo !== "string" ||
    !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(obj.repo)
  ) {
    refuse("bad_field", "repo");
  }
  const [owner] = obj.repo.split("/");
  if (
    owner.toLowerCase() !== OWNER ||
    obj.repo.toLowerCase() !== String(repo).toLowerCase()
  ) {
    refuse("repo_mismatch");
  }
  if (typeof obj.bot !== "string" || !policy.bots.includes(obj.bot)) {
    refuse("bot_unknown");
  }
  if (!obj.id.startsWith(`${obj.bot}-`)) refuse("id_mismatch", "id prefix");

  const out = {
    v: 1,
    id: obj.id,
    repo: obj.repo,
    bot: obj.bot,
    op: obj.op,
  };
  if ("pr" in obj) {
    if (!isPositiveInt(obj.pr)) refuse("bad_field", "pr");
    out.pr = obj.pr;
  }
  if ("comment_id" in obj) {
    if (!isPositiveInt(obj.comment_id)) refuse("bad_field", "comment_id");
    out.comment_id = obj.comment_id;
  }
  if ("title" in obj) {
    if (!checkText(obj.title, { max: MAX_TITLE, allowNewlines: false })) {
      refuse("bad_field", "title");
    }
    out.title = obj.title;
  }
  if ("body" in obj) {
    const allowEmpty = obj.op === "open" || obj.op === "edit";
    if (
      !checkText(obj.body, { max: MAX_BODY, allowNewlines: true, allowEmpty })
    ) {
      refuse("bad_field", "body");
    }
    out.body = obj.body;
  }
  if (obj.op === "edit" && !("title" in obj) && !("body" in obj)) {
    refuse("bad_field", "edit needs title or body");
  }
  if (obj.op === "open") {
    if ("draft" in obj && typeof obj.draft !== "boolean") {
      refuse("bad_field", "draft");
    }
    out.draft = obj.draft ?? true;
    if (typeof obj.head !== "string") refuse("bad_field", "head");
    const head = new RegExp(`^work/${obj.bot}/[A-Za-z0-9._/-]{1,200}$`);
    if (
      !head.test(obj.head) ||
      obj.head.includes("..") ||
      obj.head.endsWith("/") ||
      obj.head.includes("//")
    ) {
      refuse("head_not_bot_branch");
    }
    out.head = obj.head;
    if (
      typeof obj.base !== "string" ||
      !/^[A-Za-z0-9._/-]{1,200}$/.test(obj.base) ||
      obj.base.includes("..")
    ) {
      refuse("bad_field", "base");
    }
    const bases = Object.entries(policy.bases ?? {}).find(
      ([name]) => name.toLowerCase() === obj.repo.toLowerCase(),
    )?.[1] ?? [defaultBranch];
    if (!bases.some((pattern) => pattern && globMatch(pattern, obj.base))) {
      refuse("base_forbidden", obj.base);
    }
    out.base = obj.base;
  }
  return out;
}

// Checks the request tag already fetched into gitDir, then the request in it.
// `defaultBranch` is a branch name or an async function returning one.
export async function verifyRequest({
  gitDir,
  ref,
  sha,
  repo,
  now = Date.now(),
  allowedSignersFile,
  policy,
  defaultBranch,
}) {
  const match = REF.exec(ref ?? "");
  if (!match || !ID.test(match[1])) refuse("bad_ref");
  const id = match[1];

  const type = git(gitDir, ["cat-file", "-t", ref], { allowFailure: true });
  if (type.status !== 0) refuse("bad_ref", "tag not found");
  if (type.stdout.trim() !== "tag") refuse("not_annotated");

  const fields = git(gitDir, [
    "for-each-ref",
    "--format=%(objectname) %(*objecttype) %(*objectname) %(taggerdate:unix)",
    ref,
  ])
    .stdout.trim()
    .split(" ");
  const [tagObject, targetType, commit, taggerDate] = fields;
  if (targetType !== "commit") refuse("not_annotated", "tag of a non-commit");
  if (sha !== commit && sha !== tagObject) refuse("sha_mismatch");

  if (!allowedSignersFile || !fs.existsSync(allowedSignersFile)) {
    throw new Error("allowed signers file missing");
  }
  const signers = ["-c", `gpg.ssh.allowedSignersFile=${allowedSignersFile}`];
  // Decide on the exit code alone: a key that is not allowed still prints
  // "Good ... signature" before "No principal matched".
  const tagCheck = git(gitDir, [...signers, "verify-tag", ref], {
    allowFailure: true,
  });
  if (tagCheck.status !== 0) refuse("bad_signature");
  const commitCheck = git(gitDir, [...signers, "verify-commit", commit], {
    allowFailure: true,
  });
  if (commitCheck.status !== 0) refuse("bad_commit_signature");

  const raw = git(gitDir, ["cat-file", "commit", commit]).stdout;
  const headers = raw.slice(0, raw.indexOf("\n\n"));
  if (/^parent /m.test(headers)) refuse("not_orphan");
  const tree = git(gitDir, ["ls-tree", "-r", "--name-only", commit])
    .stdout.split("\n")
    .filter(Boolean);
  if (tree.length !== 1 || tree[0] !== CALLER_PATH) refuse("bad_tree");
  const message = git(gitDir, ["log", "-1", "--format=%B", commit]).stdout;
  if (message.trim() !== `pr-request ${id}`) refuse("bad_commit_message");

  const taggedAt = Number(taggerDate) * 1000;
  if (
    !Number.isFinite(taggedAt) ||
    now - taggedAt > policy.maxAgeSeconds * 1000 ||
    taggedAt - now > policy.maxFutureSeconds * 1000
  ) {
    refuse("stale");
  }

  const subject = git(gitDir, [
    "for-each-ref",
    "--format=%(contents:subject)",
    ref,
  ]).stdout.trim();
  const subjectMatch = /^pr-request v1 ([a-z]+) (\S+)$/.exec(subject);
  if (!subjectMatch) refuse("bad_subject");
  if (subjectMatch[2] !== id) refuse("id_mismatch", "subject");

  const body = git(gitDir, [
    "for-each-ref",
    "--format=%(contents:body)",
    ref,
  ]).stdout;
  if (Buffer.byteLength(body) > MAX_MESSAGE) refuse("bad_json", "too large");
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    refuse("bad_json");
  }
  if (parsed?.op !== subjectMatch[1]) {
    if (!OPS.includes(parsed?.op)) refuse("unknown_op");
    refuse("bad_subject", "op differs from the request");
  }
  const branch =
    typeof defaultBranch === "function" ? await defaultBranch() : defaultBranch;
  return validateRequest(parsed, {
    repo,
    policy,
    defaultBranch: branch,
    id,
  });
}

// ---------------------------------------------------------------------------
// Carrying a request out. `api(method, path, body)` resolves to
// {status, data}; `graphql(query, variables)` resolves to `data` or throws.

const encodePath = (name) => name.split("/").map(encodeURIComponent).join("/");

class ApiFailure extends Error {}

const expect = (response, method, apiPath, ...statuses) => {
  if (!statuses.includes(response.status)) {
    const message = response.data?.message ?? "";
    const errors = (response.data?.errors ?? [])
      .map((error) => error.message ?? error.code ?? "")
      .filter(Boolean)
      .join("; ");
    throw new ApiFailure(
      `${method} ${apiPath} -> ${response.status} ${message}${errors ? ` (${errors})` : ""}`,
    );
  }
  return response.data;
};

const marker = (id) => `<!-- pr-request:${id} -->`;
const withMarker = (body, id) => `${body}\n\n${marker(id)}`;

async function openPull(req, { api }, base, allowBotBranch) {
  const apiPath = `${base}/pulls/${req.pr}`;
  const response = await api("GET", apiPath);
  if (response.status === 404) refuse("pr_not_open", `#${req.pr}`);
  const pull = expect(response, "GET", apiPath, 200);
  if (pull.state !== "open") refuse("pr_not_open", `#${req.pr}`);
  if (allowBotBranch) {
    const bots = allowBotBranch.map((bot) => bot.replace(/[^a-z0-9-]/g, ""));
    const ownBranch = new RegExp(`^work/(${bots.join("|")})/`);
    if (
      pull.head?.repo?.full_name?.toLowerCase() !== req.repo.toLowerCase() ||
      !ownBranch.test(pull.head?.ref ?? "")
    ) {
      refuse("pr_not_bot_branch", `#${req.pr}`);
    }
  }
  return pull;
}

async function hasMarker(api, listPath, id) {
  for (let page = 1; page <= 10; page++) {
    const apiPath = `${listPath}?per_page=100&page=${page}`;
    const items = expect(await api("GET", apiPath), "GET", apiPath, 200);
    if (items.some((item) => (item.body ?? "").includes(marker(id)))) {
      return true;
    }
    if (items.length < 100) return false;
  }
  return false;
}

const THREADS = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id isResolved comments(first: 100) { nodes { databaseId } } }
      }
    }
  }
}`;

export async function runRequest(req, { api, graphql, policy = {} }) {
  const base = `/repos/${req.repo}`;
  const botBranches = policy.bots ?? [req.bot];
  switch (req.op) {
    case "open": {
      const branchPath = `${base}/branches/${encodePath(req.head)}`;
      const branch = await api("GET", branchPath);
      if (branch.status === 404) refuse("head_missing");
      expect(branch, "GET", branchPath, 200);
      const owner = req.repo.split("/")[0];
      const listPath = `${base}/pulls?state=open&head=${encodeURIComponent(`${owner}:${req.head}`)}`;
      const open = expect(await api("GET", listPath), "GET", listPath, 200);
      if (open.length > 0) refuse("exists", `#${open[0].number}`);
      const created = expect(
        await api("POST", `${base}/pulls`, {
          title: req.title,
          head: req.head,
          base: req.base,
          body: req.body,
          draft: req.draft,
        }),
        "POST",
        `${base}/pulls`,
        201,
      );
      return { op: req.op, repo: req.repo, number: created.number };
    }
    case "edit": {
      await openPull(req, { api }, base, botBranches);
      const patch = {};
      if ("title" in req) patch.title = req.title;
      if ("body" in req) patch.body = req.body;
      const apiPath = `${base}/pulls/${req.pr}`;
      expect(await api("PATCH", apiPath, patch), "PATCH", apiPath, 200);
      return { op: req.op, repo: req.repo, number: req.pr };
    }
    case "ready":
    case "draft": {
      const pull = await openPull(req, { api }, base, botBranches);
      const wantDraft = req.op === "draft";
      if (Boolean(pull.draft) !== wantDraft) {
        const mutation = wantDraft
          ? "convertPullRequestToDraft"
          : "markPullRequestReadyForReview";
        await graphql(
          `mutation($id: ID!) { ${mutation}(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`,
          { id: pull.node_id },
        );
      }
      return { op: req.op, repo: req.repo, number: req.pr };
    }
    case "comment": {
      await openPull(req, { api }, base, null);
      const listPath = `${base}/issues/${req.pr}/comments`;
      if (await hasMarker(api, listPath, req.id)) refuse("duplicate");
      expect(
        await api("POST", listPath, { body: withMarker(req.body, req.id) }),
        "POST",
        listPath,
        201,
      );
      return { op: req.op, repo: req.repo, number: req.pr };
    }
    case "reply": {
      await openPull(req, { api }, base, null);
      const commentPath = `${base}/pulls/comments/${req.comment_id}`;
      const found = await api("GET", commentPath);
      if (found.status === 404) refuse("comment_not_found");
      const comment = expect(found, "GET", commentPath, 200);
      if (
        !(comment.pull_request_url ?? "").endsWith(`${base}/pulls/${req.pr}`)
      ) {
        refuse("comment_not_found", "comment is on another pull request");
      }
      const top = comment.in_reply_to_id ?? comment.id;
      if (await hasMarker(api, `${base}/pulls/${req.pr}/comments`, req.id)) {
        refuse("duplicate");
      }
      const replyPath = `${base}/pulls/${req.pr}/comments/${top}/replies`;
      expect(
        await api("POST", replyPath, { body: withMarker(req.body, req.id) }),
        "POST",
        replyPath,
        201,
      );
      return { op: req.op, repo: req.repo, number: req.pr };
    }
    case "resolve": {
      await openPull(req, { api }, base, null);
      const [owner, name] = req.repo.split("/");
      let after = null;
      for (let page = 0; page < 10; page++) {
        const data = await graphql(THREADS, {
          owner,
          name,
          number: req.pr,
          after,
        });
        const threads = data.repository.pullRequest.reviewThreads;
        const thread = threads.nodes.find((node) =>
          node.comments.nodes.some(
            (comment) => comment.databaseId === req.comment_id,
          ),
        );
        if (thread) {
          if (!thread.isResolved) {
            await graphql(
              "mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }",
              { id: thread.id },
            );
          }
          return { op: req.op, repo: req.repo, number: req.pr };
        }
        if (!threads.pageInfo.hasNextPage) break;
        after = threads.pageInfo.endCursor;
      }
      refuse("comment_not_found");
    }
  }
  throw new Error(`unhandled op ${req.op}`);
}

// ---------------------------------------------------------------------------
// The workflow's three steps.

function githubClient(env) {
  const token = env.GH_TOKEN;
  const apiUrl = env.GITHUB_API_URL ?? "https://api.github.com";
  const graphqlUrl = env.GITHUB_GRAPHQL_URL ?? `${apiUrl}/graphql`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "burnt-labs-pr-request",
  };
  const api = async (method, apiPath, body) => {
    const response = await fetch(`${apiUrl}${apiPath}`, {
      method,
      headers: body
        ? { ...headers, "Content-Type": "application/json" }
        : headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: "non-JSON response" };
    }
    return { status: response.status, data };
  };
  const graphql = async (query, variables) => {
    const response = await fetch(graphqlUrl, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.errors?.length) {
      const messages = (payload.errors ?? [])
        .map((error) => error.message)
        .join("; ");
      throw new ApiFailure(
        `graphql -> ${response.status} ${messages || payload.message || ""}`,
      );
    }
    return payload.data;
  };
  return { api, graphql };
}

const platformDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "pr-request",
);

const requestFile = (env) =>
  path.join(env.RUNNER_TEMP ?? "/tmp", "pr-request.json");

function report(line, env) {
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  }
}

function fetchTag(env, ref) {
  const gitDir = path.join(env.RUNNER_TEMP ?? "/tmp", "pr-request-repo");
  fs.rmSync(gitDir, { recursive: true, force: true });
  fs.mkdirSync(gitDir, { recursive: true });
  git(gitDir, ["init", "-q"]);
  const server = env.GITHUB_SERVER_URL ?? "https://github.com";
  const basic = Buffer.from(`x-access-token:${env.GH_TOKEN}`).toString(
    "base64",
  );
  // The token travels in the environment, never in argv. actions/checkout is
  // not used: for a tag it fetches the commit and turns the annotated tag
  // into a lightweight one, which then can't be verified.
  git(
    gitDir,
    [
      "fetch",
      "--no-tags",
      "--depth=1",
      `${server}/${env.GITHUB_REPOSITORY}`,
      `+${ref}:${ref}`,
    ],
    {
      env: {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `http.${server}/.extraheader`,
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      },
    },
  );
  return gitDir;
}

async function cliVerify(env) {
  const ref = env.GITHUB_REF ?? "";
  if (!REF.test(ref) || !ID.test(REF.exec(ref)[1])) refuse("bad_ref");
  const policy = JSON.parse(
    fs.readFileSync(path.join(platformDir, "policy.json"), "utf8"),
  );
  const gitDir = fetchTag(env, ref);
  const { api } = githubClient(env);
  const req = await verifyRequest({
    gitDir,
    ref,
    sha: env.GITHUB_SHA,
    repo: env.GITHUB_REPOSITORY,
    now: Date.now(),
    allowedSignersFile: path.join(platformDir, "allowed_signers"),
    policy,
    defaultBranch: async () => {
      const apiPath = `/repos/${env.GITHUB_REPOSITORY}`;
      return expect(await api("GET", apiPath), "GET", apiPath, 200)
        .default_branch;
    },
  });
  const file = requestFile(env);
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, JSON.stringify(req), { mode: 0o600 });
  report(`pr-request: verified: ${req.op} ${req.repo} ${req.id}`, env);
}

async function cliRun(env) {
  const req = JSON.parse(fs.readFileSync(requestFile(env), "utf8"));
  const policy = JSON.parse(
    fs.readFileSync(path.join(platformDir, "policy.json"), "utf8"),
  );
  const result = await runRequest(req, { ...githubClient(env), policy });
  report(`pr-request: done: ${result.op} ${result.repo}#${result.number}`, env);
}

async function cliDeleteTag(env) {
  const ref = env.GITHUB_REF ?? "";
  if (!ref.startsWith("refs/tags/pr/")) {
    console.log("pr-request: not a request tag; nothing to delete");
    return;
  }
  const name = ref.slice("refs/".length);
  const { api } = githubClient(env);
  const apiPath = `/repos/${env.GITHUB_REPOSITORY}/git/refs/${encodePath(name)}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const response = await api("DELETE", apiPath);
    if ([204, 404, 422].includes(response.status)) {
      console.log(`pr-request: request tag ${name} deleted`);
      return;
    }
    if (response.status < 500) {
      console.log(
        `::warning title=pr-request tag::could not delete ${name}: ${response.status}`,
      );
      return;
    }
  }
  throw new ApiFailure(`DELETE ${apiPath} answered 5xx twice`);
}

async function main(command, env) {
  try {
    if (command === "verify") await cliVerify(env);
    else if (command === "run") await cliRun(env);
    else if (command === "delete-tag") await cliDeleteTag(env);
    else {
      console.error("usage: pr-request.mjs verify|run|delete-tag");
      return 2;
    }
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      console.log(`::error title=pr-request refused::${error.reason}`);
      console.log(`pr-request: refused: ${error.message}`);
      if (env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(
          env.GITHUB_STEP_SUMMARY,
          `pr-request: refused: ${error.message}\n`,
        );
      }
    } else {
      console.log(`::error title=pr-request failed::${error.message}`);
      console.log(`pr-request: failed: ${error.message}`);
    }
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv[2], process.env);
}
