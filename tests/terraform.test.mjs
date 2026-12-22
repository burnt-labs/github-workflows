import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertPlanContext,
  countChanges,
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
    "aws-plan-role-arn": stack.awsPlanRoleArn,
    "aws-profile": "example-master",
    "terraform-version": "1.9.5",
    "terragrunt-version": "0.75.3",
  });
  assert.throws(() => planFor(root, policy, "other"), /not in the policy/);
  assert.throws(() => planFor(root, policy, "toString"), /not in the policy/);
  assert.throws(() => loadTerraformPolicy(root, "../x.jsonc"), /policy path/);
  fs.writeFileSync(path.join(root, ".terraform-version"), "latest\n");
  assert.throws(() => planFor(root, policy, "example"), /terraform-version/);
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

test("the summary keeps the plan inside its fence and under GitHub's limit", () => {
  const counts = { import: 0, add: 2, change: 0, destroy: 0 };
  const source = { commit: "abc", head: "def" };
  const summary = renderSummary("example", source, counts, "a\n```\n# b\n");
  assert.match(summary, /`abc`, the merge of pull request head `def`/);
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
  assert.equal(run("summary").status, 0);
  fs.writeFileSync(
    file("plan.json"),
    JSON.stringify(plan({ actions: ["delete"] })),
  );
  const destroy = run("summary");
  assert.equal(destroy.status, 1);
  assert.match(destroy.stderr, /destroys or replaces 1/);
  assert.equal(
    fs.readFileSync(file("summary"), "utf8").match(/the plan/g).length,
    2,
  );
});
