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

const commitPattern = /^[0-9a-f]{40}$/;
const roleArn = /^arn:aws:iam::[0-9]{12}:role\/[A-Za-z0-9+=,.@_/-]+$/;
const fingerprintPattern = /^[0-9a-f]{64}$/;
// An App login ends in [bot], which this pattern refuses.
const loginPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
// A Terraform resource address. No character here can end a code span.
const addressPattern = /^[A-Za-z0-9_.[\]"/-]{1,256}$/;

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

function validateApprovers(approvers, label) {
  check(
    Array.isArray(approvers) && approvers.length > 0,
    `${label} approvers must name at least one GitHub login`,
  );
  for (const login of approvers) text(login, loginPattern, `${label} approver`);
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
  validateApprovers(apply.approvers, label);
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
        "resources",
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
    check(
      Array.isArray(stack.resources) && stack.resources.length > 0,
      `stack ${name} resources must list at least one address`,
    );
    for (const address of stack.resources)
      text(address, addressPattern, `stack ${name} resource address`);
    validateApply(stack.apply, stack.awsPlanRoleArn, `stack ${name} apply`);
  }
  return policy;
}

function parsePolicy(source) {
  const errors = [];
  const tree = parseTree(source, errors, { allowTrailingComma: true });
  check(tree && errors.length === 0, "policy is not valid JSONC");
  return getNodeValue(tree);
}

export function loadTerraformPolicy(root, policyPath = defaultPolicyPath) {
  relative(policyPath, "policy path");
  return validateTerraformPolicy(
    parsePolicy(fs.readFileSync(path.join(root, policyPath), "utf8")),
  );
}

// Reads only the approvers, so a pull request can change the rest of the policy
// and still be judged by the people the default branch names.
export function approversOf(source, name) {
  const stacks = parsePolicy(source)?.stacks;
  check(
    stacks && typeof name === "string" && Object.hasOwn(stacks, name),
    "stack is not in the default branch's policy",
  );
  const approvers = stacks[name]?.apply?.approvers;
  validateApprovers(approvers, `stack ${name}`);
  return approvers;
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
  approvers,
  { event, ref, defaultBranch, actors, reviewed },
) {
  check(event === "workflow_dispatch", "apply runs only on workflow_dispatch");
  check(
    defaultBranch && ref === `refs/heads/${defaultBranch}`,
    "apply runs only from the default branch",
  );
  for (const actor of actors)
    check(
      approvers.includes(actor),
      `apply was started by ${actor || "nobody"}, who is not an approver`,
    );
  check(
    fingerprintPattern.test(reviewed ?? ""),
    "apply needs the fingerprint of the reviewed plan",
  );
}

// Passes only if an approver's latest review approves exactly this commit. A
// later push, a dismissal or a request for changes takes the approval away.
export function assertApproved(reviews, { approvers, author, head }) {
  const latest = new Map();
  // GitHub lists reviews oldest first. A comment does not change a verdict.
  for (const { user, state, commit_id: commit } of reviews)
    if (
      user?.type === "User" &&
      user.login !== author &&
      approvers.includes(user.login) &&
      state !== "COMMENTED" &&
      state !== "PENDING"
    )
      latest.set(user.login, { state, commit });
  const verdicts = [...latest.values()];
  check(
    verdicts.every(({ state }) => state !== "CHANGES_REQUESTED"),
    "review: an approver requested changes",
  );
  check(
    verdicts.some(
      ({ state, commit }) => state === "APPROVED" && commit === head,
    ),
    `review: waiting for ${approvers.join(" or ")} to approve commit ${head}. After the approval, re-run this job`,
  );
}

// Runs before any code of the revision and before AWS credentials, in every job
// and on every attempt. It asks GitHub for the current state each time: the event
// payload of a re-run is as old as its first attempt.
export async function assertHumanReview(context, get) {
  const { operation, stack, policyPath, repository, defaultBranch, commit } =
    context;
  check(repository && defaultBranch, "review needs the repository");
  check(commitPattern.test(commit ?? ""), "review needs a full commit SHA");
  relative(policyPath, "policy path");
  const approvers = approversOf(
    await get(
      `contents/${policyPath}?ref=${encodeURIComponent(defaultBranch)}`,
      "raw",
    ),
    stack,
  );

  let pull;
  if (operation === "plan") {
    assertPlanContext(context);
    check(/^[1-9][0-9]*$/.test(context.number ?? ""), "plan has no number");
    pull = await get(`pulls/${context.number}`);
    check(pull.state === "open", "review: the pull request is not open");
    check(
      pull.head?.repo?.full_name === repository,
      "plan runs only for branches of the same repository",
    );
    check(
      pull.head.sha === commit,
      "review: the pull request has a newer commit than this run",
    );
  } else {
    assertApplyContext(approvers, context);
    const tip = await get(`git/ref/heads/${encodeURIComponent(defaultBranch)}`);
    check(
      tip.object?.sha === commit,
      "review: the default branch has moved since this run started",
    );
    const merged = (await get(`commits/${commit}/pulls`)).filter(
      (item) => item.merged_at && item.merge_commit_sha === commit,
    );
    check(
      merged.length === 1,
      "review: the newest commit is not the merge of one pull request",
    );
    pull = merged[0];
    // The approval covers the pull request's files. If the merge added anything
    // from the default branch, nobody approved the result.
    const [result, approved] = await Promise.all(
      [commit, pull.head.sha].map((sha) => get(`git/commits/${sha}`)),
    );
    check(
      result.tree?.sha && result.tree.sha === approved.tree?.sha,
      "review: the merged files differ from the approved revision. Update the pull request before it merges",
    );
  }
  check(
    pull.base?.ref === defaultBranch,
    "review: the pull request does not target the default branch",
  );

  const reviews = [];
  for (let page = 1; ; page += 1) {
    const batch = await get(
      `pulls/${pull.number}/reviews?per_page=100&page=${page}`,
    );
    reviews.push(...batch);
    if (batch.length < 100) break;
  }
  assertApproved(reviews, {
    approvers,
    author: pull.user?.login,
    head: pull.head.sha,
  });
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

// Everything in the plan must be a resource the stack declares. The message
// names none of the others: their addresses come from the plan.
export function assertDeclared(plan, resources) {
  const other = (plan.resource_changes ?? []).filter(
    ({ address, deposed }) => deposed || !resources.includes(address),
  );
  check(
    other.length === 0,
    `plan covers ${other.length} resource(s) that the policy does not list`,
  );
}

const actionNames = {
  "no-op": "no change",
  create: "create",
  update: "change",
  read: "read",
  forget: "remove from state",
};
const plain = (value) =>
  value === null || ["boolean", "number"].includes(typeof value);

const hasUnknown = (value) =>
  value === true ||
  (value !== null &&
    typeof value === "object" &&
    Object.values(value).some(hasUnknown));

// Attribute names come from the provider's schema. A value is shown only if it
// is a boolean, a number or null, and Terraform does not call it sensitive.
function changedAttributes(change) {
  const { before, after, after_unknown: unknown } = change;
  const keys = new Set(
    [before, after, unknown].flatMap((value) => Object.keys(value ?? {})),
  );
  return [...keys].sort().flatMap((key) => {
    const was = before?.[key] ?? null;
    const will = after?.[key] ?? null;
    const pending = hasUnknown(unknown?.[key]);
    if (
      !pending &&
      JSON.stringify(sorted(was)) === JSON.stringify(sorted(will))
    )
      return [];
    const known = /^[a-z][a-z0-9_]{0,63}$/.test(key);
    const name = known ? key : "other";
    const hidden =
      !known ||
      pending ||
      change.before_sensitive === true ||
      change.after_sensitive === true ||
      change.before_sensitive?.[key] ||
      change.after_sensitive?.[key] ||
      !plain(was) ||
      !plain(will);
    return [hidden ? `\`${name}\`` : `\`${name}\` (${was} to ${will})`];
  });
}

// Built from the policy's own addresses and fixed words. No text of the plan
// gets in, because the pull request controls that text.
export function renderSummary(name, source, plan, resources) {
  const counts = countChanges(plan);
  const outputs = Object.values(plan.output_changes ?? {}).filter(
    ({ actions }) => actions?.join() !== "no-op",
  ).length;
  const lines = resources.map((address) => {
    const found = (plan.resource_changes ?? []).find(
      (item) => item.address === address,
    );
    if (!found) return `| \`${address}\` | not in the plan | |`;
    const actions = found.change.actions.join("/");
    const action = Object.hasOwn(actionNames, actions)
      ? actionNames[actions]
      : "destroy or replace";
    return `| \`${address}\` | ${action} | ${changedAttributes(found.change).join(", ")} |`;
  });
  return [
    `### Terraform plan: ${name}`,
    "",
    `${counts.import} to import, ${counts.add} to add, ${counts.change} to change, ${counts.destroy} to destroy or replace, ${outputs} output(s) to change. Planned from \`${source.commit}\`.`,
    "",
    `Plan fingerprint: \`${source.fingerprint}\``,
    "",
    "| Resource | Action | Changed attributes |",
    "| --- | --- | --- |",
    ...lines,
    "",
    "Only booleans, numbers and nulls are shown. Read the other values in the approved commit.",
    "",
  ].join("\n");
}

// Terraform's output is not printed: it quotes the plan. A failed step shows the
// headings of its errors, in printable ASCII and cut short.
export function errorHeadings(log) {
  const headings = log
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split("\n")
    .flatMap((line) => line.match(/\bError: .*/)?.[0] ?? [])
    .map((line) => line.replace(/[^ -~]/g, "").slice(0, 300));
  // Terragrunt repeats Terraform's errors.
  return [...new Set(headings)].slice(0, 10);
}
