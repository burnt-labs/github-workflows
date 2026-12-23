import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";

const directory = ".github/workflows";

test("workflows parse and never create commits", () => {
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(".yml")) continue;
    const source = fs.readFileSync(`${directory}/${name}`, "utf8");
    const workflow = parse(source);
    assert.ok(workflow.on, name);
    assert.ok(workflow.jobs, name);
    assert.doesNotMatch(source, /\bgit (commit|push)\b/, name);
    assert.doesNotMatch(source, /burnt-labs\/github-workflows\/.+@main/, name);
    assert.doesNotMatch(source, /ref: main/, name);
  }
});

test("every action reference is pinned to a full commit SHA", () => {
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(".yml")) continue;
    const source = fs.readFileSync(`${directory}/${name}`, "utf8");
    for (const [, reference] of source.matchAll(/^\s*(?:- )?uses: (\S+)/gm)) {
      assert.match(reference, /@[0-9a-f]{40}$/, `${name}: ${reference}`);
    }
  }
});

test("every direct job runs on an approved Ubicloud runner", () => {
  const approvedRunners = new Set([
    "ubicloud-standard-2",
    "ubicloud-standard-4",
    "ubicloud-standard-8",
  ]);

  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(".yml")) continue;
    const workflow = parse(fs.readFileSync(`${directory}/${name}`, "utf8"));
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      if (job.uses) continue;
      assert.ok(
        approvedRunners.has(job["runs-on"]) ||
          (name === "cloudflare-version.yml" &&
            jobName === "version" &&
            job["runs-on"] ===
              "${{ fromJSON(inputs.deployment-policy).containers && 'ubicloud-standard-8' || 'ubicloud-standard-4' }}"),
        `${name}:${jobName} must use an approved Ubicloud runner`,
      );
    }
  }
});

test("every internal workflow pin carries explicit release status", () => {
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(".yml")) continue;
    const source = fs.readFileSync(`${directory}/${name}`, "utf8");
    for (const [line] of source.matchAll(
      /^\s*(?:- )?uses: burnt-labs\/github-workflows\/.*$/gm,
    )) {
      assert.match(
        line,
        /@[0-9a-f]{40} # (?:v\d+\.\d+\.\d+|unreleased)$/,
        `${name}: ${line}`,
      );
    }
  }
});

test("release metadata consumers use the same pinned script revision", () => {
  const refs = ["cloudflare-main.yml", "npm-main.yml"].map((name) => {
    const workflow = parse(fs.readFileSync(`${directory}/${name}`, "utf8"));
    const checkout = workflow.jobs.metadata.steps.find(
      (step) =>
        step.with?.repository === "burnt-labs/github-workflows" &&
        step.with?.path === ".burnt-workflows",
    );
    assert.ok(checkout, `${name} must check out release metadata scripts`);
    assert.match(checkout.with.ref, /^[0-9a-f]{40}$/, name);
    return checkout.with.ref;
  });
  assert.equal(
    new Set(refs).size,
    1,
    `release metadata workflows disagree on the script revision: ${refs.join(", ")}`,
  );
});

test("required quality supports ruleset events without filters", () => {
  const source = fs.readFileSync(`${directory}/required-quality.yml`, "utf8");
  const workflow = parse(source);
  assert.deepEqual(workflow.on.pull_request, null);
  assert.deepEqual(workflow.on.merge_group, null);
  for (const gate of [
    "commands.lint",
    "commands.prettier",
    "commands.test",
    "commands.coverage",
    "commands.build",
  ]) {
    assert.match(source, new RegExp(gate.replace(".", "\\.")));
  }
});

test("quality prepares exactly one toolchain", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/required-quality.yml`, "utf8"),
  );
  const steps = workflow.jobs.quality.steps;
  const guard = (toolchain) =>
    `fromJSON(needs.policy.outputs.quality).toolchain == '${toolchain}'`;

  const byToolchain = { node: [], rust: [] };
  for (const step of steps) {
    for (const toolchain of Object.keys(byToolchain)) {
      if (step.if === guard(toolchain)) byToolchain[toolchain].push(step.name);
    }
  }

  // The npm CLI pin is the one that matters most: a Rust consumer has no
  // package.json for it to act on, and the assertion inside it would fail the
  // job on a runner where npm is absent entirely.
  assert.deepEqual(byToolchain.node, [
    "Setup Node",
    "Enable Corepack",
    "Pin the npm CLI",
  ]);
  assert.deepEqual(byToolchain.rust, [
    "Setup Rust",
    "Report the Rust toolchain",
  ]);

  // Setup has to precede the commands, and the commands themselves stay
  // unconditional — a gate that quietly skips is worse than one that fails.
  const names = steps.map((step) => step.name);
  const commandSteps = steps.filter((step) =>
    /fromJSON\(needs\.policy\.outputs\.quality\)\.commands\./.test(
      step.run ?? "",
    ),
  );
  assert.equal(commandSteps.length, 8);
  for (const step of commandSteps) {
    if (step.name === "Validate") continue;
    assert.equal(step.if, undefined, `${step.name} must not be conditional`);
  }
  assert.ok(
    names.indexOf("Setup Rust") < names.indexOf("Install"),
    "the toolchain must be on PATH before the install command runs",
  );

  const setupRust = steps.find((step) => step.name === "Setup Rust");
  assert.equal(setupRust.with.toolchain, undefined);
  assert.equal(setupRust.with["build-warnings"], "");
  assert.match(
    setupRust.with["rust-src-dir"],
    /needs\.policy\.outputs\.quality\)\.workingDirectory/,
  );
});

test("required quality accepts app-scoped policy paths", () => {
  const source = fs.readFileSync(`${directory}/required-quality.yml`, "utf8");
  const workflow = parse(source);
  const inputs = workflow.on.workflow_call.inputs;
  assert.equal(
    inputs["quality-policy-path"].default,
    ".github/quality-policy.jsonc",
  );
  assert.equal(
    inputs["deployment-policy-path"].default,
    ".github/deployment-policy.jsonc",
  );
  assert.equal(inputs["deployment-required"].default, false);

  const policyStep = workflow.jobs.policy.steps.find(
    (step) => step.id === "policy",
  );
  assert.match(policyStep.env.QUALITY_POLICY_PATH, /quality-policy-path/);
  assert.match(policyStep.env.DEPLOYMENT_POLICY_PATH, /deployment-policy-path/);
  assert.match(policyStep.run, /--deployment/);
});

test("Cloudflare uses the caller target environment", () => {
  const source = fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8");
  assert.match(source, /targets\[inputs\.target\]\.githubEnvironment/);
  assert.doesNotMatch(source, /environment:\s*(preview|preview-)/);
});

test("Cloudflare PRs allow same-repository branches when the repository is a fork", () => {
  const source = fs.readFileSync(`${directory}/cloudflare-pr.yml`, "utf8");
  const workflow = parse(source);
  assert.match(
    workflow.jobs.quality.if,
    /head\.repo\.full_name == github\.repository/,
  );
  assert.doesNotMatch(workflow.jobs.quality.if, /head\.repo\.fork/);
});

test("Cloudflare PRs run only quality and do not forward deployment secrets", () => {
  const source = fs.readFileSync(`${directory}/cloudflare-pr.yml`, "utf8");
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.jobs), ["quality"]);
  assert.match(workflow.jobs.quality.uses, /\/required-quality\.yml@/);
  assert.equal(workflow.on.workflow_call.secrets, undefined);
  assert.doesNotMatch(JSON.stringify(workflow), /\bsecrets\b/);
  assert.doesNotMatch(workflow.jobs.quality.if, /dependabot/);
});

test("Cloudflare rejects every operation on PR events before reading credentials", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const [validate] = workflow.jobs.version.steps;
  assert.equal(validate.name, "Validate invocation");
  // The PR event check must be its own disjunct, not gated on deploy.
  assert.ok(
    validate.if
      .split(" || ")
      .includes(
        `contains(fromJSON('["pull_request","pull_request_target"]'), github.event_name)`,
      ),
  );
  for (const event of ["pull_request", "pull_request_target"]) {
    const result = spawnSync("bash", ["-e", "-c", validate.run], {
      env: { ...process.env, GITHUB_EVENT_NAME: event },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, event);
    assert.match(result.stdout, /::error::.*DO-535/, event);
  }
});

test("Cloudflare entrypoints forward app-scoped policy paths", () => {
  for (const name of [
    "cloudflare-pr.yml",
    "cloudflare-main.yml",
    "cloudflare-release.yml",
  ]) {
    const workflow = parse(fs.readFileSync(`${directory}/${name}`, "utf8"));
    assert.equal(
      workflow.on.workflow_call.inputs["quality-policy-path"].default,
      ".github/quality-policy.jsonc",
      name,
    );
    assert.equal(
      workflow.on.workflow_call.inputs["deployment-policy-path"].default,
      ".github/deployment-policy.jsonc",
      name,
    );
    assert.match(
      workflow.jobs.quality.with["quality-policy-path"],
      /inputs\.quality-policy-path/,
      name,
    );
    assert.match(
      workflow.jobs.quality.with["deployment-policy-path"],
      /inputs\.deployment-policy-path/,
      name,
    );
    assert.equal(workflow.jobs.quality.with["deployment-required"], true, name);
  }
});

test("Cloudflare main release metadata is app-scoped", () => {
  const main = fs.readFileSync(`${directory}/cloudflare-main.yml`, "utf8");
  assert.match(main, /RELEASE_PREFIX:.*releasePrefix/);
});

test("Phala deploys to the caller's selected real environment", () => {
  const source = fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8");
  assert.match(source, /targets\[inputs\.target\]\.githubEnvironment/);
  assert.doesNotMatch(source, /environment:\s*(preview|preview-)/);
  assert.match(source, /target must be candidate or release/);
});

test("Phala requires policy before running consumer quality", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  assert.match(workflow.jobs.policy.steps.at(-1).run, /--phala/);
  assert.equal(workflow.jobs.quality.needs, "policy");
  assert.deepEqual(workflow.jobs.deploy.needs, ["policy", "quality"]);
});

test("Phala uses pinned build actions and a pinned CLI", () => {
  const source = fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8");
  assert.match(source, /docker\/build-push-action@[0-9a-f]{40}/);
  assert.match(source, /npx --yes phala@1\.1\.20 deploy/);
  assert.match(source, /v1\.1\.20 \| v1\.1\.20\+\*/);
  assert.doesNotMatch(source, /npx (?!--yes phala@1\.1\.20)/);
});

test("Phala seals only policy-allowlisted runtime configuration", () => {
  const source = fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8");
  assert.match(source, /runtimeSecrets/);
  assert.match(source, /runtimeVariables/);
  assert.match(source, /Declared Phala configuration not set/);
  assert.match(source, /toJSON\(secrets\)/);
  assert.doesNotMatch(source, /environment-json|CUE_|TEE_SERVICE_URL/);
});

test("Phala deploys a compose file that names the image by digest", () => {
  // The compose text is what dstack hashes, and that hash is the only link
  // between a relying party's allowlist and the application. Delivering the
  // image as a CVM environment variable instead leaves the attested identity
  // covering the topology and nothing about which build is running.
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const steps = workflow.jobs.deploy.steps;
  const render = steps.find((step) => step.name === "Render the compose file");
  const deploy = steps.find((step) => step.name === "Deploy CVM");
  const collect = steps.find(
    (step) =>
      step.name === "Collect deployment credentials and runtime configuration",
  );

  assert.ok(render, "the compose file must be rendered before the deploy");
  assert.match(render.env.IMAGE_DIGEST, /steps\.build\.outputs\.digest/);
  assert.match(render.env.IMAGE_VARIABLE, /composeVariable/);
  // By digest, never by the commit tag: a tag can be repointed after deploy,
  // which is the whole failure this closes.
  assert.match(render.run, /sha256:\[0-9a-f\]\{64\}/);
  assert.match(render.run, /IMAGE_REPOSITORY\}@\$\{digest\}/);

  // Silence is the danger: a placeholder that does not match must fail rather
  // than deploy a compose file with an unexpanded variable in it.
  assert.match(render.run, /does not reference/);
  assert.match(render.run, /still appears in the rendered compose file/);
  // ${VAR:-fallback} must not be substituted. A default image reference is one
  // a deploy could silently fall back to, which defeats the point of measuring
  // the compose file at all; it has to fail the placeholder check instead.
  assert.doesNotMatch(render.run, /\[-\?\]/);

  assert.match(deploy.env.COMPOSE_FILE, /steps\.compose\.outputs\.file/);
  assert.doesNotMatch(deploy.env.COMPOSE_FILE, /policy\.outputs/);

  // The image must not also travel as an environment variable; two sources for
  // one fact is how they drift apart.
  assert.doesNotMatch(collect.run, /IMAGE_VARIABLE/);
  assert.equal(collect.env.IMAGE, undefined);

  const build = steps.find((step) => step.name === "Build and push image");
  assert.ok(build, "the deploy must build and push the image it deploys");
  assert.equal(
    build.id,
    "build",
    "the digest is only available from an id'd step",
  );
  assert.ok(
    steps.indexOf(build) < steps.indexOf(render),
    "the image must be pushed before its digest is substituted",
  );
});

test("Phala private-image credentials are durable and separate from the push token", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const login = workflow.jobs.deploy.steps.find(
    (step) => step.name === "Login to GHCR for push",
  );
  assert.match(login.with.password, /github\.token/);
  const collect = workflow.jobs.deploy.steps.find(
    (step) =>
      step.name === "Collect deployment credentials and runtime configuration",
  );
  assert.match(collect.env.REGISTRY_PASSWORD_NAME, /registryPasswordSecret/);
  assert.match(collect.run, /DSTACK_DOCKER_PASSWORD/);
  assert.doesNotMatch(collect.run, /github\.token/);
});

test("Phala deployment is serialized and updates CVMs by id", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const source = fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8");
  assert.match(workflow.jobs.deploy.concurrency.group, /cvmName/);
  assert.equal(workflow.on.workflow_call.inputs.operation.default, "deploy");
  assert.equal(
    workflow.jobs.deploy.concurrency["cancel-in-progress"],
    "${{ inputs.operation == 'deploy' }}",
  );
  assert.match(source, /existing_id=/);
  assert.match(source, /target=\(--cvm-id "\$existing_id"\)/);
  assert.match(source, /has no valid app id/);
});

test("Phala never creates the release CVM", (t) => {
  // A release CVM's identity lives outside this flow: DNS names its app id and
  // relying-party allowlists name its measurements. If the named CVM is gone
  // by the time the deploy looks it up, creating a new one serves an instance
  // none of that points at, and the run still goes green. Only a candidate may
  // be created on a miss; a release is updated by id or the deploy fails.
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const deploy = workflow.jobs.deploy.steps.find(
    (step) => step.name === "Deploy CVM",
  );
  assert.equal(deploy.env.TARGET_ROLE, "${{ inputs.target }}");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "phala-deploy-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  // Stands in for `npx --yes phala@1.1.20 …`: answers `cvms list` from a
  // fixture and records every `deploy` argument vector, one per line.
  fs.writeFileSync(
    path.join(bin, "npx"),
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      "shift 2 # --yes phala@1.1.20",
      'case "$1" in',
      '  cvms) cat "$FIXTURE" ;;',
      '  deploy) shift; printf "%s\\n" "$*" >> "$DEPLOY_LOG" ;;',
      '  *) echo "unexpected phala command: $*" >&2; exit 2 ;;',
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(root, "phala-api-key"), "test-key");

  // phala@1.1.20 normalizes list output; it is not the raw CVM API shape.
  const cvm = (cvmName, appId) => ({ cvmName, appId: appId.repeat(40) });
  const cases = [
    { role: "release", items: [], status: 1 },
    // A near-miss name is not the CVM; the search is a substring match.
    { role: "release", items: [cvm("service-production-old", "a")], status: 1 },
    { role: "release", items: [cvm("service-production", "b")], status: 0 },
    { role: "candidate", items: [], status: 0 },
    { role: "candidate", operation: "update", items: [], status: 1 },
    {
      role: "candidate",
      operation: "update",
      items: [cvm("service-production", "b")],
      status: 0,
    },
    { role: "release", operation: "update", items: [], status: 1 },
    { role: "candidate", items: [cvm("service-production", "c")], status: 0 },
    {
      role: "release",
      items: [cvm("service-production", "b"), cvm("service-production", "c")],
      status: 1,
    },
    { role: "release", items: [{ cvmName: "service-production" }], status: 1 },
    {
      role: "release",
      items: [{ cvmName: "service-production", appId: "not-an-id" }],
      status: 1,
    },
    {
      role: "release",
      items: [{ name: "service-production", id: "raw-api-id" }],
      status: 1,
    },
    {
      role: "release",
      items: [
        { cvmName: "service-production", appId: `${"a".repeat(40)}\ninvalid` },
      ],
      status: 1,
    },
    // Anything that is not the candidate role is refused creation too.
    { role: "", items: [], status: 1 },
  ];
  for (const [
    index,
    { role, operation = "deploy", items, status },
  ] of cases.entries()) {
    const label = `${role || "(empty)"} with ${JSON.stringify(items)}`;
    const fixture = path.join(root, `cvms-${index}.json`);
    const deployLog = path.join(root, `deploy-${index}.log`);
    fs.writeFileSync(fixture, JSON.stringify({ items }));
    fs.writeFileSync(deployLog, "");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", deploy.run], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        RUNNER_TEMP: root,
        WORKING_DIRECTORY: root,
        TARGET_ROLE: role,
        PHALA_OPERATION: operation,
        CVM_NAME: "service-production",
        COMPOSE_FILE: path.join(root, "compose.yaml"),
        FIXTURE: fixture,
        DEPLOY_LOG: deployLog,
      },
    });
    assert.equal(result.status, status, `${label}: ${result.stderr}`);
    const deploys = fs.readFileSync(deployLog, "utf8");
    const existing = items.find(
      (item) => item.cvmName === "service-production",
    );

    if (role !== "candidate") {
      // The release path never passes -n, whatever the lookup returned.
      assert.doesNotMatch(deploys, /(^| )-n( |$)/m, label);
    }
    if (status !== 0) {
      assert.equal(deploys, "", `${label}: nothing may be deployed`);
      assert.match(
        result.stdout,
        /::error::(?:No Phala CVM is named|More than one Phala CVM|Existing Phala CVM .* has no valid app id)/,
        label,
      );
    } else if (existing) {
      assert.match(
        deploys,
        new RegExp(`--cvm-id app_${existing.appId} `),
        label,
      );
      assert.doesNotMatch(deploys, /(^| )-n( |$)/m, label);
    } else {
      assert.match(deploys, /(^| )-n service-production /, label);
    }
  }
});

test("Phala health checks fail closed and URL propagation stays caller-owned", () => {
  const source = fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8");
  assert.match(source, /health check failed after 30 attempts/);
  assert.match(source, /targets\[inputs\.target\]\.publicUrl/);
  assert.doesNotMatch(source, /gh variable|gh workflow run|Synchronize/);
  assert.doesNotMatch(source, /::warning::/);
});

test("the single-topology --env fragment cannot fall through", () => {
  // GitHub's && / || return the last evaluated operand, and '' is falsy. So
  // `topology == 'single' && '' || …wranglerEnv` returns the environment
  // every time — including for single, where passing --env fails the deploy.
  // The condition must be written negated, with '' on the right.
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const resolver = workflow.jobs.version.steps.find(
    (step) => step.id === "wrangler-env",
  );
  const fragment = resolver?.env?.REQUESTED_ENV;
  assert.ok(fragment, "expected a conditional wranglerEnv fragment");
  assert.match(fragment, /topology != 'single' &&/);
  assert.match(fragment, /wranglerEnv \|\| '' \}\}$/);
  assert.doesNotMatch(fragment, /&& ''/);
});

test("every wrangler command takes --env from the resolver step", () => {
  // A literal --env anywhere else would bypass the resolved-config check and
  // reintroduce "<worker>-staging-staging". The only place the flag is built
  // is the resolver's script.
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const steps = workflow.jobs.version.steps;
  const resolver = steps.find((step) => step.id === "wrangler-env");
  for (const step of steps) {
    if (step === resolver) continue;
    assert.doesNotMatch(
      JSON.stringify(step),
      /--env|wranglerEnv/,
      `${step.name} must not build its own --env`,
    );
  }
  const plan = steps.find((step) => step.name === "Plan D1 migrations");
  assert.equal(plan.env.ENV_FLAG, "${{ steps.wrangler-env.outputs.env-flag }}");
  const deploy = steps.find((step) => step.id === "wrangler");
  assert.match(
    deploy.with.command,
    / \$\{\{ steps\.wrangler-env\.outputs\.env-flag \}\} /,
  );
  // Every wrangler-action step is preceded by the resolver, which itself
  // runs after Build, because Build is what emits a resolved config.
  const index = (step) => steps.indexOf(step);
  assert.ok(index(resolver) > steps.findIndex((step) => step.name === "Build"));
  assert.ok(index(resolver) < index(plan));
  for (const step of steps.filter((step) =>
    step.uses?.startsWith("cloudflare/wrangler-action@"),
  )) {
    assert.ok(index(resolver) < index(step), step.name);
  }
  assert.match(
    resolver["working-directory"],
    /deployment-policy\)\.workingDirectory/,
  );
  assert.match(resolver.env.WRANGLER_CONFIG, /wranglerConfig \|\| ''/);
  // No other workflow runs wrangler for a target on its own.
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(".yml") || name === "cloudflare-version.yml") continue;
    const source = fs.readFileSync(`${directory}/${name}`, "utf8");
    assert.doesNotMatch(source, /wrangler-action@|--env\b/, name);
  }
});

test("resolved Wrangler configs deploy without --env, and never as another environment", (t) => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const steps = workflow.jobs.version.steps;
  const resolver = steps.find((step) => step.id === "wrangler-env");
  const plan = steps.find((step) => step.name === "Plan D1 migrations");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wrangler-env-"));
  t.after(() => fs.rmSync(root, { recursive: true }));

  // What the Cloudflare Vite plugin emits for `CLOUDFLARE_ENV=staging`.
  const resolved = (environment) =>
    JSON.stringify({
      configPath: "../../wrangler.jsonc",
      topLevelName: "provider-registry-devtool",
      definedEnvironments: ["production", "staging"],
      targetEnvironment: environment,
      name: `provider-registry-devtool-${environment}`,
      main: "index.js",
    });
  const source = `{
    // the hand-written source config
    "name": "provider-registry-devtool",
    "env": { "staging": {}, "production": {} },
  }`;

  const run = (label, files, env, cwd = ".") => {
    const repository = path.join(root, label);
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repository, file)), {
        recursive: true,
      });
      fs.writeFileSync(path.join(repository, file), content);
    }
    const directory = path.join(repository, cwd);
    fs.mkdirSync(directory, { recursive: true });
    const outputFile = path.join(root, `${label}.output`);
    fs.writeFileSync(outputFile, "");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", resolver.run], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputFile,
        REQUESTED_ENV: "",
        WRANGLER_CONFIG: "",
        ...env,
      },
    });
    const flag = /^env-flag=(.*)$/m.exec(fs.readFileSync(outputFile, "utf8"));
    return { ...result, flag: flag?.[1] };
  };
  const renderD1 = (envFlag) => {
    const outputFile = path.join(root, `d1-${Math.random()}`);
    fs.writeFileSync(outputFile, "");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", plan.run], {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputFile,
        DATABASES: JSON.stringify(["DEVTOOL_DB"]),
        ENV_FLAG: envFlag,
        CONFIG_FLAG: "",
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return fs.readFileSync(outputFile, "utf8");
  };

  // The provider-devtool shape: workingDirectory is the build output, which
  // holds a resolved wrangler.json, under a repository-root wrangler.jsonc.
  const matching = run(
    "matching",
    {
      "wrangler.jsonc": source,
      "dist/worker/wrangler.json": resolved("staging"),
    },
    { REQUESTED_ENV: "staging" },
    "dist/worker",
  );
  assert.equal(matching.status, 0, matching.stdout + matching.stderr);
  assert.equal(matching.flag, "");
  assert.match(matching.stdout, /^Wrangler config: wrangler\.json$/m);
  assert.match(matching.stdout, /::notice::.*"staging"/);
  assert.doesNotMatch(renderD1(matching.flag), /--env/);

  // A staging build must never deploy as production.
  const mismatched = run(
    "mismatched",
    { "dist/worker/wrangler.json": resolved("staging") },
    { REQUESTED_ENV: "production" },
    "dist/worker",
  );
  assert.equal(mismatched.status, 1);
  assert.equal(mismatched.flag, undefined);
  assert.match(mismatched.stdout, /::error::.*"staging".*"production"/);

  // An unresolved source config keeps --env exactly as before, through D1 too.
  const unresolved = run(
    "unresolved",
    { "wrangler.jsonc": source },
    { REQUESTED_ENV: "testnet" },
  );
  assert.equal(unresolved.status, 0, unresolved.stderr);
  assert.equal(unresolved.flag, "--env testnet");
  assert.match(unresolved.stdout, /^Wrangler config: wrangler\.jsonc$/m);
  assert.match(renderD1(unresolved.flag), /--remote --env testnet\n/);
  const plainJson = run(
    "plain-json",
    { "wrangler.json": JSON.stringify({ name: "w", env: { live: {} } }) },
    { REQUESTED_ENV: "live" },
  );
  assert.equal(plainJson.flag, "--env live");
  const toml = run(
    "toml",
    { "wrangler.toml": 'name = "w"\n[env.staging]\n' },
    { REQUESTED_ENV: "staging" },
  );
  assert.equal(toml.flag, "--env staging");
  // The search walks upward to / as wrangler's does, so a stray wrangler
  // config above the temporary directory would change these results. The
  // logged path says which file was read if that ever happens.
  const missing = run("missing", {}, { REQUESTED_ENV: "staging" });
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /^Wrangler config: none found/m);
  assert.equal(missing.flag, "--env staging");

  // Single topology is untouched, even beside a resolved file.
  const single = run(
    "single",
    { "wrangler.json": resolved("production") },
    { REQUESTED_ENV: "" },
  );
  assert.equal(single.status, 0, single.stderr);
  assert.equal(single.flag, "");

  // A declared wranglerConfig is the file wrangler reads, so it decides.
  const declared = run(
    "declared",
    {
      "wrangler.json": resolved("staging"),
      ".wrangler.live-v2.generated.jsonc": source,
    },
    {
      REQUESTED_ENV: "live-v2",
      WRANGLER_CONFIG: ".wrangler.live-v2.generated.jsonc",
    },
  );
  assert.equal(declared.status, 0, declared.stderr);
  assert.equal(declared.flag, "--env live-v2");

  // A Vite redirect at the project root keeps --env. deploy and versions
  // upload follow it, and wrangler accepts a matching --env there without
  // appending a suffix. `d1 migrations apply` does not follow it: it reads the
  // source wrangler.jsonc, where only --env selects the target's database.
  const viteRoot = (environment) => ({
    "wrangler.jsonc": source,
    ".wrangler/deploy/config.json": JSON.stringify({
      configPath: "../../dist/worker/wrangler.json",
    }),
    "dist/worker/wrangler.json": resolved(environment),
  });
  const redirected = run("redirected", viteRoot("production"), {
    REQUESTED_ENV: "production",
  });
  assert.equal(redirected.status, 0, redirected.stderr);
  assert.equal(redirected.flag, "--env production");
  assert.match(
    redirected.stdout,
    /dist\/worker\/wrangler\.json, via \.wrangler\/deploy\/config\.json/,
  );
  assert.match(renderD1(redirected.flag), /--remote --env production\n/);

  // A redirected build for another environment fails here, before D1
  // migrations run, rather than at wrangler deploy afterwards.
  const redirectedMismatch = run("redirected-mismatch", viteRoot("staging"), {
    REQUESTED_ENV: "production",
  });
  assert.equal(redirectedMismatch.status, 1);
  assert.equal(redirectedMismatch.flag, undefined);
  assert.match(
    redirectedMismatch.stdout,
    /::error::dist\/worker\/wrangler\.json .*"staging".*"production"/,
  );

  // A declared wranglerConfig becomes --config, and wrangler ignores the
  // redirect then, so a mismatched redirect target does not matter.
  const declaredOverRedirect = run(
    "declared-over-redirect",
    { ...viteRoot("staging"), "wrangler.live.jsonc": source },
    { REQUESTED_ENV: "production", WRANGLER_CONFIG: "wrangler.live.jsonc" },
  );
  assert.equal(declaredOverRedirect.status, 0, declaredOverRedirect.stdout);
  assert.equal(declaredOverRedirect.flag, "--env production");

  // JSONC is parsed: comments and trailing commas do not hide the marker,
  // and a mention inside a comment or a string is not the marker.
  const jsoncResolved = run(
    "jsonc-resolved",
    {
      "wrangler.jsonc":
        '{\n  // built\n  "name": "w-staging", /* x */\n  "targetEnvironment": "staging",\n}',
    },
    { REQUESTED_ENV: "staging" },
  );
  assert.equal(jsoncResolved.status, 0, jsoncResolved.stdout);
  assert.equal(jsoncResolved.flag, "");
  const jsoncMismatch = run(
    "jsonc-mismatch",
    { "wrangler.jsonc": '{\n  "targetEnvironment": "staging", // built\n}' },
    { REQUESTED_ENV: "production" },
  );
  assert.equal(jsoncMismatch.status, 1);
  assert.match(jsoncMismatch.stdout, /::error::.*"staging".*"production"/);
  const jsoncMention = run(
    "jsonc-mention",
    {
      "wrangler.jsonc": `{
        // targetEnvironment is set by the Vite build, not here.
        "name": "w", "vars": { "URL": "https://x//targetEnvironment", },
        "env": { "staging": {}, },
      }`,
    },
    { REQUESTED_ENV: "staging" },
  );
  assert.equal(jsoncMention.status, 0, jsoncMention.stdout);
  assert.equal(jsoncMention.flag, "--env staging");

  // TOML: only a top-level key counts, never a comment or an env section.
  const tomlResolved = run(
    "toml-resolved",
    { "wrangler.toml": 'name = "w-live"\ntargetEnvironment = "live"\n' },
    { REQUESTED_ENV: "live" },
  );
  assert.equal(tomlResolved.flag, "");
  const tomlMention = run(
    "toml-mention",
    {
      "wrangler.toml":
        '# targetEnvironment = "live"\nname = "w"\n[env.live]\ntargetEnvironment = "other"\n',
    },
    { REQUESTED_ENV: "live" },
  );
  assert.equal(tomlMention.status, 0, tomlMention.stdout);
  assert.equal(tomlMention.flag, "--env live");

  // A file that does not parse is today's unresolved case; wrangler reports
  // the parse error itself.
  const broken = run(
    "broken",
    { "wrangler.json": '{ "targetEnvironment": "staging"' },
    { REQUESTED_ENV: "production" },
  );
  assert.equal(broken.status, 0, broken.stdout);
  assert.equal(broken.flag, "--env production");
});

test("Wrangler metadata arguments remain single tokens", () => {
  // wrangler-action parses its multiline command before execution. Quoting a
  // human-readable message containing spaces is not preserved, so the trailing
  // URL becomes a positional argument that `wrangler deploy` mistakes for an
  // entry-point path. The release tag is already a safe, traceable identifier;
  // keep the full source URL in the job summary instead.
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const deploy = workflow.jobs.version.steps.find(
    (step) => step.id === "wrangler",
  );
  assert.match(
    deploy.with.command,
    /--message=\$\{\{ inputs\.version-tag \}\}/,
  );
  assert.doesNotMatch(
    deploy.with.command,
    /--message[^\n]*inputs\.version-message/,
  );
});

test("preview metadata tolerates Workers without preview URLs", () => {
  // Cloudflare never generates preview URLs for Workers that implement a
  // Durable Object (Containers included) — `versions upload` succeeds with a
  // Version ID and no URL. The metadata step must fall back to the target URL
  // with an explanatory note instead of failing the preview.
  const source = fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8");
  const workflow = parse(source);
  const metadata = workflow.jobs.version.steps.find(
    (step) => step.id === "metadata",
  );
  assert.match(metadata.run, /DEPLOYMENT_URL="\$TARGET_URL"/);
  assert.match(metadata.run, /PREVIEW_NOTE=/);
  assert.match(metadata.run, /Durable Object/);
  assert.equal(
    workflow.on.workflow_call.outputs["preview-note"].value,
    "${{ jobs.version.outputs.preview-note }}",
  );
});

test("Worker secrets are allowlisted, never forwarded wholesale", () => {
  // toJSON(secrets) in the publish step contains every secret the caller
  // inherited, the Cloudflare API token included. The allowlist is the entire
  // safety property, so the step must select from the policy rather than pipe
  // the whole object to wrangler.
  const source = fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8");
  assert.match(source, /workerSecrets/);
  assert.match(source, /\$want \| map\(\{key: \., value: \$all\[\.\]\}\)/);
  assert.doesNotMatch(source, /secret bulk[^\n]*ALL_SECRETS/);
});

test("Worker secrets are published on deploy but never on preview", () => {
  // A preview must not change what a target's secrets are, and on a chain
  // repository the release target's secrets are mainnet's.
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const collect = workflow.jobs.version.steps.find(
    (step) => step.id === "worker-secrets",
  );
  assert.match(collect.if, /inputs\.operation == 'deploy'/);
});

test("Worker secrets ride on the pinned deploy, not a separate secret edit", () => {
  // `wrangler secret bulk` edits the latest version and fails with 10215
  // when that version is an undeployed 0% upload, which every single-topology
  // flow leaves behind. `deploy --secrets-file` creates the version with the
  // secrets instead.
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const steps = workflow.jobs.version.steps;
  assert.equal(
    steps.find((step) => step.name === "Publish Worker secrets"),
    undefined,
  );
  const deploy = steps.find((step) => step.id === "wrangler");
  assert.match(deploy.uses, /^cloudflare\/wrangler-action@[0-9a-f]{40}$/);
  assert.match(
    deploy.with.workingDirectory,
    /deployment-policy\)\.workingDirectory/,
  );
  assert.match(
    deploy.with.command,
    /steps\.worker-secrets\.outcome == 'success' \|\| steps\.bundle-secrets\.outcome == 'success'/,
  );
  assert.doesNotMatch(deploy.with.command, /&& ''/);
  const source = fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8");
  assert.doesNotMatch(source, /secret bulk/);
});

test("a missing declared Worker secret fails the deploy", () => {
  // Absent configuration must not degrade quietly: wrangler would happily
  // deploy without it and the Worker would fail at runtime, or worse, not fail.
  const source = fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8");
  assert.match(source, /Declared workerSecrets not set/);
});

test("single topology uploads the candidate rather than serving it", () => {
  // Candidate and release are the same Worker under single, so deploying on
  // merge would serve it and leave the release with nothing to promote.
  const source = fs.readFileSync(`${directory}/cloudflare-main.yml`, "utf8");
  const workflow = parse(source);
  assert.match(
    workflow.jobs["deploy-candidate"].with.operation,
    /topology == 'single' && 'preview' \|\| 'deploy'/,
  );
});

test("Cloudflare promotion ordering is explicit", () => {
  const source = fs.readFileSync(`${directory}/cloudflare-main.yml`, "utf8");
  const workflow = parse(source);
  assert.deepEqual(workflow.jobs["preview-release"].needs, [
    "quality",
    "metadata",
    "deploy-candidate",
  ]);
  assert.deepEqual(workflow.jobs["create-releases"].needs, [
    "quality",
    "metadata",
    "deploy-candidate",
    "preview-release",
  ]);
  assert.equal(
    workflow.jobs["deploy-release-automatic"].if,
    "!cancelled() && needs.create-releases.result == 'success' && fromJSON(needs.quality.outputs.deployment-policy).promotionMode == 'automatic'",
  );
});

test("promotion outputs use workflow-safe names", () => {
  const requiredQuality = fs.readFileSync(
    `${directory}/required-quality.yml`,
    "utf8",
  );
  assert.match(requiredQuality, /promotionMode:/);
  assert.match(requiredQuality, /jobs\.policy\.outputs\['promotion-mode'\]/);
  assert.match(
    requiredQuality,
    /steps\.policy\.outputs\['npm-promotion-mode'\]/,
  );

  for (const workflowName of [
    "cloudflare-main.yml",
    "cloudflare-release.yml",
    "npm-main.yml",
    "npm-release.yml",
  ]) {
    const source = fs.readFileSync(`${directory}/${workflowName}`, "utf8");
    assert.doesNotMatch(source, /outputs\[['"](?:npm-)?promotion-mode/);
  }
});

test("main release preview is policy-gated and skip-safe", () => {
  const source = fs.readFileSync(`${directory}/cloudflare-main.yml`, "utf8");
  const workflow = parse(source);
  assert.equal(
    workflow.jobs["preview-release"].if,
    "fromJSON(needs.quality.outputs.deployment-policy).previewReleaseOnMain",
  );
  // A skipped need skips its dependents by default, so disabling the preview
  // would otherwise stop releases from being created at all.
  const createReleases = workflow.jobs["create-releases"].if;
  assert.match(createReleases, /!cancelled\(\)/);
  assert.match(createReleases, /needs\.preview-release\.result == 'skipped'/);
});

test("release rejects an unrecognized operation instead of skipping", () => {
  const source = fs.readFileSync(`${directory}/cloudflare-release.yml`, "utf8");
  const workflow = parse(source);
  assert.match(source, /operation must be preview or deploy/);
  assert.equal(
    workflow.jobs["preview-release"].if,
    "inputs.operation == 'preview' && needs.validate-release-tag.outputs.selected == 'true'",
  );
  assert.match(
    workflow.jobs["deploy-release"].if,
    /inputs\.operation == 'deploy'/,
  );
  // Every deploying job must sit downstream of the guard.
  assert.deepEqual(workflow.jobs.quality.needs, "validate");
});

test("release routes namespaces and rejects malformed selected tags", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-release.yml`, "utf8"),
  );
  const guard = workflow.jobs["validate-release-tag"];
  assert.equal(guard.needs, "quality");
  assert.match(guard.env.PRERELEASE, /inputs\.prerelease/);
  assert.match(guard.env.RELEASE_PREFIX, /releasePrefix/);
  assert.match(guard.steps[0].run, /does not belong/);
  for (const [releaseTag, prerelease, expectedStatus] of [
    ["screening-v1.2.3", "false", 0],
    ["screening-v1.2.3-rc.7", "true", 0],
    ["screening-v1.2.3-rc.7", "false", 1],
    ["screening-v1.2.3", "true", 1],
    ["burnt-v1.2.3", "false", 0],
  ]) {
    const result = spawnSync(
      "bash",
      ["-euo", "pipefail", "-c", guard.steps[0].run],
      {
        env: {
          ...process.env,
          PRERELEASE: prerelease,
          GITHUB_OUTPUT: "/dev/null",
          RELEASE_PREFIX: "screening",
          RELEASE_TAG: releaseTag,
        },
      },
    );
    assert.equal(
      result.status,
      expectedStatus,
      `${releaseTag} prerelease=${prerelease}: ${result.stderr}`,
    );
  }
  assert.deepEqual(workflow.jobs["preview-release"].needs, [
    "quality",
    "validate-release-tag",
  ]);
  assert.deepEqual(workflow.jobs["deploy-release"].needs, [
    "quality",
    "validate-release-tag",
  ]);
});

test("release candidates cannot deploy the release target", () => {
  const source = fs.readFileSync(`${directory}/cloudflare-release.yml`, "utf8");
  assert.match(source, /inputs\.prerelease == false/);
  assert.match(
    source,
    /outputs\.deployment-policy\)\.promotionMode == 'manual'/,
  );
});

test("npm uses trusted publishing without tokens or commits", () => {
  const source = fs.readFileSync(`${directory}/npm-publish.yml`, "utf8");
  assert.match(source, /id-token: write/);
  assert.match(source, /npm publish/);
  assert.match(source, /--provenance/);
  assert.doesNotMatch(source, /\bgit (commit|push)\b/);
});

test("no workflow accepts an npm token", () => {
  // npm is retiring 2FA-bypass granular access tokens: they stop skipping 2FA
  // for account operations in August 2026 and lose publishing entirely around
  // January 2027. Publishing here is OIDC trusted publishing and nothing else,
  // so a token name may appear only where a guard refuses to run when one is
  // present: the emptiness check, the refusal message, the grep pattern that
  // exempts setup-node's literal interpolation placeholder, and comments
  // explaining those.
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(".yml")) continue;
    const source = fs.readFileSync(`${directory}/${name}`, "utf8");
    for (const [line] of source.matchAll(
      /^.*(NPM_TOKEN|NODE_AUTH_TOKEN).*$/gm,
    )) {
      assert.match(
        line,
        /-n "\$\{|must not carry one|^\s*#|NODE_AUTH_TOKEN\\\}/,
        `${name}: ${line}`,
      );
    }
  }
});

test("publishing fails loudly when the caller withholds OIDC", () => {
  // Without id-token: write the failure surfaces inside `npm publish` as an
  // authentication error that reads like a registry outage, and the caller's
  // missing permission is nowhere in it.
  const source = fs.readFileSync(`${directory}/npm-publish.yml`, "utf8");
  assert.match(source, /ACTIONS_ID_TOKEN_REQUEST_URL/);
  assert.match(source, /must grant id-token: write/);
});

test("every job that installs consumer dependencies pins the npm CLI", () => {
  // Node's `lts/*` bundles npm 11, which only warns about the install-time
  // defaults npm 12 enforces — default-deny dependency lifecycle scripts, and
  // allow-git and allow-remote at none. `lts/*` rolls to an npm 12 Node on its
  // own schedule, so an unpinned CLI means every consumer's install semantics
  // change on a day nobody chose. Pinning is what makes that a decision.
  const pins = new Map();
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(".yml")) continue;
    const source = fs.readFileSync(`${directory}/${name}`, "utf8");
    if (!source.includes("commands.install")) continue;
    const pin = source.match(/npm install --global npm@(\d+)/);
    assert.ok(pin, `${name} runs a consumer install without pinning npm`);
    assert.ok(
      Number(pin[1]) >= 12,
      `${name}: npm ${pin[1]} predates the install-time security defaults`,
    );
    // A pin that silently loses to a corepack shim or a consumer .npmrc buys
    // nothing, so each one asserts what actually landed on PATH.
    assert.match(source, /Something is shadowing the pinned CLI/, name);
    pins.set(name, pin[1]);
  }
  assert.ok(
    pins.size >= 4,
    `expected every install path pinned, got ${pins.size}`,
  );
  assert.equal(
    new Set(pins.values()).size,
    1,
    `workflows disagree on the npm major: ${[...pins].map(([n, v]) => `${n}=${v}`).join(", ")}`,
  );
});

test("npm promotes next before latest", () => {
  const source = fs.readFileSync(`${directory}/npm-main.yml`, "utf8");
  const workflow = parse(source);
  assert.deepEqual(workflow.jobs["create-releases"].needs, [
    "quality",
    "metadata",
    "publish-candidate",
  ]);
  assert.deepEqual(workflow.jobs["publish-release-automatic"].needs, [
    "quality",
    "metadata",
    "create-releases",
    "metadata-reselected",
    "create-releases-reselected",
  ]);
  assert.equal(
    workflow.jobs["publish-release-automatic"].if,
    "!cancelled() && fromJSON(needs.quality.outputs.npm-policy).promotionMode == 'automatic' && ((needs.create-releases.result == 'success' && needs.create-releases.outputs.shipped == 'false') || needs.create-releases-reselected.result == 'success')",
  );
  assert.match(source, /candidateDistTag/);
  assert.match(source, /releaseDistTag/);
});

test("npm release metadata is namespace-scoped", () => {
  const source = fs.readFileSync(`${directory}/npm-main.yml`, "utf8");
  // Both the version derivation and the conventional commit range must read
  // only this flow's tags. Without the prefix, a repository whose Worker
  // deploy flow also cuts releases would seed the package version — and the
  // commit range — from whatever that flow released last.
  const workflow = parse(source);
  const metadata = workflow.jobs.metadata.steps.find(
    (step) => step.id === "metadata",
  );
  assert.match(metadata.env.RELEASE_PREFIX, /npm-policy\)\.releasePrefix/);
  const commits = workflow.jobs.metadata.steps.find(
    (step) => step.name === "Read commits since the last release",
  );
  assert.match(commits.env.RELEASE_PREFIX, /npm-policy\)\.releasePrefix/);
  assert.match(commits.run, /tag_prefix/);
});

test("npm versions strip the namespace the tags carry", (t) => {
  // The tag carries the namespace; the npm version must not. Stripping only
  // `v` would hand npm `types-v1.2.3-rc.4` as a version, which it rejects.
  const workflow = parse(fs.readFileSync(`${directory}/npm-main.yml`, "utf8"));
  const versions = workflow.jobs.metadata.steps.find(
    (step) => step.id === "versions",
  );
  assert.match(versions.env.RELEASE_PREFIX, /npm-policy\)\.releasePrefix/);
  const outputDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "npm-versions-"),
  );
  t.after(() => fs.rmSync(outputDirectory, { recursive: true }));
  for (const [index, [releasePrefix, candidateTag, releaseTag]] of [
    ["types", "types-v1.2.3-rc.7", "types-v1.2.3"],
    ["", "v1.2.3-rc.7", "v1.2.3"],
  ].entries()) {
    const outputFile = path.join(outputDirectory, `case-${index}`);
    fs.writeFileSync(outputFile, "");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", versions.run], {
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputFile,
        RELEASE_PREFIX: releasePrefix,
        CANDIDATE_TAG: candidateTag,
        RELEASE_TAG: releaseTag,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      fs.readFileSync(outputFile, "utf8"),
      "candidate-version=1.2.3-rc.7\nrelease-version=1.2.3\n",
      releasePrefix || "(none)",
    );
  }
});

test("npm release rejects tags from another namespace", (t) => {
  const workflow = parse(
    fs.readFileSync(`${directory}/npm-release.yml`, "utf8"),
  );
  const guard = workflow.jobs.metadata.steps.find(
    (step) => step.id === "version",
  );
  assert.match(guard.env.RELEASE_PREFIX, /npm-policy\)\.releasePrefix/);
  const outputDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "npm-release-guard-"),
  );
  t.after(() => fs.rmSync(outputDirectory, { recursive: true }));
  for (const [releasePrefix, releaseTag, expectedStatus, version] of [
    ["types", "types-v1.2.3", 0, "1.2.3"],
    ["types", "v1.2.3", 1],
    ["types", "web-v1.2.3", 1],
    ["types", "types-v1.2.3-rc.7", 1],
    ["", "v1.2.3", 0, "1.2.3"],
    ["", "types-v1.2.3", 1],
    ["", "1.2.3", 1],
  ]) {
    const outputFile = path.join(
      outputDirectory,
      `${releasePrefix || "none"}-${releaseTag}`,
    );
    fs.writeFileSync(outputFile, "");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", guard.run], {
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputFile,
        RELEASE_PREFIX: releasePrefix,
        RELEASE_TAG: releaseTag,
      },
    });
    assert.equal(
      result.status,
      expectedStatus,
      `${releasePrefix || "(none)"}/${releaseTag}: ${result.stderr}`,
    );
    if (expectedStatus === 0) {
      assert.match(
        fs.readFileSync(outputFile, "utf8"),
        new RegExp(`version=${version}`),
      );
    }
  }
});

// A stand-in `gh` and `npm` for the release steps below. `gh` logs every
// call and answers the few it is asked: the release list (drafts included,
// as tab-separated rows, or stable tags only), a PATCH that reports whether
// the release is still a draft, and creates and edits that succeed.
function fakeReleaseTools(root) {
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_LOG"
case "$*" in
  "api --paginate "*"@tsv"*) printf '%s' "\${RELEASES_TSV:-}" ;;
  "api --paginate "*) printf '%s' "\${STABLE_TAGS:-}" ;;
  "api -X PATCH "*) echo "\${PATCH_DRAFT:-true}" ;;
  "release view "*) exit 1 ;;
  "release create "*|"release edit "*) ;;
  *) echo "unexpected gh $*" >&2; exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bin, "npm"),
    `#!/usr/bin/env bash
if [ -n "\${NPM_ERROR:-}" ]; then echo "$NPM_ERROR" >&2; exit 1; fi
printf '%s' "\${NPM_VERSIONS:-[]}"
`,
    { mode: 0o755 },
  );
  return bin;
}

function runReleaseStep(t, run, env) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "npm-release-step-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const bin = fakeReleaseTools(root);
  const ghLog = path.join(root, "gh.log");
  const output = path.join(root, "output");
  fs.writeFileSync(ghLog, "");
  fs.writeFileSync(output, "");
  const result = spawnSync("bash", ["-euo", "pipefail", "-c", run], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      RUNNER_TEMP: root,
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: "burnt-labs/example",
      GITHUB_SHA: "b".repeat(40),
      GH_LOG: ghLog,
      ...env,
    },
  });
  return {
    ...result,
    calls: fs.readFileSync(ghLog, "utf8").split("\n").filter(Boolean),
    output: fs.readFileSync(output, "utf8"),
  };
}

const releaseRows = (rows) =>
  rows
    .map(([id, tag, draft, name = tag]) => `${id}\t${tag}\t${draft}\t${name}\n`)
    .join("");

function createReleasesStep() {
  const workflow = parse(fs.readFileSync(`${directory}/npm-main.yml`, "utf8"));
  return workflow.jobs["create-releases"].steps.find(
    (step) => step.id === "releases",
  ).run;
}

const draftEnv = {
  RELEASE_PREFIX: "types",
  CANDIDATE_TAG: "types-v0.8.0-rc.12",
  RELEASE_TAG: "types-v0.8.0",
  PACKAGE_NAME: "@burnt-labs/example",
  PACKAGE_VERSION: "0.8.0-rc.12",
  FINAL_PASS: "false",
};

test("npm second pass repeats the first exactly", () => {
  // The reselected jobs exist only for a version that shipped while the
  // candidate built. They must derive, publish and draft exactly as the
  // first pass does, or the rare path drifts from the tested one.
  const workflow = parse(fs.readFileSync(`${directory}/npm-main.yml`, "utf8"));
  const jobs = workflow.jobs;
  assert.deepEqual(jobs["metadata-reselected"].steps, jobs.metadata.steps);
  assert.deepEqual(jobs["metadata-reselected"].outputs, jobs.metadata.outputs);
  assert.deepEqual(
    jobs["metadata-reselected"].defaults,
    jobs.metadata.defaults,
  );
  assert.equal(
    jobs["metadata-reselected"].if,
    "needs.create-releases.outputs.shipped == 'true'",
  );
  assert.deepEqual(
    jobs["create-releases-reselected"].steps,
    jobs["create-releases"].steps,
  );
  assert.deepEqual(
    Object.keys(jobs["create-releases-reselected"].env),
    Object.keys(jobs["create-releases"].env),
  );
  assert.equal(jobs["create-releases"].env.FINAL_PASS, "false");
  assert.equal(jobs["create-releases-reselected"].env.FINAL_PASS, "true");
  for (const name of ["CANDIDATE_TAG", "RELEASE_TAG"]) {
    assert.match(
      jobs["create-releases-reselected"].env[name],
      /needs\.metadata-reselected\.outputs/,
    );
  }
  assert.equal(
    jobs["publish-candidate-reselected"].uses,
    jobs["publish-candidate"].uses,
  );
  assert.deepEqual(jobs["publish-candidate-reselected"].with, {
    ...jobs["publish-candidate"].with,
    version: "${{ needs.metadata-reselected.outputs.candidate-version }}",
  });
  // Automatic promotion publishes whichever version was drafted.
  assert.equal(
    jobs["publish-release-automatic"].with.version,
    "${{ needs.metadata-reselected.outputs.release-version || needs.metadata.outputs.release-version }}",
  );
});

test("npm edits a release only while it is a draft", (t) => {
  const run = createReleasesStep();

  // A draft for this version exists: it is retargeted by id, never by a tag
  // lookup that could also find a published release.
  let result = runReleaseStep(t, run, {
    ...draftEnv,
    RELEASE_TAG: "types-v0.8.0",
    RELEASES_TSV: releaseRows([
      [41, "types-v0.8.0", true],
      [40, "types-v0.7.0", false],
    ]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, "shipped=false\n");
  assert.ok(
    result.calls.some((call) =>
      call.startsWith(
        `api -X PATCH repos/burnt-labs/example/releases/41 -f target_commitish=${"b".repeat(40)} -f name=types-v0.8.0 `,
      ),
    ),
    result.calls.join("\n"),
  );
  assert.ok(
    !result.calls.some((call) => call.startsWith("release edit types-v0.8.0 ")),
  );
  assert.ok(
    result.calls.some((call) =>
      call.startsWith("release create types-v0.8.0-rc.12 "),
    ),
  );

  // Ordering 1: the maintainer published A's 0.8.0 before this run read the
  // tags, so metadata already derived 0.8.1. That is a new draft, and nothing
  // touches the shipped release.
  result = runReleaseStep(t, run, {
    ...draftEnv,
    CANDIDATE_TAG: "types-v0.8.1-rc.12",
    RELEASE_TAG: "types-v0.8.1",
    RELEASES_TSV: releaseRows([[41, "types-v0.8.0", false]]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, "shipped=false\n");
  assert.ok(
    result.calls.some((call) =>
      /^release create types-v0\.8\.1 .*--draft/.test(call),
    ),
    result.calls.join("\n"),
  );
  assert.ok(
    !result.calls.some((call) => /PATCH|DELETE|release edit/.test(call)),
  );

  // Ordering 2: the maintainer published A's 0.8.0 while this run built its
  // candidate for the same version. Nothing is edited or created — not the
  // shipped release, not a candidate for a shipped version — and the run
  // hands over to the second pass.
  result = runReleaseStep(t, run, {
    ...draftEnv,
    RELEASES_TSV: releaseRows([
      [41, "types-v0.8.0", false],
      [40, "types-v0.7.0", false],
    ]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, "shipped=true\n");
  assert.equal(result.calls.length, 1, result.calls.join("\n"));
  assert.match(result.stdout, /::warning::types-v0\.8\.0 was published/);

  // The same thing on the second pass fails rather than looping.
  result = runReleaseStep(t, run, {
    ...draftEnv,
    FINAL_PASS: "true",
    RELEASES_TSV: releaseRows([[41, "types-v0.8.0", false]]),
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error::types-v0\.8\.0 was published/);
  assert.equal(result.calls.length, 1, result.calls.join("\n"));

  // Published between the read and the edit: GitHub has no compare-and-swap,
  // so the edit's own answer is checked and the run fails loudly.
  result = runReleaseStep(t, run, {
    ...draftEnv,
    RELEASES_TSV: releaseRows([[41, "types-v0.8.0", true]]),
    PATCH_DRAFT: "false",
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error::types-v0\.8\.0 was published while/);
});

test("npm marks the drafts the new draft supersedes", (t) => {
  // From the review: at 0.8.0, a fix drafts 0.8.1, then a feature drafts
  // 0.9.0. The 0.8.1 draft is retitled, never deleted: the draft flag read
  // at the start of the step can be stale by the time anything acts on it,
  // and deleting on a stale flag could delete a published release.
  const result = runReleaseStep(t, createReleasesStep(), {
    ...draftEnv,
    CANDIDATE_TAG: "types-v0.9.0-rc.13",
    RELEASE_TAG: "types-v0.9.0",
    RELEASES_TSV: releaseRows([
      [44, "types-v1.0.0", true],
      [43, "types-v0.8.1", true, "types-v0.8.1"],
      [46, "types-v0.8.2", true, "types-v0.8.2 (superseded by types-v0.9.0)"],
      [42, "types-v0.8.1-rc.12", false],
      [39, "v0.1.80", true],
      [38, "types-v0.8.0", false],
      [37, "types-v0.10.0-beta", true],
    ]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(
    !result.calls.some((call) => call.includes("DELETE")),
    "nothing is ever deleted",
  );
  // Only the older draft in this namespace that is not already marked. Not
  // the Worker's draft, not a non-strict tag, not a published release, and
  // not a newer draft, which is reported instead.
  const marks = result.calls.filter((call) => call.includes("(superseded by"));
  assert.deepEqual(marks, [
    "api -X PATCH repos/burnt-labs/example/releases/43 -f name=types-v0.8.1 (superseded by types-v0.9.0) --jq .draft",
  ]);
  assert.match(result.stdout, /::warning::Draft types-v1\.0\.0 is newer/);
  // The new draft exists before anything is marked.
  const create = result.calls.findIndex((call) =>
    /^release create types-v0\.9\.0 .*--draft/.test(call),
  );
  assert.ok(create >= 0 && create < result.calls.indexOf(marks[0]));

  // Published in the meantime: the title is still true, and the run says
  // what happened rather than failing a candidate that already shipped.
  const raced = runReleaseStep(t, createReleasesStep(), {
    ...draftEnv,
    CANDIDATE_TAG: "types-v0.9.0-rc.13",
    RELEASE_TAG: "types-v0.9.0",
    RELEASES_TSV: releaseRows([[43, "types-v0.8.1", true]]),
    PATCH_DRAFT: "false",
  });
  assert.equal(raced.status, 0, raced.stderr);
  assert.match(
    raced.stdout,
    /::warning::types-v0\.8\.1 was published while it was being marked/,
  );

  // 0.10.0 sorts above 0.9.0 numerically, not as text.
  const numeric = runReleaseStep(t, createReleasesStep(), {
    ...draftEnv,
    CANDIDATE_TAG: "types-v0.10.0-rc.14",
    RELEASE_TAG: "types-v0.10.0",
    RELEASES_TSV: releaseRows([[45, "types-v0.9.0", true]]),
  });
  assert.equal(numeric.status, 0, numeric.stderr);
  assert.ok(
    numeric.calls.some((call) =>
      call.startsWith(
        "api -X PATCH repos/burnt-labs/example/releases/45 -f name=types-v0.9.0 (superseded by types-v0.10.0)",
      ),
    ),
    numeric.calls.join("\n"),
  );
});

test("npm never moves the release dist-tag backward", (t) => {
  const workflow = parse(
    fs.readFileSync(`${directory}/npm-publish.yml`, "utf8"),
  );
  const job = workflow.jobs.publish;
  const guard = job.steps.find(
    (step) => step.name === "Refuse to move the release dist-tag backward",
  );
  const publish = job.steps.findIndex((step) =>
    String(step.run ?? "").startsWith("npm publish"),
  );
  assert.ok(guard, "the release publish must be guarded");
  assert.ok(job.steps.indexOf(guard) < publish);
  assert.match(guard.if, /steps\.existing\.outputs\.exists == 'false'/);
  assert.match(
    guard.if,
    /inputs\.dist-tag == fromJSON\(inputs\.npm-policy\)\.releaseDistTag/,
  );
  // Every release publish in the repository shares one queue, so no other
  // release can land between the check and `npm publish`; candidates do not
  // wait on it.
  assert.equal(
    job.concurrency.group,
    "${{ inputs.dist-tag == fromJSON(inputs.npm-policy).releaseDistTag && 'burnt-npm-release-dist-tag' || format('burnt-npm-publish-{0}-{1}', github.run_id, inputs.dist-tag) }}",
  );
  assert.equal(job.concurrency["cancel-in-progress"], false);

  const env = {
    PACKAGE_NAME: "@burnt-labs/example",
    DIST_TAG: "latest",
    RELEASE_PREFIX: "types",
  };
  for (const [label, caseEnv, status] of [
    // From the review: 0.9.0 is published, then the 0.8.1 draft.
    [
      "older than a published GitHub release",
      {
        VERSION: "0.8.1",
        STABLE_TAGS: "types-v0.9.0\ntypes-v0.8.1\ntypes-v0.8.0\n",
      },
      1,
    ],
    [
      "older than a version on the registry",
      {
        VERSION: "0.8.1",
        STABLE_TAGS: "types-v0.8.1\n",
        NPM_VERSIONS: '["0.8.0","0.9.0"]',
      },
      1,
    ],
    [
      "numeric, not textual, order",
      { VERSION: "0.9.0", STABLE_TAGS: "types-v0.10.0\n" },
      1,
    ],
    [
      "the newest release",
      {
        VERSION: "0.9.0",
        STABLE_TAGS: "types-v0.9.0\ntypes-v0.8.0\n",
        NPM_VERSIONS: '["0.8.0","0.9.0-rc.3","1.0.0-rc.1"]',
      },
      0,
    ],
    [
      "other namespaces do not count",
      { VERSION: "0.9.0", STABLE_TAGS: "v1.4.0\nweb-v2.0.0\ntypes-v0.9.0\n" },
      0,
    ],
    [
      "a registry with one version answers with a string",
      { VERSION: "0.9.0", NPM_VERSIONS: '"0.8.0"' },
      0,
    ],
    [
      "a package that was never published",
      { VERSION: "0.1.0", NPM_ERROR: "npm error code E404" },
      0,
    ],
    [
      "an unreadable registry",
      { VERSION: "0.9.0", NPM_ERROR: "npm error code ETIMEDOUT" },
      1,
    ],
  ]) {
    const result = runReleaseStep(t, guard.run, { ...env, ...caseEnv });
    assert.equal(
      result.status,
      status,
      `${label}: ${result.stdout}${result.stderr}`,
    );
    if (status === 1) assert.match(result.stdout, /::error::/, label);
  }
});

test("npm provenance follows source repository visibility", () => {
  // The registry refuses provenance from a private source repository with
  // E422 instead of publishing without the attestation, so the flag has to
  // follow visibility. The flag must sit on the && side of the fragment —
  // the idiom returns the last evaluated operand and '' is falsy, so the
  // reversed form would emit the flag every time.
  const source = fs.readFileSync(`${directory}/npm-publish.yml`, "utf8");
  assert.match(
    source,
    /github\.event\.repository\.private == false && '--provenance' \|\| ''/,
  );
});

test("D1 migrations run on deploy only and render from policy", (t) => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const steps = workflow.jobs.version.steps;
  const plan = steps.find((step) => step.name === "Plan D1 migrations");
  const apply = steps.find((step) => step.name === "Apply D1 migrations");
  // Deploy only: a preview must not mutate the target's database, the same
  // boundary the Worker secrets steps draw.
  assert.match(plan.if, /inputs\.operation == 'deploy'/);
  assert.match(plan.if, /d1Migrations\[0\] != null/);
  assert.equal(apply.if, "steps.d1-migrations.outcome == 'success'");
  // Migrations resolve against the same wrangler configuration the deploy
  // reads, and land before the version that needs them goes live.
  assert.match(
    apply.with.workingDirectory,
    /deployment-policy\)\.workingDirectory/,
  );
  assert.match(apply.with.command, /steps\.d1-migrations\.outputs\.commands/);
  assert.ok(
    steps.indexOf(apply) <
      steps.findIndex(
        (step) => step.name === "Upload or deploy Worker version",
      ),
  );

  const outputDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "d1-migrations-"),
  );
  t.after(() => fs.rmSync(outputDirectory, { recursive: true }));
  for (const [index, [envFlag, configFlag, expected]] of [
    [
      "",
      "",
      "d1 migrations apply DEVTOOL_DB --remote\n" +
        "d1 migrations apply provider-db --remote\n",
    ],
    [
      "--env mainnet",
      "",
      "d1 migrations apply DEVTOOL_DB --remote --env mainnet\n" +
        "d1 migrations apply provider-db --remote --env mainnet\n",
    ],
    [
      "--env live-v2",
      "--config .wrangler.live-v2.generated.jsonc",
      "d1 migrations apply DEVTOOL_DB --remote --env live-v2 --config .wrangler.live-v2.generated.jsonc\n" +
        "d1 migrations apply provider-db --remote --env live-v2 --config .wrangler.live-v2.generated.jsonc\n",
    ],
  ].entries()) {
    const outputFile = path.join(outputDirectory, `case-${index}`);
    fs.writeFileSync(outputFile, "");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", plan.run], {
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputFile,
        DATABASES: JSON.stringify(["DEVTOOL_DB", "provider-db"]),
        ENV_FLAG: envFlag,
        CONFIG_FLAG: configFlag,
      },
    });
    assert.equal(result.status, 0, `${envFlag}: ${result.stderr}`);
    assert.equal(
      fs.readFileSync(outputFile, "utf8"),
      `commands<<D1_COMMANDS\n${expected}D1_COMMANDS\n`,
    );
  }
});

test("npm publish runs package-scoped steps in the package directory", () => {
  // npm-pr and npm-main already run in the npm policy's workingDirectory. In
  // a workspace repository the quality directory is the root — that is where
  // the lockfile and the install live — and `npm publish` from the root packs
  // the private root package instead of the workspace package.
  const workflow = parse(
    fs.readFileSync(`${directory}/npm-publish.yml`, "utf8"),
  );
  const steps = workflow.jobs.publish.steps;
  for (const name of [
    "Set publish version without committing",
    "Read package name",
    "Publish with provenance when the source is public",
  ]) {
    const step = steps.find((step) => step.name === name);
    assert.match(
      step["working-directory"],
      /npm-policy\)\.workingDirectory/,
      name,
    );
  }
});

test("npm changesets flow publishes with OIDC and never opens a pull request", () => {
  const source = fs.readFileSync(`${directory}/npm-changesets.yml`, "utf8");
  const workflow = parse(source);
  const release = workflow.jobs.release;
  // The exact grant: no pull-requests scope, because the organization does not
  // let Actions create pull requests and the flow must not depend on it.
  assert.deepEqual(release.permissions, {
    contents: "write",
    "id-token": "write",
  });
  assert.deepEqual(Object.keys(workflow.on.workflow_call.inputs).sort(), [
    "post-publish-command",
    "publish-command",
    "quality-policy-path",
  ]);
  // Serialization is enforced here, not trusted to the caller: concurrent
  // runs would publish the same versions, and a cancel between publish and
  // tagging leaves registry versions with nothing behind them.
  assert.match(release.concurrency.group, /github\.repository/);
  assert.equal(release.concurrency["cancel-in-progress"], false);
  const checkout = release.steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  assert.equal(checkout.with["fetch-depth"], 0);
  assert.equal(checkout.with["persist-credentials"], false);
  // The guard runs before any npm invocation at all — the global pin
  // downloads npm through the generated user config — and so before any
  // consumer code has a rejected credential in scope.
  const stepNames = release.steps.map((step) => step.name);
  assert.ok(
    stepNames.indexOf("Verify trusted-publishing credentials") <
      stepNames.indexOf("Pin the npm CLI"),
  );
  assert.ok(
    stepNames.indexOf("Pin the npm CLI") < stepNames.indexOf("Install"),
  );
  // The action resolves the workspace at the repository root; a nested
  // quality workingDirectory is rejected rather than accommodated.
  const validate = release.steps.find(
    (step) => step.name === "Validate invocation",
  );
  assert.match(validate.if, /workingDirectory != '\.'/);
  assert.match(validate.run, /repository root/);
  // The publish subaction only. The root action opens a version pull request
  // when it finds a changeset, and `version` exists for nothing else.
  const actions = release.steps
    .map((step) => step.uses)
    .filter((uses) => uses?.startsWith("changesets/action"));
  assert.equal(actions.length, 1);
  assert.match(actions[0], /^changesets\/action\/publish@[0-9a-f]{40}$/);
  assert.match(source, /changesets\/action\/publish@[0-9a-f]{40} # v2\./);
  const publish = release.steps.find((step) => step.id === "changesets");
  assert.deepEqual(publish.with, { script: "${{ inputs.publish-command }}" });
  assert.equal(
    publish.if,
    "steps.pending.outputs.pending == 'false' && steps.freshness.outputs.stale == 'false'",
  );
  const freshness = release.steps.find((step) => step.id === "freshness");
  assert.equal(freshness.if, "steps.pending.outputs.pending == 'false'");
  // Provenance follows source visibility; the registry refuses it from
  // private repositories rather than degrading.
  assert.match(
    publish.env.NPM_CONFIG_PROVENANCE,
    /repository\.private == false/,
  );
  assert.match(source, /ACTIONS_ID_TOKEN_REQUEST_URL/);
});

/** Runs a step of the Changesets release job in `cwd`, returns its outputs. */
function runChangesetsStep(id, cwd, env = {}) {
  const step = parse(
    fs.readFileSync(`${directory}/npm-changesets.yml`, "utf8"),
  ).jobs.release.steps.find((step) => step.id === id);
  const output = path.join(cwd, `.git/output-${id}`);
  fs.writeFileSync(output, "");
  const result = spawnSync("bash", ["-e", "-c", step.run], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env, GITHUB_OUTPUT: output },
  });
  assert.equal(result.status, 0, result.stderr);
  return {
    stdout: result.stdout,
    outputs: Object.fromEntries(
      fs
        .readFileSync(output, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    ),
  };
}

/** A repository whose origin is itself, with one published package. */
function changesetsRepository(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "changesets-flow-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const git = (...args) => {
    const result = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: os.devNull,
        GIT_CONFIG_SYSTEM: os.devNull,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  const commit = (message) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const manifest = (version, extra = {}) =>
    `${JSON.stringify({ name: "a", version, ...extra }, null, 2)}\n`;
  const remove = (file) => fs.rmSync(path.join(root, file));
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", root);
  write(".changeset/README.md", "# Changesets\n");
  write(".changeset/config.json", "{}\n");
  write("packages/a/package.json", manifest("1.0.0"));
  return { root, write, remove, commit, manifest };
}

test("npm changesets flow holds the publish while a changeset is pending", (t) => {
  const { root, write } = changesetsRepository(t);
  assert.equal(runChangesetsStep("pending", root).outputs.pending, "false");
  // Changesets a prerelease has already used are not pending.
  write(".changeset/pre/used.md", '---\n"a": patch\n---\n\nUsed.\n');
  assert.equal(runChangesetsStep("pending", root).outputs.pending, "false");
  write(".changeset/new-one.md", '---\n"a": patch\n---\n\nNew.\n');
  const held = runChangesetsStep("pending", root);
  assert.equal(held.outputs.pending, "true");
  assert.match(held.stdout, /::notice::1 pending changeset\(s\)/);
});

test("npm changesets flow stands down only for a newer version", (t) => {
  const { root, write, remove, commit, manifest } = changesetsRepository(t);
  // Stands in for the Changesets CLI, which asks the registry: this run would
  // publish a@1.0.0 and nothing else.
  const bin = path.join(root, ".git/bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "npx"),
    `#!/bin/sh
[ "$*" = "--no changeset publish-plan --output $RUNNER_TEMP/publish-plan.json" ] || exit 64
echo '{"version":1,"plan":[[{"kind":"publish","name":"a","version":"1.0.0"}]]}' > "$5"
`,
    { mode: 0o755 },
  );
  commit("release 1.0.0");
  const stale = () =>
    runChangesetsStep("freshness", root, {
      PATH: `${bin}:${process.env.PATH}`,
      REF_NAME: "main",
      RUNNER_TEMP: path.join(root, ".git"),
    }).outputs.stale;
  assert.equal(stale(), "false");
  // A later commit that releases nothing must not cancel this release: it may
  // carry a changeset, and then its own run publishes nothing either.
  write(".changeset/next.md", '---\n"a": patch\n---\n\nNext.\n');
  write(
    "packages/a/package.json",
    manifest("1.0.0", { dependencies: { b: "^2.0.0" } }),
  );
  write("package.json", manifest("1.0.0", { name: "root", private: true }));
  write("tests/fixture/package.json", manifest("0.1.0"));
  commit("feature with a changeset");
  assert.equal(stale(), "false");
  // Neither do versions of anything this run would not publish.
  write("package.json", manifest("1.0.1", { name: "root", private: true }));
  write("tests/fixture/package.json", manifest("0.2.0"));
  commit("bump the private root and a fixture");
  assert.equal(stale(), "false");
  // Moving a package releases nothing by itself. Moving and bumping it does.
  remove("packages/a/package.json");
  write("packages/sdk/package.json", manifest("1.0.0"));
  commit("move the package");
  assert.equal(stale(), "false");
  write("packages/sdk/package.json", manifest("1.0.1"));
  commit("release 1.0.1 from the new path");
  assert.equal(stale(), "true");
});

test("npm changesets post-publish check runs after any attempted publish", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/npm-changesets.yml`, "utf8"),
  );
  const input = workflow.on.workflow_call.inputs["post-publish-command"];
  // Optional and empty by default, so existing callers are unaffected.
  assert.equal(input.required, false);
  assert.equal(input.default, "");
  assert.equal(input.type, "string");
  const steps = workflow.jobs.release.steps;
  const publishIndex = steps.findIndex((step) => step.id === "changesets");
  const verify = steps[publishIndex + 1];
  // Last, directly after the publish: nothing may sit between them that a
  // failed publish would skip.
  assert.equal(verify, steps.at(-1));
  assert.equal(verify.run, "${{ inputs.post-publish-command }}");
  // npm publishes are not transactional, so the check must run when the
  // publish step fails partway — without always() a failed step skips it.
  assert.match(verify.if, /^always\(\) && /);
  assert.match(verify.if, /inputs\.post-publish-command != ''/);
  assert.match(verify.if, /steps\.changesets\.outcome == 'failure'/);
  assert.match(verify.if, /steps\.changesets\.outputs\.published == 'true'/);
  // It runs at the repository root like the rest of the job, and is handed
  // no token.
  assert.equal(verify["working-directory"], undefined);
  assert.equal(verify.env, undefined);
});

test("npm changesets guard rejects real credentials, allows the placeholder", (t) => {
  const workflow = parse(
    fs.readFileSync(`${directory}/npm-changesets.yml`, "utf8"),
  );
  const guard = workflow.jobs.release.steps.find(
    (step) => step.name === "Verify trusted-publishing credentials",
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "npmrc-guard-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const cases = [
    // [label, user npmrc, project npmrc, env overrides, expected status]
    ["no oidc", null, null, { ACTIONS_ID_TOKEN_REQUEST_URL: "" }, 1],
    ["env NODE_AUTH_TOKEN", null, null, { NODE_AUTH_TOKEN: "npm_x" }, 1],
    ["env NPM_TOKEN", null, null, { NPM_TOKEN: "npm_x" }, 1],
    ["no npmrc anywhere", null, null, {}, 0],
    [
      "placeholder",
      "//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}\n",
      null,
      {},
      0,
    ],
    ["empty value", "//registry.npmjs.org/:_authToken=\n", null, {}, 0],
    [
      "literal credential",
      "//registry.npmjs.org/:_authToken=npm_realtoken\n",
      null,
      {},
      1,
    ],
    // npm's ini parser trims whitespace around `=`, so this authenticates —
    // the guard has to see through the spacing (caught in review of the
    // guard's first incarnation).
    [
      "literal credential with spaces",
      "//registry.npmjs.org/:_authToken = npm_realtoken\n",
      null,
      {},
      1,
    ],
    [
      "placeholder with spaces",
      "//registry.npmjs.org/:_authToken =${NODE_AUTH_TOKEN}\n",
      null,
      {},
      0,
    ],
    // The other credential keys npm accepts authenticate a registry just as
    // _authToken does, and a project .npmrc is read by npm like the user one.
    ["basic auth", "//registry.npmjs.org/:_auth=dXNlcjpwYXNz\n", null, {}, 1],
    ["password", "//registry.npmjs.org/:_password=cGFzcw==\n", null, {}, 1],
    [
      "token helper",
      "//registry.npmjs.org/:tokenHelper=/usr/local/bin/npm-token\n",
      null,
      {},
      1,
    ],
    [
      "client certificate",
      "//registry.npmjs.org/:certfile=/etc/ssl/npm.crt\n//registry.npmjs.org/:keyfile=/etc/ssl/npm.key\n",
      null,
      {},
      1,
    ],
    [
      "project npmrc credential",
      null,
      "//registry.npmjs.org/:_authToken=npm_realtoken\n",
      {},
      1,
    ],
    ["project npmrc benign", null, "save-exact=true\n", {}, 0],
    // The action runs version/publish from the repository root, which can
    // differ from this step's working directory under a non-root quality
    // policy — the workspace root .npmrc must be scanned from anywhere.
    [
      "workspace root credential from elsewhere",
      null,
      "workspace://registry.npmjs.org/:_authToken=npm_realtoken\n",
      {},
      1,
    ],
  ];
  for (const [
    index,
    [label, userRc, projectRc, extra, expected],
  ] of cases.entries()) {
    const cwd = fs.mkdtempSync(path.join(root, `cwd-${index}-`));
    const env = {
      ...process.env,
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc",
      NPM_CONFIG_USERCONFIG: path.join(cwd, "absent-user-npmrc"),
      ...extra,
    };
    delete env.NODE_AUTH_TOKEN;
    delete env.NPM_TOKEN;
    Object.assign(env, extra);
    if (userRc !== null) {
      const file = path.join(cwd, "user-npmrc");
      fs.writeFileSync(file, userRc);
      env.NPM_CONFIG_USERCONFIG = file;
    }
    const workspace = fs.mkdtempSync(path.join(root, `ws-${index}-`));
    env.GITHUB_WORKSPACE = workspace;
    if (projectRc !== null) {
      if (projectRc.startsWith("workspace:")) {
        fs.writeFileSync(
          path.join(workspace, ".npmrc"),
          projectRc.slice("workspace:".length),
        );
      } else {
        fs.writeFileSync(path.join(cwd, ".npmrc"), projectRc);
      }
    }
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", guard.run], {
      cwd,
      env,
    });
    assert.equal(result.status, expected, `${label}: ${result.stderr}`);
  }
});

test("Cloudflare lifecycle commands preserve deployment boundaries and ordering", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const job = workflow.jobs.version;
  for (const name of [
    "cloudflare-main.yml",
    "cloudflare-release.yml",
    "cloudflare-pr.yml",
  ]) {
    const entry = parse(fs.readFileSync(`${directory}/${name}`, "utf8"));
    assert.notEqual(entry.concurrency?.["cancel-in-progress"], true);
    for (const call of Object.values(entry.jobs))
      assert.notEqual(call.concurrency?.["cancel-in-progress"], true);
  }
  assert.equal(job.concurrency["cancel-in-progress"], false);
  const steps = job.steps;
  const prepare = steps.find(
    (step) => step.name === "Prepare target configuration",
  );
  assert.equal(prepare.env, undefined);
  const after = steps.find((step) => step.name === "Verify deployment");
  assert.match(after.if, /inputs.operation == 'deploy'/);
  assert.equal(after.env, undefined);
  assert.match(after["working-directory"], /deployment-policy/);
  assert.equal(
    steps.find((step) => step.name === "Prepare deployment resources"),
    undefined,
  );
  const index = (name) => steps.findIndex((step) => step.name === name);
  assert.ok(index("Prepare target configuration") < index("Build"));
  assert.ok(
    index("Apply D1 migrations") < index("Upload or deploy Worker version"),
  );
  assert.ok(
    index("Upload or deploy Worker version") < index("Verify deployment"),
  );
  for (const step of steps.filter((step) =>
    ["Plan D1 migrations", "Upload or deploy Worker version"].includes(
      step.name,
    ),
  )) {
    assert.match(JSON.stringify(step), /wranglerConfig/);
    assert.match(JSON.stringify(step), /--config/);
  }
});

test("pre-checkout guards work with nested policies on an empty workspace", (t) => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "empty-deployment-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const name of ["Validate invocation", "Validate credentials"]) {
    const step = workflow.jobs.version.steps.find((step) => step.name === name);
    assert.equal(step["working-directory"], "${{ github.workspace }}");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", step.run], {
      cwd: root,
      env: { ...process.env, API_TOKEN: "test", ACCOUNT_ID: "account" },
    });
    assert.notEqual(result.error?.code, "ENOENT");
    assert.equal(result.status, name === "Validate invocation" ? 1 : 0);
  }
});

test("main promotion rejects feature branch dispatches before quality or deploy", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-main.yml`, "utf8"),
  );
  assert.equal(workflow.jobs.quality.needs, "validate");
  const step = workflow.jobs.validate.steps[0];
  for (const [ref, status] of [
    ["refs/heads/main", 0],
    ["refs/heads/feature", 1],
    ["refs/tags/v1.0.0", 1],
  ]) {
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", step.run], {
      env: { ...process.env, SOURCE_REF: ref, DEFAULT_BRANCH: "main" },
    });
    assert.equal(result.status, status);
  }
});

test("Cloudflare bundles validate before build and never expose secrets to consumer commands", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const steps = workflow.jobs.version.steps;
  const index = (name) => steps.findIndex((step) => step.name === name);
  const publicStep = steps[index("Materialize public Worker variables")];
  const secrets = steps[index("Materialize bundled Worker secrets")];
  assert.ok(index("Install") < index("Materialize public Worker variables"));
  assert.ok(
    index("Materialize public Worker variables") <
      index("Prepare target configuration"),
  );
  assert.ok(index("Build") < index("Materialize bundled Worker secrets"));
  assert.match(
    publicStep.env.ENVIRONMENT_JSON,
    /secrets\[fromJSON\(inputs.deployment-policy\).environmentSecret\]/,
  );
  assert.equal(
    publicStep.if,
    "fromJSON(inputs.deployment-policy).environmentSecret != '' || (fromJSON(inputs.deployment-policy).configurationSource == '1password' && fromJSON(inputs.deployment-policy).workerVariables[0] != null)",
  );
  assert.match(secrets.if, /inputs.operation == 'deploy'/);
  assert.match(
    steps.find((step) => step.id === "worker-secrets").if,
    /environmentSecret == ''/,
  );
  assert.equal(steps[index("Prepare target configuration")].env, undefined);
  assert.equal(steps[index("Build")].env, undefined);
  assert.equal(steps[index("Verify deployment")].env, undefined);
  const cleanup = steps[index("Remove Worker secrets file")];
  assert.equal(cleanup.if, "always()");
  assert.equal(cleanup["working-directory"], "${{ github.workspace }}");
  assert.ok(
    index("Materialize bundled Worker secrets") <
      index("Upload or deploy Worker version"),
  );
  const checkout = steps[index("Checkout central environment tools")];
  assert.match(checkout.with.ref, /^[0-9a-f]{40}$/);
  assert.equal(checkout.with["persist-credentials"], false);
});

test("authenticated probes receive only a late scoped file and always remove it", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const steps = workflow.jobs.version.steps;
  const index = (name) => steps.findIndex((step) => step.name === name);
  const collect = steps[index("Collect verification secrets")];
  assert.ok(
    index("Upload or deploy Worker version") <
      index("Collect verification secrets"),
  );
  assert.ok(
    index("Remove Worker secrets file") < index("Collect verification secrets"),
  );
  assert.match(collect.if, /inputs.operation == 'deploy'/);
  assert.match(collect.if, /steps.wrangler.outcome == 'success'/);
  assert.match(collect.if, /verificationSecrets\[0\] != null/);
  const probe = steps[index("Verify deployment with scoped secrets")];
  assert.deepEqual(Object.keys(probe.env), [
    "WORKER_VERIFICATION_SECRETS_FILE",
  ]);
  assert.match(probe.if, /verification-secrets.outcome == 'success'/);
  assert.match(
    steps[index("Verify deployment")].if,
    /verificationSecrets\[0\] == null/,
  );
  const cleanup = steps[index("Remove verification secrets file")];
  assert.equal(cleanup.if, "always()");
  assert.ok(
    index("Verify deployment with scoped secrets") <
      index("Remove verification secrets file"),
  );
});

test("Phala setup rejects automatic events and feature branches before policy or credentials", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const validate = workflow.jobs.validate.steps.find(
    (step) => step.name === "Validate operation",
  );
  for (const [operation, event, ref, expected] of [
    ["deploy", "push", "refs/heads/main", 0],
    ["update", "workflow_dispatch", "refs/heads/main", 0],
    ["setup", "workflow_dispatch", "refs/heads/main", 0],
    ["setup", "push", "refs/heads/main", 1],
    ["setup", "workflow_dispatch", "refs/heads/feature", 1],
    ["setup", "pull_request_target", "refs/heads/main", 1],
    ["unknown", "workflow_dispatch", "refs/heads/main", 1],
  ]) {
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", validate.run], {
      encoding: "utf8",
      env: {
        ...process.env,
        PHALA_OPERATION: operation,
        GITHUB_EVENT_NAME: event,
        GITHUB_REF: ref,
        DEFAULT_BRANCH: "main",
      },
    });
    assert.equal(
      result.status,
      expected,
      `${operation}/${event}/${ref}: ${result.stderr}`,
    );
  }
  const steps = workflow.jobs.deploy.steps;
  const preflight = steps.findIndex(
    (step) => step.name === "Validate initial setup before image publication",
  );
  const build = steps.findIndex((step) => step.name === "Build and push image");
  assert(preflight > 0 && preflight < build);
  const move = steps.findIndex(
    (step) =>
      step.name === "Move setup tooling outside the image build context",
  );
  assert(move > 0 && move < preflight);
  assert.match(steps[move].run, /mv .burnt-phala-tools/);
  assert.equal(
    steps.find((step) => step.name === "Checkout central setup tools").with[
      "persist-credentials"
    ],
    false,
  );
  assert.match(steps[preflight].run, /RUNNER_TEMP/);
  const create = steps.find(
    (step) => step.name === "Apply explicit Phala operation",
  );
  assert.equal(create.if, "inputs.operation != 'deploy'");
  assert.equal(
    steps.find((step) => step.name === "Deploy CVM").if,
    "inputs.operation == 'deploy'",
  );
  const upload = steps.find(
    (step) =>
      step.name === "Preserve public setup identity on success or failure",
  );
  assert.match(upload.if, /always\(\).*deploy/);
  assert.equal(upload.with.path, "${{ runner.temp }}/phala-setup.json");
  assert.equal(steps.at(-1).if, "${{ always() }}");
  assert.match(steps.at(-1).run, /rm -f.*phala-api-key.*phala.env/);
});

test("explicit Phala operations resolve bundles centrally and expose public acceptance metadata", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const steps = workflow.jobs.deploy.steps;
  const collect = steps.find(
    (s) =>
      s.name === "Collect deployment credentials and runtime configuration",
  );
  assert.match(collect.run, /resolveTargetConfiguration/);
  assert.match(collect.run, /phala-target.json/);
  assert.match(
    workflow.on.workflow_call.outputs["app-id"].value,
    /jobs.deploy.outputs/,
  );
  assert.match(
    workflow.on.workflow_call.outputs["compose-hash"].value,
    /jobs.deploy.outputs/,
  );
  const build = steps.find((s) => s.name === "Build and push image");
  assert.equal(
    build.with["build-args"],
    "${{ inputs.operation != 'deploy' && format('GIT_SHA={0}', github.sha) || '' }}",
  );
  assert.equal(
    build.with.provenance,
    "${{ inputs.operation != 'deploy' && 'mode=max' || '' }}",
  );
});

test("measured public configuration is substituted without rejecting environment key names", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "phala-measured-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const render = workflow.jobs.deploy.steps.find(
    (s) => s.name === "Render the compose file",
  );
  const compose = path.join(root, "compose.yaml");
  fs.writeFileSync(
    compose,
    'services:\n  app:\n    image: ${APP_IMAGE}\n    environment:\n      METRICS_URL: "${METRICS_URL:?required}"\n',
  );
  fs.writeFileSync(
    path.join(root, "phala-target.json"),
    JSON.stringify({
      publicValues: { METRICS_URL: "https://metrics.example" },
    }),
  );
  const child = spawnSync("bash", ["-euo", "pipefail", "-c", render.run], {
    encoding: "utf8",
    env: {
      ...process.env,
      RUNNER_TEMP: root,
      WORKING_DIRECTORY: root,
      COMPOSE_FILE: compose,
      IMAGE_VARIABLE: "APP_IMAGE",
      IMAGE_REPOSITORY: "ghcr.io/example/service/app",
      IMAGE_DIGEST: `sha256:${"a".repeat(64)}`,
      GITHUB_OUTPUT: path.join(root, "outputs"),
    },
  });
  assert.equal(child.status, 0, child.stderr);
  const result = fs.readFileSync(path.join(root, "phala-compose.yaml"), "utf8");
  assert(result.includes('METRICS_URL: "https://metrics.example"'));
  assert(!result.includes("${METRICS_URL"));
});

test("Phala reseal is an operation of the one Phala flow, manual and policy-gated", () => {
  assert.ok(!fs.existsSync(`${directory}/phala-reseal.yml`));
  const source = fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8");
  const workflow = parse(source);
  const validate = workflow.jobs.validate.steps.find(
    (step) => step.name === "Validate operation",
  );
  assert.match(validate.run, /setup\|update\|reseal\)/);
  assert.match(
    validate.run,
    /requires a manual run from the caller's default branch/,
  );
  assert.match(
    validate.run,
    /operation must be deploy, update, setup or reseal/,
  );
  assert.equal(workflow.jobs.reseal.needs, "policy");
  assert.equal(workflow.jobs.reseal.if, "inputs.operation == 'reseal'");
  assert.equal(workflow.jobs.deploy.if, "inputs.operation != 'reseal'");
  assert.equal(workflow.jobs.quality.if, "inputs.operation != 'reseal'");
  assert.match(
    workflow.jobs.reseal.environment.name,
    /targets\[inputs\.target\]\.githubEnvironment/,
  );
  for (const output of ["app-id", "deployment-url"])
    assert.equal(
      workflow.on.workflow_call.outputs[output].value,
      `\${{ jobs.deploy.outputs.${output} || jobs.reseal.outputs.${output} }}`,
    );
});

test("Phala reseal shares the deploy's per-CVM queue and never cancels", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  assert.equal(
    workflow.jobs.reseal.concurrency.group,
    workflow.jobs.deploy.concurrency.group,
  );
  assert.equal(workflow.jobs.reseal.concurrency["cancel-in-progress"], false);
});

test("Phala reseal builds nothing and runs only the pinned central tool", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const job = workflow.jobs.reseal;
  const source = JSON.stringify(job);
  assert.doesNotMatch(source, /build-push-action|docker\/login-action|npx /);
  assert.equal(job.permissions, undefined);
  const tools = job.steps.find(
    (step) => step.with?.path === ".burnt-phala-tools",
  );
  assert.match(tools.with.ref, /^[0-9a-f]{40}$/);
  assert.equal(tools.with["persist-credentials"], false);
  const run = job.steps.find((step) => step.id === "reseal");
  assert.equal(run.run, "node .burnt-phala-tools/scripts/phala-reseal-cli.mjs");
  assert.match(run.env.ALL_SECRETS, /toJSON\(secrets\)/);
});

test("Phala reseal health checks fail closed", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const health = workflow.jobs.reseal.steps.find(
    (step) => step.name === "Verify health",
  );
  assert.match(
    health.env.DEPLOYMENT_URL,
    /steps\.reseal\.outputs\.deployment-url/,
  );
  assert.match(health.run, /curl --fail/);
  assert.match(health.run, /exit 1$/m);
});

test("Phala deploys a prebuilt image only by an explicit, pullable digest", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  assert.equal(workflow.on.workflow_call.inputs["image-digest"].default, "");
  const steps = workflow.jobs.deploy.steps;
  const resolve = steps.find((step) => step.id === "image");
  assert.match(resolve.env.IMAGE_REPOSITORY, /image\.repository/);
  assert.match(resolve.run, /\^sha256:\[0-9a-f\]\{64\}\$/);
  assert.match(
    resolve.run,
    /image-digest applies only to a policy whose image\.repository/,
  );
  for (const name of [
    "Setup Docker Buildx",
    "Login to GHCR for push",
    "Build and push image",
  ])
    assert.equal(
      steps.find((step) => step.name === name).if,
      "steps.image.outputs.prebuilt != 'true'",
      name,
    );
  const verify = steps.find(
    (step) => step.name === "Verify the prebuilt image",
  );
  assert.equal(verify.if, "steps.image.outputs.prebuilt == 'true'");
  assert.match(verify.run, /proveRegistryAccess/);
  assert.match(verify.env.REGISTRY_PASSWORD_NAME, /registryPasswordSecret/);
  const verifyIndex = steps.indexOf(verify);
  for (const name of [
    "Render the compose file",
    "Deploy CVM",
    "Apply explicit Phala operation",
  ])
    assert.ok(
      steps.findIndex((step) => step.name === name) > verifyIndex,
      name,
    );
  const consumers = steps.filter((step) =>
    step.env?.IMAGE_DIGEST?.includes("steps.build"),
  );
  assert.deepEqual(
    consumers.map((step) => step.name),
    ["Render the compose file", "Apply explicit Phala operation"],
  );
  for (const step of consumers)
    assert.equal(
      step.env.IMAGE_DIGEST,
      "${{ steps.build.outputs.digest || steps.image.outputs.digest }}",
      step.name,
    );
});

test("Cloudflare reads a 1Password item into the bundle path and always removes it", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/cloudflare-version.yml`, "utf8"),
  );
  const steps = Object.values(workflow.jobs)[0].steps;
  const index = (name) => steps.findIndex((step) => step.name === name);
  const install = steps[index("Install 1Password CLI")];
  const load = steps[index("Load runtime configuration from 1Password")];
  for (const step of [install, load])
    assert.equal(
      step.if,
      "fromJSON(inputs.deployment-policy).configurationSource == '1password'",
    );
  assert.match(install.uses, /^1password\/install-cli-action@[0-9a-f]{40}$/);
  assert.match(install.with.version, /^\d+\.\d+\.\d+$/);
  assert.equal(load.run, "node .burnt-workflows/scripts/onepassword-cli.mjs");
  assert.match(
    load.env.OP_SERVICE_ACCOUNT_TOKEN,
    /secrets\[fromJSON\(inputs\.deployment-policy\)\.onePasswordTokenSecret\]/,
  );
  assert.match(
    load.env.CONFIGURATION_ITEM,
    /targets\[inputs\.target\]\.configurationItem/,
  );
  assert.match(load.env.SECRET_NAMES, /workerSecrets/);
  assert.match(load.env.VARIABLE_NAMES, /workerVariables/);
  assert.equal(load.env.OUTPUT_FILE, "${{ runner.temp }}/environment.json");
  // The item loads before anything reads runtime values or builds.
  for (const name of [
    "Materialize public Worker variables",
    "Build",
    "Materialize bundled Worker secrets",
    "Collect verification secrets",
  ]) {
    assert.ok(
      index(name) > index("Load runtime configuration from 1Password"),
      name,
    );
  }
  for (const name of [
    "Materialize public Worker variables",
    "Materialize bundled Worker secrets",
    "Collect verification secrets",
  ])
    assert.equal(
      steps[index(name)].env.ENVIRONMENT_JSON_FILE,
      "${{ runner.temp }}/environment.json",
      name,
    );
  // A policy JSON from an older validator has no configurationSource; it must
  // still take the individual-secrets path.
  assert.match(
    steps.find((step) => step.id === "worker-secrets").if,
    /configurationSource != '1password' && fromJSON\(inputs\.deployment-policy\)\.environmentSecret == ''/,
  );
  const cleanup = steps[index("Remove 1Password runtime configuration")];
  assert.equal(cleanup.if, "always()");
  assert.equal(cleanup.run, 'rm -f "$RUNNER_TEMP/environment.json"');
  assert.equal(
    index("Remove 1Password runtime configuration"),
    steps.length - 2,
  );
});

test("Phala deploy and reseal read a 1Password item only when policy names its token", () => {
  const workflow = parse(
    fs.readFileSync(`${directory}/phala-deploy.yml`, "utf8"),
  );
  const token =
    "fromJSON(needs.policy.outputs.phala).credentials.onePasswordTokenSecret";
  for (const job of ["deploy", "reseal"]) {
    const steps = workflow.jobs[job].steps;
    const index = (name) => steps.findIndex((step) => step.name === name);
    const install = steps[index("Install 1Password CLI")];
    const load = steps[index("Load runtime configuration from 1Password")];
    for (const step of [install, load])
      assert.equal(step.if, `${token} != null`, job);
    assert.match(install.uses, /^1password\/install-cli-action@[0-9a-f]{40}$/);
    assert.match(load.run, /onepassword-cli\.mjs"?$/);
    assert.match(load.env.OP_SERVICE_ACCOUNT_TOKEN, /onePasswordTokenSecret\]/);
    assert.match(
      load.env.CONFIGURATION_ITEM,
      /targets\[inputs\.target\]\.configurationItem/,
    );
    assert.match(load.env.SECRET_NAMES, /runtimeSecrets/);
    assert.match(load.env.VARIABLE_NAMES, /runtimeVariables/);
    assert.equal(load.env.OUTPUT_FILE, "${{ runner.temp }}/phala-runtime.json");
    const consumer =
      job === "deploy"
        ? "Collect deployment credentials and runtime configuration"
        : "Reseal and restart the CVM";
    assert.ok(
      index(consumer) > index("Load runtime configuration from 1Password"),
      job,
    );
    const cleanup = steps.filter(
      (step) =>
        step.if === "${{ always() }}" &&
        /phala-runtime\.json/.test(step.run ?? ""),
    );
    assert.equal(cleanup.length, 1, job);
  }
  const collect = workflow.jobs.deploy.steps.find(
    (step) =>
      step.name === "Collect deployment credentials and runtime configuration",
  );
  assert.match(collect.run, /phala-runtime\.json/);
  assert.match(collect.run, /fs\.rmSync\(itemFile/);
  // The configuration tools leave the build context before the image builds.
  const steps = workflow.jobs.deploy.steps;
  const index = (name) => steps.findIndex((step) => step.name === name);
  assert.ok(
    index("Move configuration tooling outside the image build context") <
      index("Build and push image"),
  );
  assert.equal(
    workflow.jobs.reseal.steps.find((step) => step.id === "reseal").env
      .RUNTIME_CONFIGURATION_FILE,
    "${{ runner.temp }}/phala-runtime.json",
  );
});

test("validator distribution publishes only from policy, behind an environment, with the credential in the last step", () => {
  const source = fs.readFileSync(`${directory}/validator-dist.yml`, "utf8");
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.jobs), ["policy", "publish"]);
  assert.equal(workflow.permissions.contents, "read");
  assert.equal(workflow.jobs.publish.needs, "policy");
  assert.match(
    workflow.jobs.publish.environment.name,
    /fromJSON\(needs\.policy\.outputs\.plan\)\.githubEnvironment/,
  );
  assert.equal(workflow.jobs.publish.concurrency["cancel-in-progress"], false);
  assert.equal(workflow.on.workflow_call.inputs.operation.default, "publish");
  assert.match(source, /operation must be publish/);

  // The one place a secret appears is the final step, selected by policy name.
  const secretRefs = source.match(/secrets[.[][^\n]*/g) ?? [];
  assert.equal(secretRefs.length, 1, secretRefs.join("\n"));
  const steps = workflow.jobs.publish.steps;
  const last = steps.at(-1);
  assert.match(
    last.env.DIST_ADMIN_TOKEN,
    /secrets\[fromJSON\(needs\.policy\.outputs\.plan\)\.adminTokenSecret\]/,
  );
  assert.match(last.run, /validator-dist\.bundle\.mjs publish/);
  for (const step of steps.slice(0, -1))
    assert.doesNotMatch(JSON.stringify(step), /secrets/);

  // Both jobs run the same pinned central tools and never persist credentials.
  const tools = [workflow.jobs.policy, workflow.jobs.publish].map((job) =>
    job.steps.find((s) => s.with?.repository === "burnt-labs/github-workflows"),
  );
  assert.equal(tools[0].with.ref, tools[1].with.ref);
  // A policy may live outside .github, so the caller checkout is not sparse.
  assert.doesNotMatch(source, /sparse-checkout/);
  assert.match(tools[0].with.ref, /^[0-9a-f]{40}$/);
  for (const step of [...workflow.jobs.policy.steps, ...steps].filter((s) =>
    s.uses?.startsWith("actions/checkout"),
  ))
    assert.equal(step.with["persist-credentials"], false);

  // The credential never reaches a dependency install or a consumer command.
  assert.doesNotMatch(source, /npm |pnpm |yarn /);
});

test("Terraform requires the approval before the commit and before credentials", () => {
  const source = fs.readFileSync(`${directory}/terraform.yml`, "utf8");
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.jobs), ["policy", "plan", "apply"]);
  const read = { contents: "read", "pull-requests": "read" };
  assert.deepEqual(workflow.permissions, read);
  const { policy, plan, apply } = workflow.jobs;

  assert.equal(workflow.on.workflow_call.secrets, undefined);
  assert.doesNotMatch(source, /secrets[.[]/);
  assert.doesNotMatch(
    source,
    /terragrunt (?:destroy|import|state)|auto-approve/,
  );
  assert.equal(policy.permissions, undefined);
  assert.equal(plan.if, "inputs.operation == 'plan'");
  assert.equal(apply.if, "inputs.operation == 'apply'");
  for (const job of [plan, apply]) {
    assert.equal(job.needs, "policy");
    assert.deepEqual(job.permissions, { ...read, "id-token": "write" });
  }

  const tool = "node tools/scripts/terraform.bundle.mjs approval";
  const indexes = (job, match) =>
    job.steps.flatMap((step, index) => (match(step) ? [index] : []));
  const commit = "${{ env.SOURCE_COMMIT }}";
  assert.equal(
    workflow.env.SOURCE_COMMIT,
    "${{ github.event.pull_request.head.sha || github.sha }}",
  );
  assert.equal(
    workflow.env.SOURCE_TRIGGERING_ACTOR,
    "${{ github.triggering_actor }}",
  );
  for (const job of [policy, plan, apply]) {
    // No step is optional, so a refusal ends the job.
    assert.ok(
      job.steps.every((step) => !step.if && !step["continue-on-error"]),
    );
    // The pinned tools come first, then the approval, then the commit itself.
    const [tools, first] = job.steps;
    assert.equal(tools.with.repository, "burnt-labs/github-workflows");
    assert.match(tools.with.ref, /^[0-9a-f]{40}$/);
    assert.equal(tools.with.path, "tools");
    assert.equal(first.run, tool);
    const checkouts = indexes(job, (s) =>
      s.uses?.startsWith("actions/checkout"),
    );
    assert.deepEqual(checkouts, [0, 2]);
    assert.equal(job.steps[2].with.ref, commit);
    assert.equal(job.steps[2].with.path, "source");
    for (const at of checkouts)
      assert.equal(job.steps[at].with["persist-credentials"], false);
    // Only the approval gets the token.
    const approvals = indexes(job, (s) => s.run === tool);
    assert.deepEqual(
      indexes(job, (s) => JSON.stringify(s).includes("github.token")),
      approvals,
    );
    const credentials = indexes(job, (s) =>
      s.uses?.startsWith("aws-actions/configure-aws-credentials"),
    );
    if (job === policy) {
      assert.deepEqual(credentials, []);
      continue;
    }
    // Asked again right before credentials, and nothing runs Terragrunt sooner.
    assert.equal(credentials.length, 1);
    assert.deepEqual(approvals, [1, credentials[0] - 1]);
    const runs = indexes(job, (s) => /^ *terragrunt /m.test(s.run ?? ""));
    assert.ok(runs.length > 0 && runs.every((at) => at > credentials[0]));
    // Terraform's output quotes the plan, so it stays in a file.
    for (const at of runs) {
      assert.match(job.steps[at].run, /\} > "\$log" 2>&1; then/);
      assert.match(job.steps[at].run, /terraform\.bundle\.mjs" failure/);
    }
  }
  assert.equal(
    new Set([policy, plan, apply].map((job) => job.steps[0].with.ref)).size,
    1,
  );

  // The plan can neither lock nor apply.
  assert.doesNotMatch(JSON.stringify(plan), /terragrunt apply/);
  assert.equal(plan.environment, undefined);

  // The apply is bound to its environment, takes the lock, compares the plan it
  // just made, and applies that file.
  assert.match(apply.environment.name, /outputs\.github-environment/);
  assert.equal(apply.concurrency["cancel-in-progress"], false);
  const names = apply.steps.map((step) => step.name);
  const order = [
    "Assume the apply role",
    "Plan",
    "Refuse anything but the reviewed plan",
    "Apply the reviewed plan",
  ].map((name) => names.indexOf(name));
  assert.ok(
    order.every((at, i) => at > (order[i - 1] ?? -1)),
    order.join(),
  );
  assert.doesNotMatch(apply.steps[order[1]].run, /-lock=false/);
  assert.match(
    apply.steps[order[3]].run,
    /terragrunt apply .*"\$RUNNER_TEMP\/tfplan"$/m,
  );
});
