import fs from "node:fs";
import process from "node:process";
import {
  assertApplyContext,
  assertPlanContext,
  assertReviewed,
  countChanges,
  fingerprint,
  loadTerraformPolicy,
  planFor,
  renderSummary,
} from "./terraform.mjs";

const required = (name) => {
  if (!process.env[name]) throw new Error(`Terraform ${name} is required`);
  return process.env[name];
};

try {
  const command = process.argv[2];
  if (process.argv.length !== 3 || !["policy", "review"].includes(command))
    throw new Error("Terraform command must be policy or review");
  const stack = required("TERRAFORM_STACK");
  const operation = required("TERRAFORM_OPERATION");
  if (!["plan", "apply"].includes(operation))
    throw new Error("Terraform operation must be plan or apply");
  if (command === "policy") {
    const root = process.cwd();
    const policy = loadTerraformPolicy(
      root,
      process.env.TERRAFORM_POLICY_PATH || undefined,
    );
    if (operation === "plan")
      assertPlanContext({
        event: process.env.SOURCE_EVENT,
        repository: process.env.SOURCE_REPOSITORY,
        headRepository: process.env.SOURCE_HEAD_REPOSITORY,
      });
    else
      assertApplyContext(policy, stack, {
        event: process.env.SOURCE_EVENT,
        ref: process.env.SOURCE_REF,
        defaultBranch: process.env.DEFAULT_BRANCH,
        actors: [process.env.SOURCE_ACTOR, process.env.SOURCE_TRIGGERING_ACTOR],
        reviewed: process.env.REVIEWED_PLAN,
      });
    fs.appendFileSync(
      required("GITHUB_OUTPUT"),
      Object.entries(planFor(root, policy, stack, operation))
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  } else {
    const plan = JSON.parse(fs.readFileSync(required("PLAN_JSON"), "utf8"));
    const counts = countChanges(plan);
    fs.appendFileSync(
      required("GITHUB_STEP_SUMMARY"),
      renderSummary(
        stack,
        {
          commit: required("SOURCE_SHA"),
          head: process.env.SOURCE_HEAD_SHA,
          fingerprint: fingerprint(plan),
        },
        counts,
        fs.readFileSync(required("PLAN_TEXT"), "utf8"),
      ),
    );
    if (counts.destroy > 0)
      throw new Error(
        `Terraform plan destroys or replaces ${counts.destroy} resource(s)`,
      );
    if (operation === "apply") assertReviewed(plan, process.env.REVIEWED_PLAN);
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
