---
title: Backup preview is bound to one EarnOS caller identity
type: module
scope: .github/workflows/ear4810-backup-preview.yml
confidence: 0.99
sources: [78]
updated: 2026-12-17
---
The reusable preview job authorizes the caller context, not this workflow repository's identity.
Its job-level guard requires `earn-os/earnos`, `workflow_dispatch`, `refs/heads/main`, and the exact caller workflow ref `earn-os/earnos/.github/workflows/beta-accounts-backup-preview.yml@refs/heads/main` together (lines 23–27).
The workflow exposes only `workflow_call`; manual dispatch belongs to that consumer caller.
Checkout uses `github.sha` without a repository override, then executes the consumer's `@earnos/data-ops` backup-preview entrypoint (lines 35–38, 62–65).
Review caller renames or trigger/ref changes against this exact guard; changing only the consumer can silently skip the preview job.
