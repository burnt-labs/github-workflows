// Terragrunt plans on pull requests, and the apply of a reviewed plan from the
// default branch. The consumer declares its stacks in
// `.github/terraform-policy.jsonc`; this file owns validation, the invocation
// guards, the plan fingerprint and the summary. The flow takes no secret: its
// only credentials are the stack's AWS roles.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getNodeValue, parseTree } from "jsonc-parser";

export const defaultPolicyPath = ".github/terraform-policy.jsonc";
// GitHub drops a job summary over 1 MiB.
export const maxPlanText = 900 * 1024;

const roleArn = /^arn:aws:iam::[0-9]{12}:role\/[A-Za-z0-9+=,.@_/-]+$/;
const fingerprintPattern = /^[0-9a-f]{64}$/;

function check(condition, message) {
  if (!condition) throw new Error(`Terraform ${message}`);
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

function relative(value, label) {
  text(value, /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/, label);
  check(
    !value.split("/").includes(".."),
    `${label} must be repository-relative`,
  );
}

function validateApply(apply, planRoleArn, label) {
  object(apply, ["awsRoleArn", "githubEnvironment", "approvers"], label);
  text(apply.awsRoleArn, roleArn, `${label} awsRoleArn`);
  check(
    apply.awsRoleArn !== planRoleArn,
    `${label} awsRoleArn must differ from the plan role`,
  );
  text(
    apply.githubEnvironment,
    /^(?!preview(?:-|$))[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/,
    `${label} githubEnvironment`,
  );
  check(
    Array.isArray(apply.approvers) && apply.approvers.length > 0,
    `${label} approvers must name at least one GitHub login`,
  );
  // An App login ends in [bot], which this pattern refuses.
  for (const login of apply.approvers)
    text(login, /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/, `${label} approver`);
}

export function validateTerraformPolicy(policy) {
  object(policy, ["schemaVersion", "stacks"], "policy");
  check(policy.schemaVersion === 1, "schemaVersion must be 1");
  check(
    policy.stacks &&
      typeof policy.stacks === "object" &&
      !Array.isArray(policy.stacks) &&
      Object.keys(policy.stacks).length > 0,
    "stacks must name at least one stack",
  );
  for (const [name, stack] of Object.entries(policy.stacks)) {
    text(name, /^[a-z0-9][a-z0-9-]{0,62}$/, "stack name");
    object(
      stack,
      [
        "workingDirectory",
        "awsRegion",
        "awsPlanRoleArn",
        "awsProfile",
        "apply",
      ],
      `stack ${name}`,
    );
    relative(stack.workingDirectory, `stack ${name} workingDirectory`);
    text(
      stack.awsRegion,
      /^[a-z]{2}(?:-[a-z]+)+-[0-9]$/,
      `stack ${name} awsRegion`,
    );
    text(stack.awsPlanRoleArn, roleArn, `stack ${name} awsPlanRoleArn`);
    if (stack.awsProfile !== undefined)
      text(
        stack.awsProfile,
        /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/,
        `stack ${name} awsProfile`,
      );
    if (stack.apply !== undefined)
      validateApply(stack.apply, stack.awsPlanRoleArn, `stack ${name} apply`);
  }
  return policy;
}

export function loadTerraformPolicy(root, policyPath = defaultPolicyPath) {
  relative(policyPath, "policy path");
  const errors = [];
  const tree = parseTree(
    fs.readFileSync(path.join(root, policyPath), "utf8"),
    errors,
    { allowTrailingComma: true },
  );
  check(tree && errors.length === 0, "policy is not valid JSONC");
  return validateTerraformPolicy(getNodeValue(tree));
}

// Fork code never gets the role, whatever the caller's settings are.
export function assertPlanContext({ event, repository, headRepository }) {
  check(event === "pull_request", "plan runs only on pull_request");
  check(
    repository && headRepository === repository,
    "plan runs only for branches of the same repository",
  );
}

// Only a person the stack names may apply, by hand and from the default branch.
// A re-run keeps the first actor, so the person who re-runs is checked as well.
export function assertApplyContext(
  policy,
  name,
  { event, ref, defaultBranch, actors, reviewed },
) {
  const apply = Object.hasOwn(policy.stacks, name)
    ? policy.stacks[name].apply
    : undefined;
  check(apply, `stack ${name} declares no apply`);
  check(event === "workflow_dispatch", "apply runs only on workflow_dispatch");
  check(
    defaultBranch && ref === `refs/heads/${defaultBranch}`,
    "apply runs only from the default branch",
  );
  for (const actor of actors)
    check(
      apply.approvers.includes(actor),
      `apply was started by ${actor || "nobody"}, who is not an approver`,
    );
  check(
    fingerprintPattern.test(reviewed ?? ""),
    "apply needs the fingerprint of the reviewed plan",
  );
}

function version(root, file) {
  const value = fs.readFileSync(path.join(root, file), "utf8").trim();
  text(value, /^[0-9]+\.[0-9]+\.[0-9]+$/, file);
  return value;
}

export function planFor(root, policy, name, operation = "plan") {
  check(
    typeof name === "string" && Object.hasOwn(policy.stacks, name),
    "stack is not in the policy",
  );
  const stack = policy.stacks[name];
  check(
    fs.existsSync(path.join(root, stack.workingDirectory, "terragrunt.hcl")),
    `stack ${name} has no terragrunt.hcl in its workingDirectory`,
  );
  return {
    "working-directory": stack.workingDirectory,
    "aws-region": stack.awsRegion,
    "aws-role-arn":
      operation === "apply" ? stack.apply.awsRoleArn : stack.awsPlanRoleArn,
    "github-environment":
      operation === "apply" ? stack.apply.githubEnvironment : "",
    "aws-profile": stack.awsProfile ?? "",
    "terraform-version": version(root, ".terraform-version"),
    "terragrunt-version": version(root, ".terragrunt-version"),
  };
}

// Anything but a known harmless action list counts as destructive, so an
// action Terraform adds later stops the job instead of passing as a change.
export function countChanges(plan) {
  check(
    /^1\./.test(plan?.format_version ?? "") && plan.errored !== true,
    "plan is incomplete or has an unknown format",
  );
  const counts = { import: 0, add: 0, change: 0, destroy: 0 };
  for (const { change } of plan.resource_changes ?? []) {
    if (change.importing) counts.import += 1;
    const actions = change.actions.join("/");
    if (actions === "create") counts.add += 1;
    else if (actions === "update") counts.change += 1;
    else if (!["no-op", "read", "forget"].includes(actions))
      counts.destroy += 1;
  }
  return counts;
}

const sorted = (value) => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted(value[key])]),
    );
  return value;
};

// Identifies what a plan would do: every resource and output change with its
// values, the input variables, and the configuration. The last two also cover
// what a plan text leaves out, such as a provisioner command.
export function fingerprint(plan) {
  const {
    resource_changes = [],
    output_changes = {},
    variables = {},
    configuration,
  } = plan;
  const changes = resource_changes.toSorted((a, b) =>
    `${a.address} ${a.deposed ?? ""}` < `${b.address} ${b.deposed ?? ""}`
      ? -1
      : 1,
  );
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify(
        sorted({ changes, output_changes, variables, configuration }),
      ),
    )
    .digest("hex");
}

export function assertReviewed(plan, reviewed) {
  check(
    fingerprintPattern.test(reviewed ?? "") && fingerprint(plan) === reviewed,
    "plan is not the reviewed plan: review the new plan and start again",
  );
}

export function renderSummary(name, source, counts, planText) {
  const bytes = Buffer.from(planText);
  const shown =
    bytes.length > maxPlanText
      ? `${bytes.subarray(0, maxPlanText).toString("utf8")}\n(cut: the full plan is in the job log)`
      : planText.trimEnd();
  // A fence longer than any run of backticks in the plan cannot be closed by it.
  const longest = Math.max(
    2,
    ...[...shown.matchAll(/`+/g)].map(([run]) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  const from = source.head
    ? `\`${source.commit}\`, the merge of pull request head \`${source.head}\` into its base branch`
    : `\`${source.commit}\``;
  return [
    `### Terraform plan: ${name}`,
    "",
    `${counts.import} to import, ${counts.add} to add, ${counts.change} to change, ${counts.destroy} to destroy or replace. Planned from ${from}.`,
    "",
    `Plan fingerprint: \`${source.fingerprint}\``,
    "",
    fence,
    shown,
    fence,
    "",
  ].join("\n");
}
