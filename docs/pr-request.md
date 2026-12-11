# PR request: fleet pull requests through a signed tag

`pr-request.yml` is the GitHub pull-request flow. A fleet bot asks for one
pull-request operation by pushing a signed tag. The flow checks the request
and carries it out with the job's own `GITHUB_TOKEN`. It exists because the
bots have no GitHub API token (ENG-2176, ENG-2181): they can push over SSH with
the fleet key, and a push is all this flow needs from them.

The flow never approves, requests changes on, or merges a pull request, and a
test scans `scripts/pr-request.mjs` to keep it that way.

## How a request travels

1. The bot builds an **orphan commit** whose tree is exactly one file,
   `.github/workflows/pr-request.yml`: the caller below. Its message is
   `pr-request <id>`.
2. It puts an **annotated tag** `pr/<id>` on that commit. The tag message is
   the request (format below).
3. It signs the commit and the tag with the fleet key and pushes the tag, alone,
   to the target repository. GitHub runs the workflow present in the pushed
   commit, so only the caller runs and no repository needs a file on its default
   branch. More than three tags in one push create no event; push one.
4. The caller hands the run to `pr-request.yml`, which:
   - **verify**: fetches the tag into an empty repository (not through
     `actions/checkout`, which would turn the annotated tag into a lightweight
     one), then checks it in the order of the refusal list below;
   - **run**: does exactly one operation;
   - **delete-tag** (always): deletes `refs/tags/pr/<id>`.

The bot-side helper `projects-pr-request` builds, signs and pushes requests and
reads the result from the webhook event spool.

## The caller

Never committed to a branch: it lives only in the orphan request commit. The
pin is the flow's release.

```yaml
name: PR request
on:
  push:
    tags: ["pr/**"]
permissions:
  contents: write
  pull-requests: write
jobs:
  request:
    uses: burnt-labs/github-workflows/.github/workflows/pr-request.yml@<sha> # vX.Y.Z
```

## Request format (v1)

- Id: `<bot>-<YYYYMMDDTHHMMSSZ>-<8 hex>`, for example
  `burntbot-20261211T030405Z-1a2b3c4d`. Tag name `pr/<id>`.
- Tag message: subject `pr-request v1 <op> <id>`, a blank line, then one JSON
  object, which is authoritative. The whole body is capped at 64 KiB; unknown
  keys are refused.

| op               | required                            | optional                       |
| ---------------- | ----------------------------------- | ------------------------------ |
| all              | `v` (=1), `id`, `repo`, `bot`, `op` | —                              |
| `open`           | `head`, `base`, `title`, `body`     | `draft` (bool, default `true`) |
| `edit`           | `pr`                                | `title`, `body` (at least one) |
| `ready`, `draft` | `pr`                                | —                              |
| `comment`        | `pr`, `body`                        | —                              |
| `reply`          | `pr`, `comment_id`, `body`          | —                              |
| `resolve`        | `pr`, `comment_id`                  | —                              |

- `repo` is `burnt-labs/<name>` and must be the repository the tag was pushed
  to. `bot` is one of `pr-request/policy.json`'s bots, and `id` starts with it.
- `title`: 1–256 characters, no control characters. `body`: at most 60000
  characters. `pr` and `comment_id`: positive integers.
- `head` (open): `work/<bot>/…`, the requesting bot's own branch.
- `base` (open): the repository's default branch, unless
  `pr-request/policy.json` lists the repository under `bases`. For
  `burnt-labs/xion` only `release/**` is allowed.
- The tagger date must be within 30 minutes in the past (5 in the future).

Free text travels only inside the JSON. The script reads it from git without a
shell and sends it to GitHub inside a JSON body; no workflow expression ever
sees it.

## Signatures

`pr-request/allowed_signers` holds exactly one key, the fleet key
(`SHA256:QUlKeXWiSXK1r6rCtC3OpwFmVoABDESbuNHqlmdyC5Q`). The tag and the commit
must both verify against it, decided on git's exit code: a key that is not
allowed still prints "Good … signature" before "No principal matched".

What this buys: the flow acts only on fleet requests, so a stray or forged
`pr/` tag from anyone else does nothing. It is not a new boundary. Anyone with
write access to a repository can already run a workflow of their own with
`GITHUB_TOKEN`; repository write access and the org's "Allow GitHub Actions to
create and approve pull requests" setting remain the boundary. `bot` is
self-declared: all bots share the key. Rotating it is a change to
`allowed_signers` and a release.

## Operations

The job holds `contents: write` (to delete the tag) and `pull-requests: write`.
Only `open` needs the org setting.

| op        | what it does                                                                                                      |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| `open`    | Head branch must exist and have no open pull request; opens one (draft by default).                               |
| `edit`    | Sets the title and/or body.                                                                                       |
| `ready`   | Marks a draft ready for review (no-op when already ready).                                                        |
| `draft`   | Converts back to draft (no-op when already a draft).                                                              |
| `comment` | Adds a conversation comment ending in `<!-- pr-request:<id> -->`; a request already carried out is a `duplicate`. |
| `reply`   | Replies to the review thread holding `comment_id`, with the same marker.                                          |
| `resolve` | Resolves the review thread holding `comment_id` (no-op when already resolved).                                    |

`edit`, `ready` and `draft` act only on open pull requests whose head is a
`work/<policy bot>/…` branch in the same repository. `comment`, `reply` and
`resolve` act on any open pull request in the repository.

## Refusals

A refusal fails the run with `::error title=pr-request refused::<reason>` and
the log line `pr-request: refused: <reason>[: detail]`. Details carry only ids
and numbers, never request text. In check order:

`bad_ref`, `not_annotated`, `sha_mismatch`, `bad_signature`,
`bad_commit_signature`, `not_orphan`, `bad_tree`, `bad_commit_message`,
`stale`, `bad_subject`, `bad_json`, `bad_version`, `unknown_op`, `bad_field`,
`id_mismatch`, `repo_mismatch`, `bot_unknown`, `head_not_bot_branch`,
`base_forbidden`, then at run time `head_missing`, `exists`, `pr_not_open`,
`pr_not_bot_branch`, `duplicate`, `comment_not_found`.

Any other failure is `pr-request: failed: <method> <path> -> <status>
<GitHub's message>`. `GitHub Actions is not permitted to create or approve pull
requests` there means the org (or repository) setting is off.

## CI on pull requests the flow opens

GitHub puts `pull_request` runs caused by `GITHUB_TOKEN` (opened, synchronize,
reopened) in an approval-required state, and other activity types start no run
at all. So:

- Runs for a freshly opened request PR wait for **Approve workflows to run**.
- The bot's next push to the head branch is its own (`crucible-burnt` over SSH),
  so CI runs normally from then on.
- `ready` through the flow starts no run, and the shared PR flows skip drafts.
  After `ready`, the bot pushes once more for them to run.
