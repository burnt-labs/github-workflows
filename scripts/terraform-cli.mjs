import fs from "node:fs";
import process from "node:process";
import {
  assertDeclared,
  assertHumanReview,
  assertReviewed,
  countChanges,
  errorHeadings,
  fingerprint,
  loadTerraformPolicy,
  planFor,
  renderSummary,
} from "./terraform.mjs";

const required = (name) => {
  if (!process.env[name]) throw new Error(`Terraform ${name} is required`);
  return process.env[name];
};

async function github(resource, format) {
  const response = await fetch(
    `${required("GITHUB_API_URL")}/repos/${required("SOURCE_REPOSITORY")}/${resource}`,
    {
      headers: {
        accept: `application/vnd.github${format ? `.${format}` : ""}+json`,
        authorization: `Bearer ${required("GITHUB_TOKEN")}`,
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok)
    throw new Error(
      `Terraform review: GitHub answered ${response.status} for ${resource}`,
    );
  return format ? response.text() : response.json();
}

try {
  const command = process.argv[2];
  if (
    process.argv.length !== 3 ||
    !["approval", "policy", "review", "failure"].includes(command)
  )
    throw new Error(
      "Terraform command must be approval, policy, review or failure",
    );
  const stack = required("TERRAFORM_STACK");
  const operation = required("TERRAFORM_OPERATION");
  if (!["plan", "apply"].includes(operation))
    throw new Error("Terraform operation must be plan or apply");
  const root = process.cwd();
  const policyPath = process.env.TERRAFORM_POLICY_PATH || undefined;
  if (command === "approval") {
    await assertHumanReview(
      {
        operation,
        stack,
        policyPath: required("TERRAFORM_POLICY_PATH"),
        event: process.env.SOURCE_EVENT,
        ref: process.env.SOURCE_REF,
        repository: process.env.SOURCE_REPOSITORY,
        headRepository: process.env.SOURCE_HEAD_REPOSITORY,
        defaultBranch: process.env.DEFAULT_BRANCH,
        number: process.env.SOURCE_PULL_REQUEST,
        commit: process.env.SOURCE_COMMIT,
        actors: [process.env.SOURCE_ACTOR, process.env.SOURCE_TRIGGERING_ACTOR],
        reviewed: process.env.REVIEWED_PLAN,
      },
      github,
    );
  } else if (command === "policy") {
    const policy = loadTerraformPolicy(root, policyPath);
    fs.appendFileSync(
      required("GITHUB_OUTPUT"),
      Object.entries(planFor(root, policy, stack, operation))
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  } else if (command === "review") {
    const plan = JSON.parse(fs.readFileSync(required("PLAN_JSON"), "utf8"));
    const policy = loadTerraformPolicy(root, policyPath);
    planFor(root, policy, stack, operation);
    const { resources } = policy.stacks[stack];
    assertDeclared(plan, resources);
    const { destroy } = countChanges(plan);
    fs.appendFileSync(
      required("GITHUB_STEP_SUMMARY"),
      renderSummary(
        stack,
        {
          commit: required("SOURCE_COMMIT"),
          fingerprint: fingerprint(plan),
        },
        plan,
        resources,
      ),
    );
    if (destroy > 0)
      throw new Error(
        `Terraform plan destroys or replaces ${destroy} resource(s)`,
      );
    if (operation === "apply") assertReviewed(plan, process.env.REVIEWED_PLAN);
  } else {
    const log = fs.readFileSync(required("TERRAFORM_LOG"), "utf8");
    throw new Error(["Terraform failed", ...errorHeadings(log)].join("\n  "));
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
