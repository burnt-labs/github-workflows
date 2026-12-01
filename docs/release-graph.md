# Release graph and drift report

`release-graph.jsonc` at the repository root records which burnt-labs
repositories publish what, and which repositories consume it. The drift report
reads it, checks every edge that has a `check` against the live registry and the
consumer's default branch, and prints which consumers are behind. It writes
nothing.

First scope: the xion chain tree and the xion.js tree.

## The graph

- **Nodes** are publishing repositories and their artifacts: `npm` packages
  (with the dist-tag they release to, `latest` unless `track` says otherwise)
  and `github-release`.
- **Edges** name a consumer and how it is updated:
  - `dispatch`: a workflow in the origin runs or dispatches the consumer.
  - `bump-pr`: a pin in the consumer needs a pull request. These move through
    the consumer's own Dependabot configuration. Workflows here never commit or
    push (see AGENTS.md, "Invariants"), so there is no bump operation.
  - `manual`: a person acts, such as merging the Homebrew cask PR.
- **Checks** say how to read the consumer's pin:
  - `npm`: the `package.json` files that depend on the artifact, and the nearest
    lockfile above each one (pnpm, npm, yarn and `bun.lock`; `bun.lockb` is
    binary and is reported as unknown).
  - `cask`: the `version` line of a Homebrew cask against the origin's latest
    release.
  - `cargo-git-rev`: a crate pinned by `rev` against the commit of the origin's
    latest release tag.

A `bump-pr` edge must have a check; otherwise nothing could report its drift.
Edges without a check are listed as `unchecked`, so the report also says what it
does not cover.

## Statuses

| Status        | Meaning                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------- |
| `pin-behind`  | The spec excludes the published version. Only a change to the spec moves it.              |
| `lock-behind` | The spec admits it, but the lockfile still resolves an older version somewhere.           |
| `current`     | The spec, and the lockfile where there is one, already resolve the published version.     |
| `unknown`     | The spec or the lockfile cannot be read.                                                  |
| `local`       | A `workspace:`, `file:` or git spec; not a registry pin.                                  |
| `error`       | The graph no longer matches the repository (file moved, dependency removed, no dist-tag). |

A row marked "pin sorts above published" has a pin whose semver floor is higher
than the published version. Dependabot and `npm update` never propose a lower
version, so those consumers need a hand-made PR. `@burnt-labs/xion-types` is in
this state: consumers pin `30.0.0-rc1` and similar, while the releases built
from xion v33 are `0.33.x`.

The lockfile is read whole, not per workspace, so in a monorepo a `lock-behind`
row means at least one workspace or transitive dependency still installs the
older version. An exact pin is `current` once the lockfile also resolves the
published version; one whose lockfile holds only older resolutions is
`lock-behind`.

Specs are matched with npm's range rules: a range admits a prerelease only on
the version tuple of a prerelease it names, so `^25.0.2` excludes `25.1.0-rc.1`
and that row is `pin-behind`.

## Running it

```sh
GH_TOKEN=$(gh auth token) node scripts/release-graph-cli.mjs drift
GH_TOKEN=$(gh auth token) node scripts/release-graph-cli.mjs drift --json
```

The token needs read access to every consumer in the graph, which includes
private repositories. The report goes to stdout, and to the job summary when
`GITHUB_STEP_SUMMARY` is set. It exits 1 when any check errors (the graph has to
be fixed) and 0 otherwise; drift is the report's content, not a failure.

## Not here yet

No workflow runs the report. Where the cascade's entry flow lives, and which
credential it reads consumer repositories with, is an open decision (a GitHub
App installation token is the target; no personal token).
