import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertApplyContext,
  assertDeclared,
  assertHumanReview,
  assertPlanContext,
  assertReviewed,
  countChanges,
  errorHeadings,
  fingerprint,
  loadTerraformPolicy,
  planFor,
  renderSummary,
  validateTerraformPolicy,
} from "../scripts/terraform.mjs";

const key = 'module.wrapper["example"].aws_kms_key.this[0]';
const alias = "aws_kms_alias.example";
const stack = {
  workingDirectory: "environments/master/aws/example",
  awsRegion: "us-east-1",
  awsPlanRoleArn: "arn:aws:iam::123456789012:role/terraform-example-plan",
  awsProfile: "example-master",
  resources: [key, alias],
  apply: {
    awsRoleArn: "arn:aws:iam::123456789012:role/terraform-example-apply",
    githubEnvironment: "aws-example",
    approvers: ["a-person"],
  },
};
const valid = (patch = {}) => ({
  schemaVersion: 1,
  stacks: { example: { ...stack, ...patch } },
});

function repository(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "terraform-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, stack.workingDirectory), { recursive: true });
  fs.mkdirSync(path.join(root, ".github"));
  fs.writeFileSync(
    path.join(root, stack.workingDirectory, "terragrunt.hcl"),
    "",
  );
  fs.writeFileSync(path.join(root, ".terraform-version"), "1.9.5\n");
  fs.writeFileSync(path.join(root, ".terragrunt-version"), "0.75.3\n");
  fs.writeFileSync(
    path.join(root, ".github/terraform-policy.jsonc"),
    `// comment\n${JSON.stringify(valid())}`,
  );
  return root;
}

test("a complete policy validates and bad values are refused", () => {
  assert.doesNotThrow(() => validateTerraformPolicy(valid()));
  assert.doesNotThrow(() =>
    validateTerraformPolicy(valid({ awsProfile: undefined })),
  );
  for (const [policy, message] of [
    [{ ...valid(), extra: 1 }, /unknown fields/],
    [{ ...valid(), schemaVersion: 2 }, /schemaVersion/],
    [{ schemaVersion: 1, stacks: {} }, /at least one stack/],
    [{ schemaVersion: 1, stacks: { "Bad Name": stack } }, /stack name/],
    [valid({ secret: "TOKEN" }), /unknown fields/],
    [valid({ workingDirectory: "../other" }), /workingDirectory/],
    [valid({ workingDirectory: "a/../../b" }), /repository-relative/],
    [valid({ workingDirectory: "/etc" }), /workingDirectory/],
    [valid({ awsRegion: "us-east-1\nx=y" }), /awsRegion/],
    [valid({ awsPlanRoleArn: "arn:aws:iam::1:user/x" }), /awsPlanRoleArn/],
    [valid({ awsProfile: "a b" }), /awsProfile/],
    [valid({ resources: undefined }), /at least one address/],
    [valid({ resources: [] }), /at least one address/],
    [valid({ resources: ["a.b`"] }), /resource address/],
    [valid({ resources: ["a.b|c"] }), /resource address/],
    [valid({ resources: ["a.b\n"] }), /resource address/],
    [valid({ apply: undefined }), /apply must be an object/],
    ...[
      [{ approvers: [] }, /at least one/],
      [{ approvers: ["some-app[bot]"] }, /approver/],
      [{ awsRoleArn: stack.awsPlanRoleArn }, /differ from the plan role/],
      [{ githubEnvironment: "preview-x" }, /githubEnvironment/],
      [{ extra: 1 }, /unknown fields/],
    ].map(([patch, message]) => [
      valid({ apply: { ...stack.apply, ...patch } }),
      message,
    ]),
  ])
    assert.throws(() => validateTerraformPolicy(policy), message);
});

test("a plan runs only for a same-repository pull request", () => {
  const context = {
    event: "pull_request",
    repository: "burnt-labs/example",
    headRepository: "burnt-labs/example",
  };
  assert.doesNotThrow(() => assertPlanContext(context));
  for (const patch of [
    { event: "push" },
    { event: "pull_request_target" },
    { event: "workflow_dispatch" },
    { headRepository: "someone/example" },
    { headRepository: "" },
    { repository: "", headRepository: "" },
  ])
    assert.throws(() => assertPlanContext({ ...context, ...patch }));
});

test("the plan reads the pinned versions and refuses an undeclared stack", (t) => {
  const root = repository(t);
  const policy = loadTerraformPolicy(root);
  assert.deepEqual(planFor(root, policy, "example"), {
    "working-directory": stack.workingDirectory,
    "aws-region": "us-east-1",
    "aws-role-arn": stack.awsPlanRoleArn,
    "github-environment": "",
    "aws-profile": "example-master",
    "terraform-version": "1.9.5",
    "terragrunt-version": "0.75.3",
  });
  const apply = planFor(root, policy, "example", "apply");
  assert.equal(apply["aws-role-arn"], stack.apply.awsRoleArn);
  assert.equal(apply["github-environment"], "aws-example");
  assert.throws(() => planFor(root, policy, "other"), /not in the policy/);
  assert.throws(() => planFor(root, policy, "toString"), /not in the policy/);
  assert.throws(() => loadTerraformPolicy(root, "../x.jsonc"), /policy path/);
  fs.writeFileSync(path.join(root, ".terraform-version"), "latest\n");
  assert.throws(() => planFor(root, policy, "example"), /terraform-version/);
});

test("an apply needs an approver, the default branch and a fingerprint", () => {
  const context = {
    event: "workflow_dispatch",
    ref: "refs/heads/main",
    defaultBranch: "main",
    actors: ["a-person", "a-person"],
    reviewed: "a".repeat(64),
  };
  const run = (patch) =>
    assertApplyContext(["a-person"], { ...context, ...patch });
  assert.doesNotThrow(() => run({}));
  for (const [patch, message] of [
    [{ event: "push" }, /workflow_dispatch/],
    [{ event: "pull_request" }, /workflow_dispatch/],
    [{ ref: "refs/heads/work" }, /default branch/],
    [{ ref: "refs/tags/main" }, /default branch/],
    [{ ref: "refs/heads/", defaultBranch: "" }, /default branch/],
    [{ actors: ["other", "a-person"] }, /not an approver/],
    [{ actors: ["a-person", "some-app[bot]"] }, /not an approver/],
    [{ actors: ["a-person", undefined] }, /not an approver/],
    [{ reviewed: "" }, /fingerprint/],
    [{ reviewed: "abc" }, /fingerprint/],
  ])
    assert.throws(() => run(patch), message);
});

const plan = (...changes) => ({
  format_version: "1.2",
  resource_changes: changes.map((change) => ({ change })),
});

test("changes are counted and unknown actions count as destructive", () => {
  assert.deepEqual(
    countChanges(
      plan(
        { actions: ["no-op"] },
        { actions: ["read"] },
        { actions: ["create"] },
        { actions: ["update"] },
        { actions: ["no-op"], importing: { id: "x" } },
        { actions: ["delete"] },
        { actions: ["delete", "create"] },
        { actions: ["create", "delete"] },
        { actions: ["something-new"] },
      ),
    ),
    { import: 1, add: 1, change: 1, destroy: 4 },
  );
  assert.throws(() => countChanges({ format_version: "2.0" }), /format/);
  assert.throws(() => countChanges({ ...plan(), errored: true }), /incomplete/);
});

test("a fingerprint covers values and configuration, not order or clock", () => {
  const change = (address, after) => ({
    address,
    change: { actions: ["create"], after },
  });
  const base = {
    format_version: "1.2",
    timestamp: "one",
    resource_changes: [change("a", { x: 1, y: 2 }), change("b", {})],
    configuration: { root_module: {} },
  };
  const same = {
    ...base,
    timestamp: "two",
    resource_changes: [change("b", {}), change("a", { y: 2, x: 1 })],
  };
  const reviewed = fingerprint(base);
  assert.doesNotThrow(() => assertReviewed(same, reviewed));
  for (const other of [
    { ...base, resource_changes: [change("a", { x: 1, y: 3 }), change("b")] },
    { ...base, resource_changes: [] },
    { ...base, output_changes: { o: { actions: ["create"] } } },
    { ...base, configuration: { root_module: { resources: [] } } },
    { ...base, variables: { release: { value: "2" } } },
  ])
    assert.throws(() => assertReviewed(other, reviewed), /not the reviewed/);
  assert.throws(() => assertReviewed(base, ""), /not the reviewed/);
});

const head = "a".repeat(40);
const newer = "b".repeat(40);
const merge = "c".repeat(40);
const approval = {
  user: { login: "a-person", type: "User" },
  state: "APPROVED",
  commit_id: head,
};

// GitHub's answers for a pull request that an approver has approved at `head`
// and that is merged as `merge`. A test changes one of them.
function answers(patch = {}) {
  const pull = {
    number: 7,
    state: "open",
    user: { login: "some-app[bot]" },
    head: { sha: head, repo: { full_name: "burnt-labs/example" } },
    base: { ref: "main" },
    merged_at: "2026-01-01T00:00:00Z",
    merge_commit_sha: merge,
    ...patch.pull,
  };
  return {
    "contents/.github/terraform-policy.jsonc?ref=main": JSON.stringify(valid()),
    "pulls/7": pull,
    "pulls/7/reviews?per_page=100&page=1": [approval],
    "git/ref/heads/main": { object: { sha: merge } },
    [`commits/${merge}/pulls`]: [pull],
    [`git/commits/${merge}`]: { tree: { sha: "tree" } },
    [`git/commits/${head}`]: { tree: { sha: "tree" } },
    ...patch.api,
  };
}
const planRun = {
  operation: "plan",
  stack: "example",
  policyPath: ".github/terraform-policy.jsonc",
  event: "pull_request",
  repository: "burnt-labs/example",
  headRepository: "burnt-labs/example",
  defaultBranch: "main",
  number: "7",
  commit: head,
};
const applyRun = {
  ...planRun,
  operation: "apply",
  event: "workflow_dispatch",
  ref: "refs/heads/main",
  actors: ["a-person", "a-person"],
  reviewed: "a".repeat(64),
  number: "",
  commit: merge,
};
const judge = (context, api) =>
  assertHumanReview(context, async (resource) => {
    if (!Object.hasOwn(api, resource)) throw new Error(`404 ${resource}`);
    return api[resource];
  });
const reviews = (...list) => ({
  api: { "pulls/7/reviews?per_page=100&page=1": list },
});

test("a plan and an apply pass with an approver's review of the commit", async () => {
  await judge(planRun, answers());
  await judge(applyRun, answers({ pull: { state: "closed" } }));
  // A later comment keeps the approval.
  await judge(
    planRun,
    answers(reviews(approval, { ...approval, state: "COMMENTED" })),
  );
  // The approval may be on a later page.
  const other = { ...approval, user: { login: "x", type: "User" } };
  await judge(
    planRun,
    answers({
      api: {
        "pulls/7/reviews?per_page=100&page=1": Array(100).fill(other),
        "pulls/7/reviews?per_page=100&page=2": [approval],
      },
    }),
  );
});

test("a missing, stale or withdrawn approval is refused in both operations", async () => {
  for (const [list, message] of [
    [[], /waiting for a-person/],
    [[{ ...approval, commit_id: newer }], /waiting for/],
    [[{ ...approval, state: "COMMENTED" }], /waiting for/],
    [[{ ...approval, state: "DISMISSED" }], /waiting for/],
    [[approval, { ...approval, state: "DISMISSED" }], /waiting for/],
    [[approval, { ...approval, state: "CHANGES_REQUESTED" }], /requested/],
    [[{ ...approval, user: { login: "other", type: "User" } }], /waiting for/],
    [[{ ...approval, user: { login: "a-person", type: "Bot" } }], /waiting/],
    [[{ ...approval, user: null }], /waiting for/],
  ])
    for (const run of [planRun, applyRun])
      await assert.rejects(judge(run, answers(reviews(...list))), message);
  // An author cannot approve, whatever GitHub returns.
  await assert.rejects(
    judge(planRun, answers({ pull: { user: { login: "a-person" } } })),
    /waiting for/,
  );
});

test("a plan is refused when the pull request is not what the run saw", async () => {
  const fork = { sha: head, repo: { full_name: "someone/example" } };
  for (const [pull, message] of [
    [{ head: { ...fork, sha: newer } }, /same repository/],
    [{ head: fork }, /same repository/],
    [{ head: { sha: head, repo: null } }, /same repository/],
    [
      { head: { sha: newer, repo: { full_name: "burnt-labs/example" } } },
      /newer commit/,
    ],
    [{ state: "closed" }, /not open/],
    [{ base: { ref: "work" } }, /default branch/],
  ])
    await assert.rejects(judge(planRun, answers({ pull })), message);
  for (const [patch, message] of [
    [{ event: "pull_request_target" }, /only on pull_request/],
    [{ headRepository: "someone/example" }, /same repository/],
    [{ number: "" }, /no number/],
    [{ number: "7/../8" }, /no number/],
    [{ commit: "main" }, /full commit SHA/],
    [{ policyPath: "../x" }, /policy path/],
    [{ stack: "other" }, /default branch's policy/],
    [{ stack: "toString" }, /default branch's policy/],
  ])
    await assert.rejects(judge({ ...planRun, ...patch }, answers()), message);
});

test("an apply is refused unless the default branch holds only approved files", async () => {
  const api = (patch) => answers({ api: patch });
  for (const [state, message] of [
    [api({ "git/ref/heads/main": { object: { sha: newer } } }), /has moved/],
    [api({ [`commits/${merge}/pulls`]: [] }), /not the merge of one/],
    [answers({ pull: { merged_at: null } }), /not the merge of one/],
    [answers({ pull: { merge_commit_sha: newer } }), /not the merge of one/],
    [answers({ pull: { base: { ref: "work" } } }), /default branch/],
    [api({ [`git/commits/${merge}`]: { tree: { sha: "more" } } }), /differ/],
    [
      api({ [`git/commits/${merge}`]: {}, [`git/commits/${head}`]: {} }),
      /differ/,
    ],
  ])
    await assert.rejects(judge(applyRun, state), message);
  await assert.rejects(
    judge({ ...applyRun, actors: ["a-person", "other"] }, answers()),
    /not an approver/,
  );
});

test("the default branch names the approvers, and GitHub errors refuse", async () => {
  const policy = "contents/.github/terraform-policy.jsonc?ref=main";
  const named = (approvers) => ({
    ...stack,
    // An older policy on the default branch may lack a newer field.
    resources: undefined,
    apply: { ...stack.apply, approvers },
  });
  const source = (value) =>
    answers({
      api: {
        [policy]: JSON.stringify({ schemaVersion: 1, stacks: value }),
      },
    });
  await judge(planRun, source({ example: named(["a-person"]) }));
  await assert.rejects(
    judge(planRun, source({ example: named(["other"]) })),
    /waiting for other/,
  );
  for (const stacks of [
    {},
    { example: {} },
    { example: named([]) },
    { example: named(["some-app[bot]"]) },
  ])
    await assert.rejects(judge(planRun, source(stacks)), /Terraform/);
  for (const [run, resources] of [
    [planRun, [policy, "pulls/7", "pulls/7/reviews?per_page=100&page=1"]],
    [applyRun, ["git/ref/heads/main", `git/commits/${head}`]],
  ])
    for (const resource of resources) {
      const state = answers();
      delete state[resource];
      await assert.rejects(judge(run, state), /404/);
    }
});

const resource = (address, change) => ({ address, change });

test("a plan may cover only the resources that the policy lists", () => {
  const noop = { actions: ["no-op"] };
  const covers = (...changes) =>
    assertDeclared({ resource_changes: changes }, stack.resources);
  covers(resource(key, noop), resource(alias, noop));
  for (const change of [
    resource('module.wrapper["other"].aws_kms_key.this[0]', noop),
    resource("data.external.x", { actions: ["read"] }),
    { ...resource(key, noop), deposed: "abc" },
    { change: noop },
  ])
    assert.throws(
      () => covers(resource(key, noop), change),
      (error) =>
        /covers 1 resource\(s\) that the policy does not list/.test(
          error.message,
        ) && !/other|external/.test(error.message),
    );
});

test("the summary shows the listed resources and no text of the plan", () => {
  const evil = "```\n# INJECTED | <b>";
  const text = renderSummary(
    "example",
    { commit: head, fingerprint: "f0f0" },
    {
      format_version: "1.2",
      resource_changes: [
        resource(key, {
          actions: ["update"],
          before: {
            bypass_policy_lockout_safety_check: true,
            deletion_window_in_days: 30,
            description: "INJECTED before",
            multi_region: false,
            tags_all: { Name: "x" },
            is_enabled: true,
          },
          after: {
            bypass_policy_lockout_safety_check: false,
            deletion_window_in_days: 7,
            description: evil,
            multi_region: false,
            tags_all: { Name: "x" },
            is_enabled: false,
            [evil]: true,
          },
          after_unknown: { policy: true, tags_all: {} },
          after_sensitive: { is_enabled: true },
        }),
      ],
      output_changes: {
        [evil]: { actions: ["create"], after: evil },
        same: { actions: ["no-op"] },
      },
      configuration: { root_module: { note: evil } },
    },
    stack.resources,
  );
  assert.doesNotMatch(text, /INJECTED|<b>|```/);
  assert.match(text, new RegExp(`Planned from \`${head}\``));
  assert.match(text, /Plan fingerprint: `f0f0`/);
  assert.match(
    text,
    /0 to add, 1 to change, 0 to destroy or replace, 1 output\(s\) to change/,
  );
  const [first, second] = text.split("\n").filter((l) => l.startsWith("| `"));
  assert.equal(
    first,
    `| \`${key}\` | change | \`other\`, ` +
      "`bypass_policy_lockout_safety_check` (true to false), " +
      "`deletion_window_in_days` (30 to 7), `description`, `is_enabled`, `policy` |",
  );
  assert.equal(second, `| \`${alias}\` | not in the plan | |`);
});

test("a failure shows only error headings", () => {
  const log = [
    "secret plan text",
    "\u001b[31m│\u001b[0m \u001b[1mError: \u001b[0mreading KMS Key",
    "│ detail with a value",
    `Error: ${"x".repeat(1000)}`,
    ...Array.from({ length: 50 }, (_, i) => `Error: ${i % 25}`),
  ].join("\n");
  const shown = errorHeadings(log);
  assert.equal(shown.length, 10);
  assert.equal(new Set(shown).size, 10);
  assert.match(shown[0], /^Error: .*reading KMS Key$/);
  assert.equal(shown[1].length, 300);
  assert.doesNotMatch(shown.join("\n"), /secret|detail|\u001b/);
});

test("the bundle asks GitHub for the approval and fails closed", async (t) => {
  const root = repository(t);
  let state = answers();
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push([request.headers.authorization, request.headers.accept]);
    const name = request.url.replace("/repos/burnt-labs/example/", "");
    const found = Object.hasOwn(state, name);
    response.writeHead(found ? 200 : 404);
    const body = found ? state[name] : {};
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const run = async (env) => {
    const child = spawn(
      process.execPath,
      [path.resolve("scripts/terraform.bundle.mjs"), "approval"],
      {
        cwd: root,
        env: {
          GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
          GITHUB_TOKEN: "token",
          TERRAFORM_OPERATION: "plan",
          TERRAFORM_STACK: "example",
          TERRAFORM_POLICY_PATH: planRun.policyPath,
          DEFAULT_BRANCH: "main",
          SOURCE_EVENT: "pull_request",
          SOURCE_REPOSITORY: "burnt-labs/example",
          SOURCE_HEAD_REPOSITORY: "burnt-labs/example",
          SOURCE_PULL_REQUEST: "7",
          SOURCE_COMMIT: head,
          ...env,
        },
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const [status] = await once(child, "close");
    return { status, stderr };
  };
  assert.deepEqual(await run({}), { status: 0, stderr: "" });
  assert.deepEqual(seen[0], [
    "Bearer token",
    "application/vnd.github.raw+json",
  ]);
  assert.equal(seen[1][1], "application/vnd.github+json");
  const apply = {
    TERRAFORM_OPERATION: "apply",
    SOURCE_EVENT: "workflow_dispatch",
    SOURCE_REF: "refs/heads/main",
    SOURCE_ACTOR: "a-person",
    SOURCE_TRIGGERING_ACTOR: "a-person",
    SOURCE_COMMIT: merge,
    REVIEWED_PLAN: "a".repeat(64),
  };
  assert.equal((await run(apply)).status, 0);
  assert.match(
    (await run({ ...apply, SOURCE_TRIGGERING_ACTOR: "other" })).stderr,
    /not an approver/,
  );
  // The same run again, after the approval went away.
  state = answers(reviews({ ...approval, state: "DISMISSED" }));
  const again = await run({});
  assert.equal(again.status, 1);
  assert.match(again.stderr, /waiting for a-person/);
  state = {};
  assert.match((await run({})).stderr, /GitHub answered 404/);
  assert.equal((await run({ GITHUB_TOKEN: "" })).status, 1);
});

test("the bundle writes outputs, summarizes, and fails on a destroy", (t) => {
  const root = repository(t);
  const file = (name) => path.join(root, name);
  const run = (command, env) =>
    spawnSync(
      process.execPath,
      [path.resolve("scripts/terraform.bundle.mjs"), command],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          TERRAFORM_OPERATION: "plan",
          TERRAFORM_STACK: "example",
          SOURCE_COMMIT: head,
          GITHUB_OUTPUT: file("output"),
          GITHUB_STEP_SUMMARY: file("summary"),
          PLAN_JSON: file("plan.json"),
          TERRAFORM_LOG: file("log"),
          ...env,
        },
      },
    );
  assert.equal(run("policy").status, 0);
  assert.match(
    fs.readFileSync(file("output"), "utf8"),
    /^terragrunt-version=0\.75\.3$/m,
  );
  const write = (...changes) =>
    fs.writeFileSync(
      file("plan.json"),
      JSON.stringify({ format_version: "1.2", resource_changes: changes }),
    );
  write(resource(key, { actions: ["create"] }));
  assert.equal(run("review").status, 0);
  write(resource(key, { actions: ["delete"] }));
  const destroy = run("review");
  assert.equal(destroy.status, 1);
  assert.match(destroy.stderr, /destroys or replaces 1/);
  const summary = fs.readFileSync(file("summary"), "utf8");
  assert.equal(summary.match(/### Terraform plan: example/g).length, 2);

  // An undeclared resource stops the job before anything is summarized.
  write(resource("aws_iam_role.other", { actions: ["no-op"] }));
  const other = run("review");
  assert.equal(other.status, 1);
  assert.match(other.stderr, /does not list/);
  assert.equal(fs.readFileSync(file("summary"), "utf8"), summary);

  fs.writeFileSync(file("log"), "plan text\nError: no access\n");
  const failure = run("failure");
  assert.equal(failure.status, 1);
  assert.equal(failure.stderr, "Terraform failed\n  Error: no access\n");

  // An apply passes only with the fingerprint of the same plan.
  const create = {
    format_version: "1.2",
    resource_changes: [resource(key, { actions: ["create"] })],
  };
  fs.writeFileSync(file("plan.json"), JSON.stringify(create));
  const apply = (reviewed) =>
    run("review", { TERRAFORM_OPERATION: "apply", REVIEWED_PLAN: reviewed });
  assert.equal(apply(fingerprint(create)).status, 0);
  assert.match(apply("0".repeat(64)).stderr, /not the reviewed plan/);
  assert.match(apply("").stderr, /not the reviewed plan/);
  assert.equal(run("policy", { TERRAFORM_OPERATION: "destroy" }).status, 1);
});
