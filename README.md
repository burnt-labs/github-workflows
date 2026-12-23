# Burnt GitHub Workflows

Central organization-required and reusable GitHub Actions workflows.

[AGENTS.md](./AGENTS.md) is the full reference: every workflow's contract, the
complete policy schemas, copy-pasteable caller templates, and the failure modes
worth knowing before changing anything here.

## Repository Policies

Consumers define:

- `.github/quality-policy.jsonc`
- `.github/deployment-policy.jsonc` for Cloudflare deployments
- `.github/npm-policy.jsonc` for npm packages
- `.github/phala-policy.jsonc` for Phala CVM deployments
- `.github/modal-policy.jsonc` for reviewed Modal deployments of existing images
- `.github/dist-policy.jsonc` for publishing built binaries to validators ([docs/validator-dist.md](docs/validator-dist.md))
- `.github/terraform-policy.jsonc` for Terragrunt plans and reviewed applies ([docs/terraform.md](docs/terraform.md))

Modal's capped schema, credential boundary, exact zk-email-prover migration
example and release/adoption prerequisites are in [docs/modal.md](docs/modal.md).
This entrypoint does not make existing consumers adopted or create a release.

Monorepos may keep one policy set per app and pass repository-relative policy
paths to the reusable workflows. Cloudflare deployment policies and npm
policies can declare a lowercase `releasePrefix` so each flow has an
independent release history — required whenever one repository runs more than
one release flow.

Quality policy commands are mandatory and independently run: install, lint,
Prettier, type-check, tests, coverage, and build. Each repository also owns
integer `coverageThresholds` for `lines`, `functions`, and `branches` from 0 to 100. The repository's coverage command must enforce those declared values;
the central workflow does not impose a universal percentage.

Example quality policy:

```jsonc
{
  "schemaVersion": 1,
  "workingDirectory": ".",
  "commands": {
    "install": "pnpm install --frozen-lockfile",
    "lint": "pnpm lint",
    "prettier": "pnpm prettier",
    "typeCheck": "pnpm type-check",
    "test": "pnpm test",
    "coverage": "pnpm test:coverage",
    "build": "pnpm build",
  },
  "coverageThresholds": {
    "lines": 80,
    "functions": 80,
    "branches": 80,
  },
}
```

`commands.validate` is the one optional command. It runs last, after build, and
exists for repository-specific gates that do not fit the seven standard ones —
dependency compatibility matrices, generated-artifact drift, schema checks. Omit
the key and the step is skipped.

`toolchain` names what the quality job puts on `PATH` before the commands run:
`node` (the default, and what every existing consumer gets by omitting the key)
or `rust`. A `rust` repository is set up from its own `rust-toolchain.toml` with
clippy and rustfmt, and skips Corepack and the npm CLI pin, which have nothing
to act on there. The seven commands, the optional eighth, `workingDirectory`,
and the coverage thresholds behave identically either way — the toolchain
decides what is installed, never how strict a gate is:

```jsonc
{
  "schemaVersion": 1,
  "workingDirectory": ".",
  "toolchain": "rust",
  "commands": {
    // cargo-llvm-cov is a Cargo subcommand, not part of the toolchain: the
    // quality job installs the compiler, clippy and rustfmt and stops there.
    // A repository that measures coverage installs its own measuring tool.
    "install": "rustup component add llvm-tools-preview && cargo install cargo-llvm-cov --locked --version 0.6.24 && cargo fetch --locked",
    "lint": "cargo clippy --workspace --all-targets --locked -- -D warnings",
    "prettier": "cargo fmt --all --check",
    "typeCheck": "cargo check --workspace --all-targets --locked",
    "test": "cargo test --workspace --locked",
    // Every declared threshold has to be enforced by the command; the central
    // workflow does not cross-check the two. llvm-cov reports no branch data
    // on stable, so the branches threshold is enforced against regions.
    "coverage": "cargo llvm-cov --workspace --locked --fail-under-lines 60 --fail-under-functions 60 --fail-under-regions 60",
    "build": "cargo build --workspace --release --locked",
  },
  "coverageThresholds": { "lines": 60, "functions": 60, "branches": 60 },
}
```

Deployment policy uses semantic `candidate` and `release` roles:

| Topology   | Candidate   | Release      |
| ---------- | ----------- | ------------ |
| `standard` | `staging`   | `production` |
| `chain`    | `testnet`   | `mainnet`    |
| `single`   | same target | same target  |

Preview deployments use the actual target environment. `preview` and
`preview-*` GitHub Environments are invalid.

**Breaking change (DO-535): PR workflows no longer upload Cloudflare previews.**
Pull requests run quality only; the candidate is available to preview after merge
on `main`. The main flow uploads at 0% traffic for `single`, or deploys to the
candidate environment for `standard` and `chain`. There is no PR preview comment.
Remove explicitly mapped `cloudflare-account-id` and `cloudflare-api-token` from
PR callers when upgrading; existing `secrets: inherit` is accepted but unused.

The topology fixes GitHub Environment names. Each target's `wranglerEnv` may
name an existing service environment such as `staging-v2` or `live-v2`; the two
roles must remain distinct. Set `containers: true` for a container build runner.

Targets may set a relative `wranglerConfig` path and `commands.prepare`,
`commands.afterDeploy`. Preparation runs before build for both preview and
deploy, to validate generated public configuration and add application build
metadata. The generated config is used for
both migrations and the Worker. Verification runs only after deploy. Consumer
commands receive no Cloudflare credentials; a failure stops the run. Deployments
are serialized without cancellation. Main promotion requires the default branch.
Release prefixes route unrelated release namespaces away from deployment; malformed
tags within the configured namespace still fail.

`workingDirectory` may point at a build output that holds an
environment-resolved `wrangler.json`, such as the Cloudflare Vite plugin's
`dist/<worker>`. That file has no `env` section and has a top-level
`targetEnvironment`, so `--env` would make Wrangler append the environment to
the Worker name a second time (`my-worker-staging-staging`). When the config
file in `workingDirectory` (or the declared `wranglerConfig`) carries
`targetEnvironment`, every wrangler command runs without `--env`: deploy,
`versions upload` and D1 migrations. The run fails unless `targetEnvironment`
equals the target's `wranglerEnv`, so a staging build can never deploy as
production. A `.wrangler/deploy/config.json` redirect from the project root
keeps `--env`, because `d1 migrations apply` does not follow the redirect and
needs `--env` to pick the target's database. Its target must still match.
Configs without `targetEnvironment` keep `--env`.

### Credentials

Store `BURNT_CLOUDFLARE_API_TOKEN` and `BURNT_CLOUDFLARE_ACCOUNT_ID` as GitHub
Environment secrets on each repository's actual deploy environments (such as
`testnet`, `mainnet`, or `production`), not as organization secrets granted to the
repository. Configure deployment branch and tag policies to allow only the
default branch and release tags. The shared deploy job reads
`secrets.BURNT_CLOUDFLARE_API_TOKEN` and `secrets.BURNT_CLOUDFLARE_ACCOUNT_ID` the
same way from either scope, so moving existing secrets with those names needs no
workflow change.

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

Cloudflare deployments can reuse the service bundle shape established by
[Cue](https://github.com/burnt-labs/cue-app/blob/14bd564aceb6ec475d2e76218878762231a46adb/.agents/knowledge/github-env-json.md).
Store one JSON document as a **GitHub Environment secret** in each real target
environment. Runtime configuration and deployment credentials stay separate.

```jsonc
// Deployment policy. Names are declarations; no runtime values belong here.
{
  "environmentSecret": "SERVICE_ENV_JSON",
  "workerVariables": ["API_URL", "OPTIONAL_PUBLIC_VALUE"],
  "workerSecrets": ["SERVICE_TOKEN"],
  "targets": {
    "candidate": {
      // Other required target fields omitted here.
      "wranglerConfig": ".wrangler.staging.generated.jsonc",
    },
    "release": {
      "wranglerConfig": ".wrangler.production.generated.jsonc",
    },
  },
}
```

The named secret has exactly this shape, with every declared key present:

```json
{
  "vars": { "API_URL": "https://api.example.com", "OPTIONAL_PUBLIC_VALUE": "" },
  "secrets": { "SERVICE_TOKEN": "example-only" }
}
```

Values must be strings; secrets must be nonempty. Empty public values are allowed
so the application can validate their meaning. Unknown keys, missing names,
variable/secret overlap, control credentials and invalid JSON fail the run.
There is no merge with individual GitHub variables/secrets or checked-in vars.
Consumers pass `secrets: inherit`; the shared workflow selects only
`environmentSecret`, never passes the full context to application commands.
Without `environmentSecret`, the existing individual `workerSecrets` contract
continues to apply. `workerVariables` requires a bundle.

Both preview and deployment validate the complete bundle before application
preparation/build. The central materializer reads the sibling `wrangler.jsonc`
and writes the target's `wranglerConfig`, replacing only the selected
`env.<wranglerEnv>.vars` (top-level `vars` for `single`). The generated file must
stay beside the source file inside the repository. The generated output must not already exist; source overwrite, traversal
and symlink paths are rejected. All other environments, bindings, Durable Object
classes/migrations, container image/build paths and configuration stay intact.
Keep generated files ignored by Git. Application preparation reads the generated
public config; it receives no runtime secret bundle or deployment credentials.

Secret values are not written to disk until the build succeeds. On deploy only,
the central helper creates a mode `0600` secrets file for the pinned Wrangler
action's `--secrets-file`. Cleanup runs even on failure. Previews validate secret
presence but never materialize or upload secrets. Errors never echo bundle JSON
or values. A bundle does not rotate or revoke existing Worker secrets implicitly.

Authenticated acceptance probes can declare `verificationSecrets`, an optional
subset of `workerSecrets`, when using a bundle. Each target must then declare
`commands.afterDeploy`. After a successful deploy, the platform creates a separate
mode `0600` file containing only that subset and provides its path as
`WORKER_VERIFICATION_SECRETS_FILE` to the probe. The complete bundle and deployment
credentials are never passed to the probe. The original deployment secrets file
has already been removed. Probe-file cleanup runs even if the probe fails.
Previews never create the file or run the probe. With no subset declared, the
existing unprivileged `afterDeploy` command remains unchanged. For example,
`verificationSecrets: ["METRICS_TOKEN"]` preserves an authenticated metrics check
without handing the probe unrelated runtime credentials.

Cue's `sync-github-env-json.mjs` documents the existing 1Password `DevOps`
service/environment item process; synchronize the named GitHub Environment secret
through that operator process without printing values. The workflow never reads
1Password directly. Central Phala's
[TeeLS adoption](https://github.com/burnt-labs/teels-internal/blob/b513ce53109a67f9eeb6b8852aac26ccd6bd6d1b/.github/phala-policy.jsonc)
continues to declare per-key runtime allowlists; this Cloudflare extension does
not change Phala's contract or deploy any existing service.

### The `single` topology

For Workers that have no wrangler `env` block and no second environment to
promote through. Rather than inventing a staging environment nobody deploys to,
`single` keeps both roles on the one Worker and splits promotion by **traffic**
instead of by environment:

| Event                    | What happens                                |
| ------------------------ | ------------------------------------------- |
| Pull request to `main`   | Quality only                                |
| Push to `main`           | `versions upload` — the candidate, still 0% |
| GitHub release published | `deploy` — this is what serves traffic      |

Its policy names no `wranglerEnv`, because there is no wrangler environment to
name — the deploy omits `--env` entirely. Both roles must declare the same real
`githubEnvironment` and the same `url`.

```jsonc
{
  "schemaVersion": 1,
  "topology": "single",
  "promotionMode": "manual",
  "packageManager": "pnpm",
  "workingDirectory": ".",
  "versionFile": "package.json",
  "targets": {
    "candidate": {
      "githubEnvironment": "production",
      "url": "https://worker.burnt.workers.dev",
    },
    "release": {
      "githubEnvironment": "production",
      "url": "https://worker.burnt.workers.dev",
    },
  },
}
```

Two consequences to weigh before adopting it:

- **Merging stops being live.** A merge to `main` no longer serves. Repositories
  that want merge-to-live set `promotionMode: "automatic"`, which deploys and
  publishes the release in the same run.
- **The candidate upload on `main` uses `production`.** It is subject to that
  environment's protection rules. PR quality does not use it.

`previewReleaseOnMain` is rejected under `single`. There is one Worker and the
main flow already uploads it, so a release preview would upload the same build
to the same place twice.

### When the release target is previewed

By default every push to main uploads a release-target preview at 0% traffic, so
the release build is exercised before it is cut. `previewReleaseOnMain` applies
only to that post-merge preview, not to pull requests. Repositories that would
rather not touch the release environment on ordinary merges set:

```jsonc
{
  "previewReleaseOnMain": false,
}
```

Those repositories can validate at release time instead by passing `operation`
to `cloudflare-release.yml` — `preview` on `release: created`, `deploy` on
`release: published`. `operation` defaults to `deploy`, and an unrecognized
value fails the run rather than silently skipping every job.

Note that a preview inherits the target environment's secrets and bindings and,
where `preview_urls` is enabled, is reachable at a public URL. Previewing the
release target on main is therefore a deliberate choice, not a neutral default.

## Enforcement

Use `.github/workflows/required-quality.yml` as an organization ruleset required
workflow. It supports `pull_request` and `merge_group` without path filters.

Repository deployment trigger files call the reusable workflows from this
repository. Pin callers to a full commit SHA **with a trailing version comment**
naming the release that SHA belongs to:

```yaml
uses: burnt-labs/github-workflows/.github/workflows/cloudflare-pr.yml@<sha> # vX.Y.Z
```

The comment is not decoration. Dependabot resolves the version from it and
opens bump pull requests; without it, and without releases here, a caller's pin
never moves. That is not hypothetical — before `v1.0.0` this repository had no
tags, so consumers silently kept resolving pre-pinning snapshots: a floating
`cloudflare/wrangler-action` in the job holding `cloudflare-api-token`, and
Node 20 actions months after these workflows had moved to Node 24. The
`actions/*` pins inside the workflows advanced automatically the whole time,
because those publish releases and this repository did not.

**Cut a release for any change consumers should pick up.** A merge to `main` no
consumer can resolve a version for is a change that will not reach them.

Every `uses:` reference inside this repository is itself pinned to a full commit
SHA with a trailing version comment, so a compromised upstream tag cannot reach
the jobs that hold deployment credentials. Dependabot advances the pins weekly
and a test rejects any reference that is not a 40-character SHA.

Workflows in this repository never run `git commit` or `git push`, and the
tag-derived flows never write versions back to a repository. No workflow here
opens a pull request; the Changesets flow's version pull request is opened by a
person or a bot. See the invariants in AGENTS.md.

## npm

Repositories publishing multiple interdependent packages use
`npm-changesets.yml`, which publishes a Changesets workspace in the same
trusted-publishing posture as the rest of the family. The tag-derived flows
below are for repositories publishing one package.

The flow publishes and does nothing else. To release:

1. From the head of the default branch, run the repository's
   `changeset version` script and commit the result, signed. If another
   changeset lands before the pull request merges, run it again.
2. Open that commit as a pull request and merge it. The push publishes every
   version npm doesn't have yet, then creates the tags and GitHub releases.

A push that still has changesets pending publishes nothing and ends green. If a
publish fails, re-run that run. It picks up where it stopped, and it works after
the branch has moved on, unless a newer version has been published.

Its inputs are `publish-command` (default `npm run publish:packages`),
`quality-policy-path`, and an optional `post-publish-command`. The caller grants
`contents: write` and `id-token: write`, and its repository needs access to the
`github-linux` runner group, because npm accepts provenance only from
GitHub-hosted runners. An organization owner grants that. A
multi-package publish is not transactional, so a run that fails partway can
leave some packages live and others missing; `post-publish-command` is a
repository-root check of what actually reached the registry, run whenever the
publish step published or failed, and its exit status fails the job. Empty, the
default, skips it.

```yaml
jobs:
  release:
    uses: burnt-labs/github-workflows/.github/workflows/npm-changesets.yml@<sha>
    with:
      post-publish-command: node scripts/verify-published.mjs
```

The tag-derived pair performs a package dry run on pull requests, publishes
`v<version>-rc.<run>` with the `next` dist-tag from main, and publishes the
stable version with `latest` after manual or automatic promotion. Publishing
uses npm trusted publishing through GitHub OIDC, with provenance when the
source repository is public — the registry refuses provenance from private
repositories. It does not accept an npm token and does not create version-bump
commits.

Example policy:

```jsonc
{
  "schemaVersion": 1,
  "promotionMode": "manual",
  "workingDirectory": ".",
  "versionFile": "package.json",
  "access": "public",
  "candidateDistTag": "next",
  "releaseDistTag": "latest",
}
```

Versions patch-increment the highest release tag by default. A published
library whose version has to tell consumers whether their code still compiles
can set `"versionStrategy": "conventional"` instead, which reads the bump from
the commits since the last release — `feat:` for a minor, `!` or a
`BREAKING CHANGE:` footer for a major. See AGENTS.md for the full table.

npm's deprecation of 2FA-bypass granular access tokens — no 2FA skipping for
account operations from early August 2026, no publishing at all around January
2027 — requires no migration here. These workflows never held a token, and a
test keeps it that way.

### Install-time security

Every job that runs a consumer's `install` command pins the npm CLI to npm 12,
which changed what an install does by default: dependency lifecycle scripts
(`preinstall`, `install`, `postinstall`, `node-gyp` builds) are default-denied
unless allowlisted, and `allow-git` and `allow-remote` default to `none`.

npm **warns** rather than failing when it skips a script, so an unbuilt native
module surfaces later — in the build, the tests, or production. Repositories
that depend on install scripts should run `npm approve-scripts` and commit the
resulting `allowScripts` field before advancing their pin;
`npm approve-scripts --allow-scripts-pending` lists what is unreviewed without
writing anything.

The pin exists so this arrives on a schedule someone chose. Node's `lts/*` still
bundles npm 11, which only warns about the new defaults, and will roll to an
npm 12 Node on its own timing — unpinned, every consumer's install semantics
would change on a day nobody picked. A consumer's own `.npmrc` still wins;
these workflows set no npm config.

pnpm 10 already default-denies build scripts, so pnpm consumers see no change.

## Phala

`phala-deploy.yml` is an application-neutral deployment primitive. It requires
the repository's quality gates, builds a commit-addressed private GHCR image,
deploys or updates the selected Phala CVM, resolves and health-checks its public
HTTPS endpoint, and returns that URL to the caller. Only the candidate CVM is
created when missing under the default `operation: deploy`; the release CVM
must already exist, and a release deploy that finds no CVM of that name fails
rather than creating one. Explicit first-time creation is a separate opt-in
`operation: setup`, described below. It does not know about a
consumer's service names, secret bundle format, GitHub variables, or dependent
workflows.

Example `.github/phala-policy.jsonc`:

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

The consumer trigger stays thin:

```yaml
name: Deploy Phala
on:
  push:
    branches: [main]
    paths: [service/**, .github/phala-policy.jsonc]
  workflow_dispatch:
    inputs:
      target:
        required: true
        type: choice
        options: [candidate, release]
permissions:
  contents: read
  deployments: write
  packages: write
jobs:
  phala:
    uses: burnt-labs/github-workflows/.github/workflows/phala-deploy.yml@<sha> # vX.Y.Z
    with:
      target: ${{ inputs.target || 'candidate' }}
    secrets: inherit
```

### Explicit setup and update-only calls

Existing callers do not need to change their policy or inputs. Omitting
`operation` keeps `deploy`: candidate auto-creation and release update-only
behavior, the existing CLI and runtime configuration, and the same output.
`operation: update` refuses creation for either target and opts into the guarded
modern path. Like setup, it requires a manual default-branch call and explicit
infrastructure, either static `setup` or a declared `configuration` bundle.

`operation: setup` creates an absent candidate **or release** CVM. It only runs
from a manual `workflow_dispatch` on the caller's default branch, behind the
selected target's existing GitHub Environment protection. Creating a CVM starts
application code. Do not dispatch it during a deployment freeze. Declare the
infrastructure explicitly in that target's policy:

```jsonc
"setup": {
  "osImage": "dstack-0.6.1",
  "instanceType": "tdx.small",
  "region": "us-west-1",
},
```

These are example values, not runtime defaults; choose the approved platform
image, instance and region for the service. Setup disables development OS,
public logs, public system information and listing. It uses the pinned Phala
CLI 1.1.22 / API 2026-06-23 for explicit operations; default deploy calls retain CLI 1.1.20.

The consumer's manual trigger stays thin:

```yaml
name: Initial Phala setup
on:
  workflow_dispatch:
    inputs:
      target:
        type: choice
        options: [candidate, release]
        required: true
permissions:
  contents: read
  deployments: write
  packages: write
jobs:
  setup:
    uses: burnt-labs/github-workflows/.github/workflows/phala-deploy.yml@<sha> # vX.Y.Z
    with:
      target: ${{ inputs.target }}
      operation: setup
    secrets: inherit
```

Setup reads every page of raw app inventory, including apps with no current VM
and retained VM names, before image publication and again before creation.
Any matching identity requires recovery rather than another creation. Invalid,
changing, incomplete or unavailable inventories fail closed. There is no
implicit delete, recreate or retry of a creation request.

The public `phala-setup-<target>-<run>-<attempt>` artifact records the returned
app/VM IDs, immutable image, source revision and requested infrastructure before
readiness polling. A timeout or failed health check retains a `pending` receipt;
only successful VM posture checks and HTTP health mark it `ready`. Artifact
upload and credential cleanup run after failure too. Preflight failures produce
no receipt. If creation fails before returning a valid identity, inspect the
platform inventory before retrying. Receipts contain no runtime credentials.
These checks establish deployment identity and availability, not attestation
verification; relying-party enrollment remains separate.

Setup and updates share the existing per-CVM concurrency group. Explicit setup
and update-only runs queue instead of canceling active work. Legacy `deploy`
calls retain their cancellation behavior, so pause automatic deployments while
performing first-time setup. No consumer pins are advanced automatically.

An image built elsewhere (a Nix or release pipeline of its own) is deployed
instead of built: policy names `image.repository` (`ghcr.io/<owner>/<image>`)
and drops `context`, `dockerfile` and `name`, and the caller passes the
`image-digest` input (`sha256:<64 hex>`). The flow then builds nothing, proves
the registry login pulls that exact digest, and renders it into the compose
exactly as it renders a built one. A digest without `image.repository`, or the
reverse, fails before anything is deployed.

`image.composeVariable` is substituted into the compose file before the deploy,
by digest, so the compose hash dstack measures names the exact image running. It
is not delivered to the CVM as an environment variable. The compose hash
therefore changes on every deploy and relying-party allowlists are re-pinned per
deploy.

The credential fields and `runtimeSecrets` select exact names from the target
GitHub Environment's inherited secrets; `runtimeVariables` selects exact names
from its variables. A missing declared value fails before build or deploy. The
registry password must be a durable read-package credential because Phala pulls
the private image again after the Actions job token expires.

The workflow's `deployment-url` output is the boundary for consumer-specific
orchestration. A caller that needs to store the URL or redeploy another service
does so in its own downstream job; the reusable workflow never mutates those
resources itself.

### Resealing an existing CVM

`operation: reseal` re-applies a CVM's sealed environment from the same policy and
restarts it, with no quality run, no image build and no compose change, so the
attested identity stays. Use it when a sealed value changed outside a deploy. The
usual case is a rotated registry password: Phala logs in to the registry only at
boot, so the next reboot stops at `pre-launch` with `docker login failed` until
the CVM is resealed.

One caller per repository covers every operation; offer the ones the repository
uses:

```yaml
name: Phala

on:
  workflow_dispatch:
    inputs:
      target:
        required: true
        type: choice
        options: [candidate, release]
      operation:
        required: true
        type: choice
        options: [update, reseal]

permissions:
  contents: read
  deployments: write
  packages: write

jobs:
  phala:
    uses: burnt-labs/github-workflows/.github/workflows/phala-deploy.yml@<sha> # vX.Y.Z
    with:
      target: ${{ inputs.target }}
      operation: ${{ inputs.operation }}
    secrets: inherit
```

Phala replaces the whole sealed environment and cannot read it back, so the
reseal writes exactly the names the CVM's compose allows (`allowed_envs`), each
from policy: `runtimeSecrets`, `runtimeVariables`, and `DSTACK_DOCKER_*` from
`image.registry`, `image.registryUsername` and `credentials.registryPasswordSecret`.
It fails closed when the CVM allows a name policy does not declare, when only
part of the registry login is sealed, or when a value is unset. Before sealing a
registry login it proves the login pulls every digest-pinned image the CVM uses
from that registry. Like setup and update it runs only by manual dispatch from
the default branch; it finds the one CVM named by the target, queues behind
deploys in the same per-CVM concurrency group, then restarts and health-checks it.

## Frontend builds

Cloudflare consumers can declare target-specific public build inputs and
checksummed private R2 static assets. See [public frontend build inputs](docs/frontend-build.md)
for the schema, credential boundary and limits.

### Environment configuration bundles for explicit Phala operations (legacy)

Explicit setup/update can resolve a protected environment's existing JSON
configuration secret without workstation credentials or consumer deployment
scripts. A target may declare `configuration` instead of static `setup`:

```jsonc
"configuration": {
  "secret": "SERVICE_CONFIG_JSON",
  "runtimeValues": {
    "SERVICE_ENV": { "value": "production" },
    "METRICS_URL": { "field": "metricsUrl", "https": true },
  },
},
```

The keys in runtimeValues must exactly match the top-level runtimeVariables
allowlist. The bundle must contain exactly osImage, instanceType, region and
all referenced fields. Infrastructure has no defaults. Values remain strings;
`https: true` rejects credentials, query/fragment and whitespace in URLs.
Only the declared bundle is parsed, and parse errors never disclose its body.
Legacy per-key policies and ordinary deploys are unchanged.

Both explicit operations require manual default-branch invocation. Update uses
the pinned modern API, validates existing infrastructure before mutation, and
refuses creation. They publish app-id and compose-hash outputs for a consumer's
public conformance check. Their build embeds GIT_SHA and requests provenance
and SBOM; the legacy deploy build inputs remain unchanged. Shared health checks
are availability checks. Consumer conformance jobs must verify their own service
source revision, compose identity and posture before accepting a rollout.
