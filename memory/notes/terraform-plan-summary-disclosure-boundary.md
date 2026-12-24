---
title: Terraform summaries deliberately omit plan text and string values
type: module
scope: "**/terraform*"
confidence: 0.99
sources: [81]
updated: 2026-12-24
---
The Terraform summary is a constrained projection, not a rendered plan: `renderSummary` in `scripts/terraform.mjs` iterates the policy's exact resource addresses and maps actions to fixed labels.
`changedAttributes` shows validated attribute names (otherwise `other`); values appear only when both sides are boolean, number or null, known, and not sensitive. Strings and compound values remain hidden even when Terraform marks them nonsensitive.
The CLI's `review` command calls `assertDeclared` before writing any summary; undeclared or deposed resources fail without printing their addresses. Destroy/replace is summarized before refusal.
The fingerprint still covers resource/output changes with values, variables and configuration, so omitted values remain part of the apply comparison.
`terraform.yml` captures plan/show/apply output to a runner-local log; failures expose only bounded, deduplicated error headings through `errorHeadings`, not the full log.
Preserve this disclosure boundary when improving diagnostics; `tests/terraform.test.mjs` checks injected plan text and verifies an undeclared resource leaves the summary unchanged.
Related approval boundary: [[terraform-live-approval-gate]].
