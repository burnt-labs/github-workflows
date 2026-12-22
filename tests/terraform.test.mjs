import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertApplyContext,
  assertPlanContext,
  assertReviewed,
  countChanges,
  fingerprint,
  loadTerraformPolicy,
  maxPlanText,
  planFor,
  renderSummary,
  validateTerraformPolicy,
} from "../scripts/terraform.mjs";

const stack = {
  workingDirectory: "environments/master/aws/example",
  awsRegion: "us-east-1",
  awsPlanRoleArn: "arn:aws:iam::123456789012:role/terraform-example-plan",
  awsProfile: "example-master",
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
  const run = (patch, policy = valid(), name = "example") =>
    assertApplyContext(policy, name, { ...context, ...patch });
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
  assert.throws(() => run({}, valid({ apply: undefined })), /no apply/);
  assert.throws(() => run({}, valid(), "toString"), /no apply/);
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

test("the summary keeps the plan inside its fence and under GitHub's limit", () => {
  const counts = { import: 0, add: 2, change: 0, destroy: 0 };
  const source = { commit: "abc", head: "def", fingerprint: "f0f0" };
  const summary = renderSummary("example", source, counts, "a\n```\n# b\n");
  assert.match(summary, /`abc`, the merge of pull request head `def`/);
  assert.match(summary, /Plan fingerprint: `f0f0`/);
  assert.match(summary, /2 to add, 0 to change, 0 to destroy or replace/);
  assert.match(summary, /\n````\na\n```\n# b\n````\n$/);
  const long = renderSummary("example", source, counts, "x".repeat(2e6));
  assert.ok(Buffer.byteLength(long) < 1024 * 1024);
  assert.ok(long.length > maxPlanText);
  assert.match(long, /cut: the full plan is in the job log/);
});

test("the bundle writes outputs, shows the plan, and fails on a destroy", (t) => {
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
          SOURCE_SHA: "abc",
          SOURCE_HEAD_SHA: "def",
          GITHUB_OUTPUT: file("output"),
          GITHUB_STEP_SUMMARY: file("summary"),
          PLAN_JSON: file("plan.json"),
          PLAN_TEXT: file("plan.txt"),
          ...env,
        },
      },
    );
  const source = {
    SOURCE_EVENT: "pull_request",
    SOURCE_REPOSITORY: "burnt-labs/example",
    SOURCE_HEAD_REPOSITORY: "burnt-labs/example",
  };
  assert.equal(run("policy", source).status, 0);
  assert.match(
    fs.readFileSync(file("output"), "utf8"),
    /^terragrunt-version=0\.75\.3$/m,
  );
  const fork = run("policy", { ...source, SOURCE_HEAD_REPOSITORY: "x/y" });
  assert.equal(fork.status, 1);
  assert.match(fork.stderr, /same repository/);

  fs.writeFileSync(file("plan.txt"), "the plan\n");
  fs.writeFileSync(
    file("plan.json"),
    JSON.stringify(plan({ actions: ["create"] })),
  );
  assert.equal(run("review").status, 0);
  fs.writeFileSync(
    file("plan.json"),
    JSON.stringify(plan({ actions: ["delete"] })),
  );
  const destroy = run("review");
  assert.equal(destroy.status, 1);
  assert.match(destroy.stderr, /destroys or replaces 1/);
  assert.equal(
    fs.readFileSync(file("summary"), "utf8").match(/the plan/g).length,
    2,
  );

  // An apply passes only with the fingerprint of the same plan.
  const create = plan({ actions: ["create"] });
  fs.writeFileSync(file("plan.json"), JSON.stringify(create));
  const apply = (reviewed) =>
    run("review", { TERRAFORM_OPERATION: "apply", REVIEWED_PLAN: reviewed });
  assert.equal(apply(fingerprint(create)).status, 0);
  assert.match(apply("0".repeat(64)).stderr, /not the reviewed plan/);
  assert.match(apply("").stderr, /not the reviewed plan/);
  assert.equal(run("policy", { TERRAFORM_OPERATION: "destroy" }).status, 1);
});
