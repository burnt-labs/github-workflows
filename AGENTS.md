# Agent Guidance

This repository holds the organization's required quality workflow and the
reusable deployment and publishing workflows. Consumer repositories contribute
policy files and thin trigger workflows; everything else lives here.

## The shape

Two layers, hard boundary between them.

**This repository is the platform layer.** It owns all logic, all
conditionals, and all credential handling. Nothing outside it touches a
secret, an OIDC token, or a publish/deploy decision. It is operated with
batched releases, Dependabot advancing consumer pins, and a capped policy
schema.

**A consumer repository is a declaration layer.** Its `.github` contains
exactly two kinds of things, and no logic in either:

- **Policy files** — every repository-specific fact, commented JSONC,
  schema-validated here. Configuration goes in policy, never inline in a
  workflow.
- **Trigger files** — thin callers of roughly ten lines with no `if:`
  conditions. Each file exists only because GitHub attaches something
  per-file that the flows need separated: trigger filters, a permissions
  grant, a required-check identity, or a concurrency namespace. A file that
  does not carry one of those should not exist; a single multiplexed "ci.yml"
  is rejected because it must union every path's permissions onto every
  event and replaces declarative `on:` filters with runs that no-op.
  Repo-shaped odd jobs (a contract conformance check, a monitor) stay in the
  consumer repository — they are not platform material.

Routing rules, applied in order:

1. A repository publishing **one** npm package uses the tag-derived flow
   (`npm-main.yml` / `npm-release.yml`). **Two or more** interdependent
   packages use `npm-changesets.yml`. See "Two npm flow shapes" below for
   why the line is hard.
2. The npm caller's filename is load-bearing: npmjs.com binds each package's
   trusted publisher to one workflow file, so every publish must run from
   that file. Under the tag flow that forces one file with two triggers; the
   Changesets flow needs only a push trigger.
3. A repository the standard cannot serve yet runs **sanctioned bespoke**
   workflows: an in-repo flow whose header documents exactly which gaps keep
   it off the standard, revisited when the standard grows. Silent divergence
   is the failure mode; the gap list is what distinguishes an outlier from
   drift.
4. The policy schema grows only for needs two or more repositories share.
   A knob wanted by exactly one repository means that repository stays
   bespoke for that piece instead.

## Invariants

These are not preferences. Changes that break them will be rejected.

- Keep every commit signed.
- Workflows must never run `git commit` or `git push`, and the tag-derived
  flows never write versions back to a repository. `npm-changesets.yml` creates
  release tags and GitHub releases through the GitHub API, and nothing else.
- Workflows never open pull requests. The organization does not let Actions
  create them, and one opened with the job token starts no CI. A version bump
  that has to be committed arrives as an ordinary signed pull request.
- Reusable deployment jobs must use the caller repository's actual target
  environment. Do not introduce `preview` or `preview-*` environments.
- Candidate and release are semantic roles, mapped by repository policy.
- Require lint, formatting, type-check, tests, coverage, and build as
  independent quality gates. The formatting gate is a gate, not a tool. A Node
  repository fills it with Prettier and a Rust one with rustfmt. Substituting
  the formatter your language actually uses is expected; dropping the gate, or
  folding it into lint, is not.
- Run every direct job on Ubicloud. Use `ubicloud-standard-2` for lightweight
  policy, metadata, and release orchestration jobs; `ubicloud-standard-4` for
  jobs that install, test, build, package, or publish consumer application code;
  and `ubicloud-standard-8` for container builds. The one exception is the
  publish job in `npm-changesets.yml`: npm accepts provenance only from
  GitHub-hosted runners, so it uses the `github-linux` runner group.
- Pin every `uses:` reference to a full commit SHA with a trailing version
  comment. Dependabot advances the pins.
- Pin the npm CLI in every job that runs a consumer's `install`, and never
  accept an npm token anywhere.
- Cut a release for any change consumers should pick up. Consumers pin by SHA
  and Dependabot resolves the version from the trailing comment, so an
  unreleased change on `main` cannot reach them.
- Store repository-specific configuration in JSONC policy files.
- Open pull requests as drafts.

## One flow per platform

Every repository on a platform goes through that platform's one entry flow
here. Do not undo this, and do not route around it. Phala consumers and their
migration status are in `.agents/plans/phala-single-flow.md`:

- **A new need is a new operation of the existing flow, never a new workflow
  file.** A second shared workflow for one task only moves a bespoke file into
  this repository. Phala has one flow, `phala-deploy.yml`, whose `operation`
  input deploys, sets up, updates and reseals; the next Phala task becomes
  another operation there.
- **A consumer repository holds policy and one thin caller per platform**, no
  deploy scripts, no CLI calls, no inline credential handling. The caller passes
  `operation` through as a choice so one file covers every operation.
- **Never add or extend a repository-local deploy path, even to unblock an
  outage.** Close the gap here and have the caller use it. A repository still on
  a bespoke flow is migration debt: move it onto the shared flow; never copy its
  bespoke pattern into another repository or reintroduce one that was removed.
- **Runtime configuration comes from a 1Password item per target**, one
  custom field per name ("Runtime configuration from 1Password"). Do not add
  JSON-string bundles (`environmentSecret`, Phala `configuration`) or new
  per-name GitHub secrets for runtime values; move callers to an item.
- **Repo-shaped follow-ups** (acceptance checks, measurement pull requests,
  writing a URL into another service) stay in the consumer as downstream jobs
  fed by the flow's outputs. They never re-implement build, deploy or sealing.

## The flows

Fourteen workflows. Twelve are entry points; two are internal.

| Workflow                 | Called by                   | Purpose                                           |
| ------------------------ | --------------------------- | ------------------------------------------------- |
| `required-quality.yml`   | org ruleset, and every flow | Validate policies, run the quality gates          |
| `cloudflare-pr.yml`      | consumer, on `pull_request` | Validate policies, run the quality gates          |
| `cloudflare-main.yml`    | consumer, on push to main   | Quality, candidate deploy, release drafts         |
| `cloudflare-release.yml` | consumer, on `release`      | Preview or deploy the release target              |
| `npm-pr.yml`             | consumer, on `pull_request` | Quality, package dry run                          |
| `npm-main.yml`           | consumer, on push to main   | Publish the candidate dist-tag, release drafts    |
| `npm-release.yml`        | consumer, on `release`      | Publish the release dist-tag                      |
| `npm-changesets.yml`     | consumer, on push to main   | Publish a Changesets workspace's new versions     |
| `phala-deploy.yml`       | consumer                    | Deploy, set up, update or reseal a Phala CVM      |
| `modal-deploy.yml`       | consumer                    | Deploy a reviewed Modal target and existing image |
| `validator-dist.yml`     | consumer                    | Publish built binaries to the validator service   |
| `terraform.yml`          | consumer                    | Plan a Terragrunt stack, apply a reviewed plan    |
| `cloudflare-version.yml` | internal                    | One `wrangler versions upload` or `deploy`        |
| `npm-publish.yml`        | internal                    | One `npm publish` via OIDC trusted publishing     |

Consumers never call `cloudflare-version.yml` or `npm-publish.yml` directly.

## Policy files

A consumer must have `.github/quality-policy.jsonc`. It additionally needs
`.github/deployment-policy.jsonc` for Cloudflare flows and
`.github/npm-policy.jsonc` for npm flows, or `.github/phala-policy.jsonc` for
Phala flows. All are validated by
`scripts/policy.mjs`; an invalid policy fails the run before anything executes.
Reusable workflow callers may select alternate repository-relative `.jsonc`
paths through the `quality-policy-path` and product-specific policy-path inputs.
This is intended for monorepos; omitted inputs retain the root paths above.

### dist-policy.jsonc

Validator distribution goes through `validator-dist.yml`; the schema, the
credential boundary and what `publish` verifies are in
[docs/validator-dist.md](docs/validator-dist.md). A caller names the repository,
tag pattern, GitHub Environment (the approval gate), the secret holding the admin
token, and the files to package. A new need on this platform is a new operation
of that flow.

### terraform-policy.jsonc

Terragrunt stacks go through `terraform.yml`; the schema, the approval gate and
the limits of both AWS roles are in [docs/terraform.md](docs/terraform.md). The
flow declares no secrets. No job checks out a commit or takes AWS credentials
until a named approver has approved exactly that commit, and every attempt checks
again. The summary shows only the resources the policy lists. An apply is a manual
run by an approver, and it applies only the plan whose fingerprint they reviewed.

### modal-policy.jsonc

Modal deploys existing images through `modal-deploy.yml`; its independently
validated capped JSONC contract and rollout are in [docs/modal.md](docs/modal.md).
The platform owns credentials and decisions; target public variable maps keep
application-specific names declarative. Arbitrary target keys preserve legacy
apps alongside candidate/release roles without renaming real environments.
This provider entrypoint is explicitly requested even though only one Modal
consumer is currently inventoried; do not use it to justify unrelated schema
knobs. It requires genuine shared quality, accepts only reviewed default-branch
ancestry on push/dispatch, and exposes Modal credentials only to the final deploy
import. No consumer rollout or release is implied. Rebuild `modal.bundle.mjs`
with `pnpm build` and advance the new workflow's tool pins in a separate signed
commit before releasing.

### phala-policy.jsonc

Phala deployment follows the same semantic candidate/release boundary without
inventing infrastructure environments. Each role names its actual GitHub
Environment and CVM. The policy also owns the Docker build paths, compose file,
health endpoint, deployment credential names, and exact runtime configuration
allowlists. It contains no application-specific names or downstream workflow
orchestration.

```jsonc
{
  "schemaVersion": 1,
  "workingDirectory": ".",
  "composeFile": "service/docker-compose.phala.yaml",
  "healthcheckPath": "/health",
  "image": {
    "registry": "ghcr.io",
    "context": "service",
    "dockerfile": "service/Dockerfile",
    "name": "service",
    "composeVariable": "APP_IMAGE",
    "registryUsername": "registry-user",
  },
  "credentials": {
    "phalaApiKeySecret": "PHALA_CLOUD_API_KEY",
    "registryPasswordSecret": "REGISTRY_PASSWORD",
  },
  "runtimeSecrets": ["SERVICE_API_KEY"],
  "runtimeVariables": ["LOG_LEVEL"],
  "targets": {
    "candidate": {
      "githubEnvironment": "staging",
      "cvmName": "service-staging",
    },
    "release": {
      "githubEnvironment": "production",
      "cvmName": "service-production",
    },
  },
}
```

The image is always tagged with the deploying commit SHA and pushed to GHCR.
The Actions job token pushes it.

An image built elsewhere (a Nix or release pipeline of its own) is deployed
instead of built: policy names `image.repository` (`ghcr.io/<owner>/<image>`)
and drops `context`, `dockerfile` and `name`, and the caller passes the
`image-digest` input (`sha256:<64 hex>`). The flow then builds nothing, proves
the registry login pulls that exact digest, and renders it into the compose
exactly as it renders a built one. A digest without `image.repository`, or the
reverse, fails before anything is deployed.

`image.composeVariable` is expanded into the compose file before the deploy,
not delivered to the CVM as an environment variable. dstack hashes the compose
text it receives, and that hash is the only part of the attested identity that
says anything about the application — the platform measurement covers the base
dstack OS image. Left as a variable, the compose hash is stable across deploys
and binds the topology while the image arrives outside anything measured, so an
overwritten tag would run different bytes under an unchanged attested identity.
Expanded, and expanded _by digest_ rather than by the commit tag, the hash names
the exact bytes running. The consequence is intended: the compose hash changes
on every deploy, so a relying party's allowlist is re-pinned per deploy. That is
what pinning means.

A compose file may write the placeholder as `${VAR}` or `${VAR:?message}`.
`${VAR:-fallback}` is rejected on purpose: a default image reference is one a
deploy could silently fall back to, which is the opposite of what an attested
compose identity is for. A compose file that does not reference the variable in
an accepted form fails the deploy, as does one where the name survives
substitution. The secret named by
`credentials.registryPasswordSecret` is a separate durable read-package
credential sealed into the CVM for future pulls. Never substitute the ephemeral
job token for that credential.

Callers pass `secrets: inherit`. The workflow selects only the names declared by
`credentials` and `runtimeSecrets`; it never forwards the whole secrets context
to Phala. `runtimeVariables` selects from the target GitHub Environment's vars.
Missing declared values fail before build or deploy. Credential names, dstack
registry variables, and `image.composeVariable` are reserved and cannot also be
runtime configuration.

A target may add `publicUrl`, a bare `https://` origin. The health check and
the returned `deployment-url` use it instead of the URL Phala reports. It exists
for services that terminate TLS inside the CVM (dstack-ingress with TLS
passthrough): Phala reports a gateway-terminated URL those services do not
answer on.

The deploy looks the target's CVM up by exact name and updates it by id. Only
the candidate is created when no CVM has that name. **The release CVM is never
created by this workflow**: a miss fails the deploy. A release CVM's identity
lives outside this flow (DNS naming its app id, relying-party allowlists naming
its measurements), so a CVM deleted or renamed between a caller's checks and
the deploy must not come back as a new instance that nothing points at while
the run reports success. Provision the release CVM by hand once, before its
first release deploy; this is unconditional rather than a policy knob.

The workflow returns `deployment-url` and does not mutate GitHub variables or
dispatch another workflow. Application-specific URL propagation belongs in a
caller job that consumes this output.

### quality-policy.jsonc

```jsonc
{
  "schemaVersion": 1, // must be 1
  "workingDirectory": ".", // where the commands run
  // "node" (default) or "rust". Selects what the quality job installs before
  // the commands run, and nothing else. Omit it and the job behaves exactly as
  // it always has.
  "toolchain": "node",
  "commands": {
    // All seven are required and run as independent, separately-reported steps.
    "install": "pnpm install --frozen-lockfile",
    "lint": "pnpm lint",
    "prettier": "pnpm format:check",
    "typeCheck": "pnpm type-check",
    "test": "pnpm test",
    "coverage": "pnpm test:coverage",
    "build": "pnpm build",
    // Optional eighth command, runs last. For repository-specific gates that do
    // not fit the seven: dependency compatibility matrices, generated-artifact
    // drift, schema checks. Omit the key and the step is skipped.
    "validate": "pnpm validate:deps",
  },
  // Integers 0-100. The repository's own coverage command must enforce these;
  // the central workflow does not impose a percentage or cross-check the two.
  "coverageThresholds": { "lines": 80, "functions": 80, "branches": 80 },
}
```

**Toolchains.** `node` sets up Node, enables Corepack, and pins the npm CLI.
`rust` installs the toolchain the consumer's own `rust-toolchain.toml` pins,
adds clippy and rustfmt, and skips all three Node steps — the npm pin
especially, whose PATH assertion would fail a job that has no npm to shadow.
The set is closed and validated: a repository cannot name a toolchain the
platform does not prepare, and `scripts/policy.mjs` normalizes the absent key
to `"node"` rather than letting a null reach an `if:`, where it would cast to
the same 0 as false and select neither branch.

Two things deliberately stay with the consumer. The action is given no
`toolchain` input, so the version comes from the file its contributors already
read rather than from a string here. And `build-warnings` is set empty, because
the action otherwise exports `CARGO_BUILD_WARNINGS=deny` and makes warning
strictness a platform decision; `-D warnings` belongs in the consumer's own
lint command, where it is visible in the policy.

Cargo dependencies are not cached. A cache keyed by this repository's jobs
across every consumer is its own design question, and a wrong answer is a
correctness problem, not a slow build.

### deployment-policy.jsonc

```jsonc
{
  "schemaVersion": 1,
  "topology": "chain", // "standard", "chain", or "single"
  "promotionMode": "manual", // "manual" or "automatic"
  "packageManager": "pnpm", // "npm", "pnpm", or "yarn"
  "workingDirectory": ".", // passed to wrangler-action
  "versionFile": "package.json", // seeds versioning when no release tags exist
  // Optional lowercase slug. Namespaces release tags in a monorepo, for example
  // "web" produces "web-v1.2.3". Omit for the existing "v1.2.3" format.
  "releasePrefix": "web",
  // Optional. GitHub Environment secret names published as Worker secrets
  // before each deploy. See "Worker secrets" below.
  "workerSecrets": ["STYTCH_SECRET"],
  // Optional. D1 databases whose migrations apply before each deploy. See
  // "D1 migrations" below.
  "d1Migrations": ["DEVTOOL_DB"],
  // Optional, defaults to true. See "Where the release target is previewed".
  "previewReleaseOnMain": false,
  "targets": {
    "candidate": {
      "wranglerEnv": "testnet",
      "githubEnvironment": "testnet",
      "url": "https://aa-api.testnet.example.com",
    },
    "release": {
      "wranglerEnv": "mainnet",
      "githubEnvironment": "mainnet",
      "url": "https://aa-api.mainnet.example.com",
    },
  },
}
```

Topology fixes the GitHub Environment names for `standard` and `chain`. `standard`
maps candidate to `staging` and release to `production`; `chain` maps them to
`testnet` and `mainnet`.
`wranglerEnv` is an explicit lowercase slug and may differ from the GitHub
Environment, for existing versioned services such as `staging-v2`/`live-v2`.
Candidate and release must use distinct Wrangler environments. GitHub
Environments may never be `preview` or start with `preview-`.

Container Workers declare `"containers": true` to build on
`ubicloud-standard-8`; other Workers retain `ubicloud-standard-4`.

Each target may declare `wranglerConfig`, a JSON/JSONC path relative to the
deployment working directory. It is passed to both D1 migrations and the Worker
upload/deploy. A generated file beside the source config preserves its relative
entrypoint, Docker and migrations paths without changing tracked source.

Targets may declare `commands.prepare` and `commands.afterDeploy`.
Preparation runs after install and before build for both uploads and deployments.
Use it to validate generated nonsecret configuration and add application
build metadata. Verification runs only after deploy.
Both commands run from the deployment working directory with no Cloudflare
credentials. Missing declared Worker secrets fail before deployment.

Deployments are serialized per repository, working directory and real target
environment, with cancellation disabled. Callers must also disable cancellation
in their own concurrency groups. Shared entrypoints have no cancelling groups.
Main promotion rejects any ref other than the default branch, including manual
dispatches from feature branches. Pull requests run quality only; previewing the
candidate happens after merge on `main` (`single` uploads at 0% traffic;
`standard` and `chain` deploy to the candidate environment). Both Cloudflare
operations reject `pull_request` and `pull_request_target` (DO-535).

Release prefixes intentionally route only their own namespace: an unrelated SDK
release skips the Worker deployment; a malformed tag in the configured namespace
fails. This keeps consumer release workflows declarative even in mixed repos.

`single` is the third topology, for Workers with no wrangler `env` block. Both
roles are the same Worker, so promotion splits by traffic rather than by
environment: the main flow uploads the candidate at 0% and publishing a release
deploys it. Its targets omit `wranglerEnv` entirely — there is no environment to
name and `cloudflare-version.yml` drops `--env` — and both must declare the same
real `githubEnvironment` and an identical `url`. `previewReleaseOnMain`
is rejected rather than defaulted, because a release preview would upload the
same build to the same Worker twice. The candidate upload on `main` uses that
GitHub Environment and is subject to its protection rules.

### Two npm flow shapes

The npm flows come in two shapes, chosen by how many packages a repository
publishes:

- **One package** — `npm-main.yml` / `npm-release.yml`. Versions derive from
  release tags and Conventional Commits; nothing is committed back. The caller
  carries both triggers in one file with event routing, because npm allows one
  trusted-publisher workflow per package and both the candidate and the
  promoted publish must run from it.
- **Multiple interdependent packages** — `npm-changesets.yml`. The tag flow
  cannot attribute a commit to a package, so with two packages every change
  stream would bump both; Changesets scopes each change to the packages it
  names and cascades bumps through dependents. The caller is a single
  push-to-main trigger with no routing. The flow only publishes: a person or a
  bot runs `changeset version` and opens the result as a signed pull request,
  and the push from merging it publishes. A push with changesets still pending
  publishes nothing and ends green. An optional
  `post-publish-command` input runs after the publish step whenever it
  published _or failed_ — npm publishes are not transactional, and a partial
  multi-package publish is the one state the resumable publish cannot report —
  so a caller's registry check gets its say on exactly the runs that need it.

Both shapes share the publishing posture below — OIDC trusted publishing, no
tokens, provenance only from public repositories.

### npm-policy.jsonc

```jsonc
{
  "schemaVersion": 1,
  "promotionMode": "manual",
  "workingDirectory": ".",
  "versionFile": "package.json",
  "access": "public", // only "public" is accepted
  "candidateDistTag": "next",
  "releaseDistTag": "latest", // must be "latest", and must differ from candidate
  // Optional, defaults to "patch". See "Version strategy" below.
  "versionStrategy": "conventional",
  // Optional lowercase slug, same rule as the deployment policy's. Namespaces
  // this flow's release tags — "types" produces "types-v1.2.3" — so a
  // repository whose Worker deploys also cut releases keeps the two histories
  // apart. Without it, the npm flow reads whatever "vX.Y.Z" release is
  // highest, including ones another flow cut, and derives the next package
  // version and the conventional commit range from it.
  "releasePrefix": "types",
}
```

#### Version strategy

`patch` — the default, and the historical behaviour — increments the patch of
the highest release tag. That suits an application: the number orders releases
and nothing reads meaning into it.

A published library is different. Its version is a statement to consumers about
whether their code still compiles, and a patch-only pipeline cannot make that
statement — a rename that breaks every consumer ships as `1.2.4`, indexed the
same as a typo fix. `@burnt-labs/provider-registry-types` is the case in point:
renaming `session_stored` to `sessionStored` broke every reader, and the only
honest version for that is a major.

`conventional` derives the bump from the commits since the last stable release
tag:

| Commit                                    | Bump  |
| ----------------------------------------- | ----- |
| `feat: …`                                 | minor |
| `type!: …` or a `BREAKING CHANGE:` footer | major |
| anything else, including non-conventional | patch |

The highest bump in the set wins. An unrecognized subject is a patch rather
than an error: a repository opting in still has old commits, and refusing to
compute a version because someone wrote "wip" is a worse failure than
under-bumping — which is also the safe direction, since `^1.2` is not broken by
receiving `1.2.4` when `1.3.0` was meant.

`BREAKING CHANGE:` counts only in a footer, never in a subject, so
`docs: explain BREAKING CHANGE: policy` does not cut a major.

Opting in makes the main flow check out full history and tags, because the
commit range has to be readable. Nothing is written back — the bump is derived,
not recorded.

Publishing uses npm trusted publishing through GitHub OIDC, with provenance
when the source repository is public. The registry refuses provenance from a
private repository outright — E422, not a publish without the attestation — so
the flag follows repository visibility: a private repository publishes through
the same OIDC path without attesting, and starts attesting the moment it goes
public, with no workflow change. Publishing never accepts an npm token — do
not add one. `npm-publish.yml` fails before it
installs anything if no OIDC token is available, because a caller that forgot
`id-token: write` otherwise fails much later inside `npm publish`, as an
authentication error that reads like a registry problem.

That posture is also the answer to npm's deprecation of 2FA-bypass granular
access tokens: from early August 2026 they stop skipping 2FA for account
operations, and around January 2027 they lose publishing entirely. Nothing here
has to migrate, because nothing here holds a token. Keep it that way — a test
rejects any workflow that names `NPM_TOKEN` or `NODE_AUTH_TOKEN` outside the
guard that refuses to run when one is present.

## npm install-time security

Every job that runs a consumer's `install` command pins the npm CLI:

```yaml
- name: Pin the npm CLI
  run: npm install --global npm@12
```

npm 12 changed what an install does by default, and the change is invisible
rather than loud:

- **Dependency lifecycle scripts do not run.** `preinstall`, `install`,
  `postinstall`, and implicit `node-gyp` builds are default-denied unless the
  package is listed in the consumer's `allowScripts`. npm _warns_ and carries
  on, so the symptom is not the install failing — it is a native module that
  was never built, surfacing later in the build or at runtime.
- **`allow-git` and `allow-remote` default to `none`.** Dependencies pointing at
  a git repository or a tarball URL no longer resolve.

The pin exists because `lts/*` currently bundles npm 11, which only warns about
all of this, and will roll to an npm 12 Node on Node's schedule rather than
ours. Unpinned, every consumer's install semantics would change on a day nobody
picked, in the same run as whatever else that Node bump brought. Pinned, the
change arrives when a consumer advances its SHA — reviewable, revertable, and
attributable. The step asserts what actually landed on `PATH` rather than
trusting the install, since a pin that silently loses to a shim buys nothing.

Consumers keep the escape hatches, and should reach for them in this order:

```jsonc
// package.json — the reviewed allowlist. Generate it with
// `npm approve-scripts`, and see what is pending with
// `npm approve-scripts --allow-scripts-pending`.
{ "allowScripts": { "esbuild@0.28.1": true, "some-other-package": false } }
```

```ini
# .npmrc — for git or URL dependencies, and for CI-only script allowances.
allow-git=root
allow-scripts=sharp,canvas
```

An `.npmrc` in the consumer repository is deliberately not overridden by these
workflows. Setting `npm_config_allow_git` at the job level would have made the
policy uniform and taken the decision away from the repository that owns it.

pnpm 10 already default-denies build scripts through `onlyBuiltDependencies`,
so pnpm consumers are unaffected by the pin. Yarn is the gap: it has no
equivalent default, and `enableScripts` in `.yarnrc.yml` is the knob.

### Worker secrets

Developers do not have Cloudflare access, so `wrangler secret put` is not
something they can run and GitHub is the only place they can hold a secret. The
deploy carries the declared ones across:

```jsonc
{
  "workerSecrets": ["STYTCH_SECRET", "WEBHOOK_SIGNING_KEY"],
}
```

Each name must exist as a secret on the target GitHub Environment. Before
creating the version, `cloudflare-version.yml` collects them and passes them to
the deploy as `--secrets-file`, so the new version is created with them. The
consumer's wrangler must be 4.74.0 or newer, the first release with
`--secrets-file`.

**The allowlist is the entire safety property.** `toJSON(secrets)` in that step
contains every secret the caller inherited, the Cloudflare API token included.
Only names listed in the policy are forwarded, and the validator rejects the
credential names outright so a policy cannot publish the token into the Worker.

A declared name that is not set on the environment **fails the deploy**. It does
not skip the secret and carry on — absent configuration that degrades quietly is
how a Worker ends up running without a credential it needs and reporting
success.

**Secrets are published on deploy, never on preview.** A preview must not
change what a target's secrets are, and on `chain` the release target's secrets
are mainnet's. A preview therefore runs against whatever secrets are already on
the Worker, the same way it inherits its bindings. A brand-new secret is live
from the first deploy that publishes it, not from the preview before it.

`wrangler secret bulk` is deliberately not used: it edits the _latest_ version
and fails with Cloudflare error 10215 when that version is an undeployed upload,
which is the normal state after any preview or `single`-topology candidate.

**Removing a name from `workerSecrets` does not revoke it.** The list is an
upsert, not a reconciliation: the deploy sets what it names and leaves
everything else alone. A secret dropped from the policy stays on the Worker and
stays readable by Worker code. Deleting instead would mean the workflow removing
secrets it did not set, which is worse — plenty of Workers have secrets set
outside this policy. Revoke deliberately with `wrangler secret delete`, and note
that this needs Cloudflare access, which is the thing the rest of this section
exists to avoid. Treat a removal as unfinished until someone with access has
done it.

Callers that use this must pass `secrets: inherit` rather than the two named
secrets, because inherited secrets arrive under their own names. Both forms
work: `cloudflare-version.yml` resolves `cloudflare-api-token` first and falls
back to `BURNT_CLOUDFLARE_API_TOKEN`, and fails loudly if neither is present.

### Runtime configuration from 1Password

Runtime configuration (Worker variables and secrets, Phala runtime secrets and
variables) is read from **one 1Password item per target**, never from a JSON
string. The item is the readable, reviewable source of truth; nothing is copied
into GitHub first.

- **Item shape:** one custom field per declared name, labelled exactly with that
  name. A **concealed** field is a secret; any other field type (text, URL) is a
  public value. Built-in fields (username, password, notes) are ignored.
- **Strict:** a missing, mistyped (secret not concealed, or the reverse),
  duplicated or undeclared field fails the run before anything builds. Errors
  name fields, never values, and every secret value is masked first.
- **Policy:** name the GitHub secret holding a 1Password **service account**
  token with read access to the item's vault, and give every target its item:

```jsonc
// deployment-policy.jsonc
{
  "onePasswordTokenSecret": "OP_DEPLOY_SERVICE_ACCOUNT_TOKEN",
  "workerVariables": ["API_URL"],
  "workerSecrets": ["API_TOKEN"],
  "targets": {
    "candidate": { "configurationItem": "op://Deploy Config/service staging" },
    "release": { "configurationItem": "op://Deploy Config/service production" },
  },
}
// phala-policy.jsonc: credentials.onePasswordTokenSecret, plus
// targets.<role>.configurationItem; runtimeSecrets/runtimeVariables as before.
```

The flows install a pinned 1Password CLI, read the item, and hand its values to
the same materialization (Worker secrets file, generated Wrangler vars, Phala
sealed env) the other sources use. The private file is always removed.
`onePasswordTokenSecret` and `environmentSecret` are mutually exclusive.

**JSON bundles are legacy.** `environmentSecret` (one `{vars, secrets}` JSON
string secret) and Phala `targets.<role>.configuration` keep working for
existing callers until they move to an item; do not add new ones. Individual
GitHub Environment secrets (`workerSecrets` with neither source) remain for
repositories that have not moved yet.

### Service environment bundles (legacy)

A Cloudflare policy may select `environmentSecret`, naming a GitHub Environment
secret containing exactly `{vars,secrets}`. `workerVariables` and `workerSecrets`
are exact required allowlists; public values must be strings (empty is allowed),
secrets nonempty strings. No unknown names, control credentials, overlap,
coercion or alternate source is accepted. This is Cue's established service
bundle shape, with centrally owned validation/materialization rather than
consumer-owned credential handling.

The central `env-json.bundle.mjs` validates before application prepare/build and
writes only public vars to `targets[role].wranglerConfig`, beside the source
`wrangler.jsonc`. It replaces only the selected environment vars and preserves
all resource/DO identities and relative paths. Create the generated file exclusively; refuse any existing destination and
path/symlink escapes. Secrets are validated on previews too, but materialized
only after a successful build for deploy, in a mode `0600` temporary file read
by the pinned action. Always clean up, including failure. Do not pass entire
GitHub configuration contexts or service bundle contents to consumer commands.
Optional `verificationSecrets` is a bundle-only subset of `workerSecrets`,
requires each target's `afterDeploy` hook, and is materialized only after a
successful deployment. Give that hook only `WORKER_VERIFICATION_SECRETS_FILE`, a
mode `0600` subset file; never the whole bundle or deployment credentials. Remove
both deployment and verification files even on failure. Previews never create
verification files. `pnpm build` regenerates both bundled helpers.

### D1 migrations

Repositories with a D1 database otherwise end up with a hand-rolled migration
job beside the shared flow — its own wrangler pin, its own credential handling,
its own ordering guarantees. Declaring the databases in policy puts the
migration inside the deploy instead:

```jsonc
{
  "d1Migrations": ["DEVTOOL_DB"],
}
```

Before `cloudflare-version.yml` deploys a version, it runs
`wrangler d1 migrations apply <name> --remote` for each declared name — binding
or database name, whichever wrangler should receive — from the deployment
policy's `workingDirectory`, so the migrations directory resolves against the
same wrangler configuration the deploy reads and the schema applied is the one
the deployed Worker was built against. Under `standard` and `chain` topologies
the target's `--env` is passed, so each environment migrates its own database.
The one exception is a config file in `workingDirectory` that is already
environment-resolved: it already names that environment's database, and
`--env` is dropped. A `.wrangler/deploy/config.json` redirect is not that
exception. D1 does not follow redirects, so it still needs `--env` against the
source config. See "A build-emitted Wrangler config is already resolved".

**Migrations apply on deploy, never on preview** — the same boundary Worker
secrets draw. A preview must not mutate the target's database; on a `chain`
repository the release target's database is mainnet's. `d1 migrations apply` is
idempotent, so a re-run or a second deploy against an already-migrated database
applies nothing and succeeds.

## Wiring a consumer repository

Callers are thin: a trigger, a permissions ceiling, and secrets. Put no logic in
them. Pin every `uses:` to a full commit SHA of this repository.

**Permissions matter.** A called workflow cannot hold more permission than its
caller grants, so the caller must grant the union of what the flow's jobs
declare. Granting less silently breaks the jobs that need it.

### Cloudflare

#### Credentials

Store `BURNT_CLOUDFLARE_API_TOKEN` and `BURNT_CLOUDFLARE_ACCOUNT_ID` as secrets on
each repository's actual deployment environments (`staging`/`production`,
`testnet`/`mainnet`, or the one environment used by `single`), not as organization
secrets granted to the repository. Set deployment branch and tag policies to
allow only the default branch and the flow's release tags. The shared deployment
job reads `secrets.BURNT_CLOUDFLARE_API_TOKEN` and
`secrets.BURNT_CLOUDFLARE_ACCOUNT_ID` the same way from either scope, so moving
existing credentials under those names requires no workflow change.

Use `secrets: inherit` on deploy callers. It can expose all secrets available to
the calling job, not just Cloudflare credentials. The PR caller needs no secrets
and forwards none to the quality workflow.

`.github/workflows/pull-request.yml`

```yaml
name: Pull Request
on:
  pull_request:
    branches: [main]
    types: [opened, synchronize, reopened, ready_for_review]
permissions:
  contents: read
jobs:
  cloudflare:
    uses: burnt-labs/github-workflows/.github/workflows/cloudflare-pr.yml@<sha> # vX.Y.Z
```

Include `ready_for_review` in `types`. Draft and fork pull requests skip the
whole flow, so without it a draft marked ready never runs.

Callers upgrading from PR previews must remove any explicit `cloudflare-account-id`
and `cloudflare-api-token` mappings. An existing `secrets: inherit` still works
but is unnecessary.

`.github/workflows/push-main.yml`

```yaml
name: Push to Main
on:
  push:
    branches: [main]
permissions:
  contents: write # create-releases writes release drafts
  deployments: write
jobs:
  cloudflare:
    uses: burnt-labs/github-workflows/.github/workflows/cloudflare-main.yml@<sha> # vX.Y.Z
    secrets: inherit
```

`.github/workflows/release.yml`

```yaml
name: Release
on:
  release:
    types: [created, published]
permissions:
  contents: write # annotate-release edits release notes
  deployments: write
jobs:
  cloudflare:
    uses: burnt-labs/github-workflows/.github/workflows/cloudflare-release.yml@<sha> # vX.Y.Z
    with:
      release-tag: ${{ github.event.release.tag_name }}
      release-url: ${{ github.event.release.html_url }}
      prerelease: ${{ github.event.release.prerelease }}
      # preview on created, deploy on published. Omit entirely to only ever
      # deploy, and trigger on [published] alone.
      operation: ${{ github.event.action == 'created' && 'preview' || 'deploy' }}
    secrets: inherit
```

### npm

Same shape. `npm-pr.yml` and `npm-main.yml` take no inputs; `npm-release.yml`
takes `release-tag` and `prerelease` — note it has no `release-url` input, unlike
the Cloudflare equivalent. Any caller reaching `npm-publish.yml` needs
`id-token: write` for OIDC.

```yaml
permissions:
  contents: write
  id-token: write
jobs:
  npm:
    uses: burnt-labs/github-workflows/.github/workflows/npm-main.yml@<sha>
```

### The required quality workflow

Register `required-quality.yml` as an organization ruleset required workflow. It
supports `pull_request` and `merge_group` with no path filters, which is what
rulesets need.

It will then run twice on a pull request in a repository that also uses a flow
workflow — once from the ruleset, once nested inside the flow. That is expected.
Do not try to deduplicate it by adding path filters or conditions; the ruleset
run is the one that gates merging.

## Versioning and promotion

`scripts/release-metadata.mjs` computes the next version from the highest
existing stable `v*.*.*` release tag. It increments the patch by default; npm
repositories that set `versionStrategy: "conventional"` get the bump read from
their commit range instead, so `feat:` cuts a minor and a breaking change cuts
a major. `versionFile` seeds this only when no stable release tags exist yet. Nothing is written back —
a consumer's `package.json` version is not maintained by CI and will lag its
tags. If a repository reports its version at runtime, read it from somewhere
else.

Each push to main produces:

- `v<next>-rc.<run_number>` — a prerelease, published/deployed immediately
- `v<next>` — a draft release, retargeted to the current commit

`promotionMode` decides what happens to the draft:

- `manual` — nothing, until a human publishes it. Publishing fires the consumer's
  release trigger, which deploys or publishes the release target.
- `automatic` — the main flow deploys the release target and marks the draft
  published in the same run.

The npm flow keeps two more rules, because under `manual` a draft can be
published at any moment, including mid-run, and `npm publish --tag latest`
moves `latest` to whatever it publishes, older or not:

- **A draft is only ever edited while it is a draft.** `create-releases` reads
  every release once and updates its draft by id. If the version shipped while
  the candidate built, it leaves the published release untouched, and
  `metadata-reselected`, `publish-candidate-reselected` and
  `create-releases-reselected` derive the version again from the release that
  just shipped and publish and draft that one. They repeat the first pass, and
  a test holds their steps equal. A second collision fails the run instead of
  looping. GitHub has no compare-and-swap on releases, so a publish landing in
  the instant between the read and the edit is caught from the edit's response
  and fails loudly.
- **Superseded drafts are marked, and `latest` never moves backward.** Once
  its own draft exists, `create-releases` retitles every older draft in its
  namespace `<tag> (superseded by <new tag>)`: this commit contains theirs. It
  never deletes one. A draft can be published between the step's read and any
  later call, and deleting on that stale draft flag could delete a published
  release; a retitle stays true either way. Publishing a superseded draft
  anyway is stopped at npm: `npm-publish.yml` refuses a release dist-tag
  publish whose version is older than any stable GitHub release in the
  namespace or any version already on the registry, and every release
  dist-tag publish in the repository waits in one concurrency group, so no
  other release can land between that check and `npm publish`. Callers group
  promotions per tag, which is why the queue lives here. GitHub keeps one
  pending run per group, so a third overlapping release publish cancels the
  queued one. That run shows as cancelled, has moved nothing, and can be
  re-run. Superseded drafts accumulate until someone deletes them by hand.

## Where the release target is previewed

By default every push to main uploads a release-target preview at 0% traffic, so
the release build is exercised before it is cut.

A preview inherits the target environment's secrets and bindings, and where
`preview_urls` is enabled it is reachable at a public URL. On a `chain`
repository the release target is mainnet. Previewing it on every merge is a
deliberate choice, not a neutral default — treat it as a posture decision when
onboarding a repository.

Repositories that would rather not touch the release environment on ordinary
merges set `previewReleaseOnMain: false`, and can validate at release time
instead by passing `operation: preview` on `release: created`.

`previewReleaseOnMain` controls only the release-target preview after a push to
`main`. It does not enable previews on pull requests.

## Failure modes to know

**A skipped job skips its dependents.** This is why `create-releases` has an
explicit `if` naming `needs.preview-release.result == 'skipped'`. Anything made
conditional must have its dependents audited, or gating a job will silently
disable everything downstream while the run still reports success.

**GitHub casts across types in `if:`.** A missing policy key reaches a condition
as `null`, and `null` and `false` both cast to `0`. Optional booleans that a
workflow reads must be normalized to an explicit value in `scripts/policy.mjs`,
not left to default at the point of use. `previewReleaseOnMain` does this.

**`&&` / `||` return an operand, not a boolean, and `''` is falsy.** So
`cond && '' || other` evaluates to `other` for _every_ value of `cond` — the
empty branch can never be selected. Any ternary whose intended result is an
empty string must be written with the condition negated and `''` on the right:
`!cond && other || ''`. `cloudflare-version.yml` selects the target's
`wranglerEnv` this way in its "Resolve Wrangler environment" step, and a test
asserts the shape, because the broken form fails only under `single` topology
and only at deploy time.

**A build-emitted Wrangler config is already resolved.** `wranglerEnv` is the
name of an `env.<name>` section in a hand-written wrangler config, and `--env`
selects it. The Cloudflare Vite plugin (and similar build tools) instead emit a
_resolved_ `wrangler.json` into the build output: no `env` section, `name`
already the environment's Worker name, and a top-level `targetEnvironment`
naming the environment it was built for. Point `workingDirectory` at that
output (`dist/<worker>`) and `--env staging` no longer selects anything.
Wrangler only warns that the section is missing and appends `-staging` to
whatever name the build resolved. This happened to provider-devtool's staging
candidate on 2026-11-06: it deployed as
`provider-registry-devtool-staging-staging`. A release would have deployed
`provider-registry-devtool-production` (the production name, which has no
suffix, plus `-production`) and moved the production custom domains onto a
Worker with no secrets.

So `cloudflare-version.yml` never builds `--env` per command. One step,
"Resolve Wrangler environment", runs after Build and emits an `env-flag`
output, and every wrangler command takes it: deploy, `versions upload` and
`d1 migrations apply`. Do not add a wrangler command that spells `--env`
itself; a test rejects it. The rules are:

- The decision reads the file every wrangler command reads directly. That is
  the target's `wranglerConfig` when declared. Otherwise it is the first of
  `wrangler.json`, `wrangler.jsonc` and `wrangler.toml` found searching upward
  from `workingDirectory`, which is Wrangler's own search. If that file
  carries `targetEnvironment`, `--env` is dropped for every command, and the
  run fails unless the value equals the target's `wranglerEnv`.
- A `.wrangler/deploy/config.json` redirect never drops `--env`. The Vite
  plugin writes one at the project root, pointing at the build output. deploy
  and `versions upload` follow it. **`d1 migrations apply` does not**: it reads
  the source config, where only `--env` selects the target's database. Without
  `--env` it would migrate the top-level database. Wrangler accepts a matching
  `--env` on a redirected config without adding a suffix, and rejects a
  mismatched one. The step also checks the redirect target's
  `targetEnvironment`, so a mismatch fails before D1 migrations run. A
  declared `wranglerConfig` is passed as `--config`, and Wrangler ignores the
  redirect then.
- JSON and JSONC are parsed, so comments and trailing commas are fine. In
  TOML, only a top-level `targetEnvironment = "<env>"` counts. A file that does
  not parse, or that has no `targetEnvironment`, keeps `--env` exactly as
  before. `single` topology passes no `--env` at all.

The consumer's build selects the environment. For the Vite plugin that is
`CLOUDFLARE_ENV` at build time, typically fed per target through
`buildVariables`, as provider-devtool does. The platform only checks that the
build matches the target.

**Mutually exclusive conditions can select nothing.** If every branch is
conditional and none matches, the run succeeds having done nothing. Guard the
input instead — `cloudflare-release.yml` has a `validate` job that fails on an
unrecognized `operation` for exactly this reason.

**Command strings are interpolated into `run:`.** Policy commands come from the
consumer's checked-out branch, so on a pull request they are attacker-controlled
to the extent that opening a PR is. Cloudflare PR quality jobs do not get deploy
credentials, and other Cloudflare operations reject PR events. Never pass a
branch name, PR title, or any other free-text field into `version-message` or a
`command:` input; use platform-generated metadata instead.

**A blocked install script does not fail the install.** npm 12 default-denies
dependency lifecycle scripts and warns rather than erroring, so the install goes
green and the missing native build surfaces somewhere downstream — a build step,
a test, or production. Read the install log's warnings when a consumer's build
breaks for no visible reason after advancing its pin. See "npm install-time
security".

**Post-merge previews run in a deployment job.** `cloudflare-version.yml` runs
the consumer's `install` and `build` in the same job that uses the Cloudflare API
token. Protect the default branch and release tags, and limit credential access
with the target environment's deployment policies.

## Changing this repository

Run `pnpm run check` — Prettier, `node --test`, and `actionlint`. All must pass.

**Rebuild the bundle.** `required-quality.yml` executes
`scripts/policy.bundle.mjs`, not `scripts/policy.mjs`. After editing the policy
source run `pnpm run build`, or the change will validate locally and do nothing
in CI.

**Advance pins in lockstep.** Workflows here reference each other by SHA, and
`required-quality.yml` checks this repository out by SHA to get the policy
scripts. Editing a workflow or a script means every reference to it must move to
the new commit, including that `ref:`. A stale pin does not error — it silently
runs the old version. Commit the pin advance separately so it is reviewable.

Two kinds of pin live here and they do not converge on one SHA, which looks like
drift and is not. A `uses:` naming a workflow in this repository must point at a
revision where that workflow is _itself_ already correctly pinned — so it names
the pin-advance commit, not the commit that changed the workflow. A policy-tool
or release-metadata `ref:` names the commit the scripts actually landed in,
because that is where the content is. A commit cannot contain its own SHA, so
one hop between the two is structural: chasing it produces an infinite regress,
not lockstep. Check that both carry the same trailing version comment and that
the `ref:` resolves to the intended script content; do not try to make the two
numbers equal.

What the rule is really about is the pin that silently resolves _older content_.
Pinning a caller at the commit that changed a workflow, before the pin advance,
is exactly that failure: the workflow is there but still checks its scripts out
at the previous release.

This has bitten twice, both times silently, and both times the symptom appeared
in a consumer rather than here: a caller pinned before the SHA-pinning work kept
resolving a floating `cloudflare/wrangler-action` in the job holding
`cloudflare-api-token`, and a caller pinned before a Dependabot bump kept
resolving Node 20 actions. Green runs throughout. When you touch a pin, check
what the _old_ SHA actually resolved to rather than assuming it was equivalent.

**Then cut a release.** Consumers pin by SHA with a version comment, and
Dependabot resolves the version from the release list. Merging to `main` without
tagging leaves consumers on the previous SHA indefinitely, which is how both
failures above persisted.

Encode new invariants as tests in `tests/`. The existing tests assert things
like "no workflow creates commits" and "every action is SHA-pinned" precisely
because those are easy to regress and quiet when they break.

## Learned rules

<!-- tribunal:learned-rules:start -->

- Validate distribution output names after expanding `{tag}` and before writing any files; reject duplicate names and collisions with `SHA256SUMS` or `BINARIES-SHA256SUMS`, even when the unexpanded templates passed policy validation.
- Reject JSONC policy input when `jsonc-parser` reports any parse errors; a recovered parse tree is not proof of valid input. Cover concatenated documents and truncated objects in parser regression tests.
- Keep the EAR-4810 backup-preview entrypoint's stdout and stderr out of Actions logs; expose only allowlisted aggregate counts or fixed diagnostics through the step summary.

- Tribunal's data for this repository (review guidance, memory notes and feedback records) is kept at https://github.com/burnt-labs/github-workflows/tree/tribunal/data; what is kept and who can read it: https://github.com/burnt-labs/tribunal/blob/main/docs/data-policy.md. It is private: ask a Tribunal maintainer for read access.

<!-- tribunal:learned-rules:end -->
