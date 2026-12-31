---
title: Changesets registry verification must run after failed publishes
type: module
scope: .github/workflows/npm-changesets.yml
confidence: 0.99
sources: [82]
updated: 2026-12-31
---
`post-publish-command` is an optional registry-state check, not a success-only publish suffix.
Multi-package npm publishing is nontransactional; a failed command can leave some versions live and others missing.
The final `Verify the published packages` step uses `always()` plus a Changesets failure or `published == 'true'`, and skips when the input is empty.
A skipped Changesets step satisfies neither outcome condition; successful nonpublishing runs also skip verification.
Keep the check directly after the Changesets step and preserve failure-path execution; appending it to the publish shell command would skip it on failure.
Its exit status can fail the job, and the step does not explicitly receive `GITHUB_TOKEN`.
`tests/workflows.test.mjs` asserts the placement, outcome guards, optional input, and absence of an explicit token environment.
