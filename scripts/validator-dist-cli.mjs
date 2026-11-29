import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import {
  assertPublishContext,
  loadDistPolicy,
  planFor,
  publish,
  stage,
} from "./validator-dist.mjs";

try {
  const command = process.argv[2];
  if (process.argv.length !== 3 || !["plan", "publish"].includes(command))
    throw new Error("Distribution command must be plan or publish");
  const policy = loadDistPolicy(
    process.cwd(),
    process.env.DIST_POLICY_PATH || undefined,
  );
  assertPublishContext(policy, {
    repository: process.env.SOURCE_REPOSITORY,
    refType: process.env.SOURCE_REF_TYPE,
    refName: process.env.SOURCE_REF_NAME,
  });
  if (command === "plan") {
    if (!process.env.GITHUB_OUTPUT)
      throw new Error("Distribution GITHUB_OUTPUT is required");
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `plan=${JSON.stringify(planFor(policy))}\n`,
    );
  } else {
    const tag = process.env.SOURCE_REF_NAME;
    const artifactDir = process.env.ARTIFACT_DIR;
    if (!artifactDir) throw new Error("Distribution ARTIFACT_DIR is required");
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "validator-dist-"));
    const files = stage(policy, { tag, artifactDir, outDir });
    const { results, checksumsSha256 } = await publish(policy, tag, files, {
      token: process.env.DIST_ADMIN_TOKEN,
    });
    const lines = [
      `### Published ${tag} to ${policy.baseUrl}`,
      "",
      ...files.map(
        (f) =>
          `- \`${f.name}\` ${f.size} bytes sha256 \`${f.sha256}\` (${results.find((r) => r.name === f.name).status})`,
      ),
      "",
      `Announce this SHA-256 of \`SHA256SUMS\` out of band: \`${checksumsSha256}\``,
    ];
    process.stdout.write(lines.join("\n") + "\n");
    if (process.env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        lines.join("\n") + "\n",
      );
  }
} catch (error) {
  // Messages never include policy contents or the credential.
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
