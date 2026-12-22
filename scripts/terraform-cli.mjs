import fs from "node:fs";
import process from "node:process";
import {
  assertPlanContext,
  countChanges,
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
  if (process.argv.length !== 3 || !["policy", "summary"].includes(command))
    throw new Error("Terraform command must be policy or summary");
  const stack = required("TERRAFORM_STACK");
  if (command === "policy") {
    assertPlanContext({
      event: process.env.SOURCE_EVENT,
      repository: process.env.SOURCE_REPOSITORY,
      headRepository: process.env.SOURCE_HEAD_REPOSITORY,
    });
    const root = process.cwd();
    const policy = loadTerraformPolicy(
      root,
      process.env.TERRAFORM_POLICY_PATH || undefined,
    );
    fs.appendFileSync(
      required("GITHUB_OUTPUT"),
      Object.entries(planFor(root, policy, stack))
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  } else {
    const counts = countChanges(
      JSON.parse(fs.readFileSync(required("PLAN_JSON"), "utf8")),
    );
    fs.appendFileSync(
      required("GITHUB_STEP_SUMMARY"),
      renderSummary(
        stack,
        { commit: required("SOURCE_SHA"), head: required("SOURCE_HEAD_SHA") },
        counts,
        fs.readFileSync(required("PLAN_TEXT"), "utf8"),
      ),
    );
    if (counts.destroy > 0)
      throw new Error(
        `Terraform plan destroys or replaces ${counts.destroy} resource(s)`,
      );
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
