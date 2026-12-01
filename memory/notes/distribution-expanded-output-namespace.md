---
title: Distribution output names are validated after tag expansion
type: gotcha
scope: scripts/validator-dist*.mjs
confidence: 1.0
sources: [69]
updated: 2026-12-01
---
Distribution filename templates do not establish output uniqueness: `x_{tag}.tar.gz` and `x_v1.tar.gz` are distinct templates but collide for tag `v1`.
`scripts/validator-dist.mjs` validates templates in `validateDistPolicy`, then `stage` expands every name and checks the entire output namespace before creating or writing output files.
Expanded names must satisfy the segment constraint, remain unique, and not equal generated `SHA256SUMS` or `BINARIES-SHA256SUMS`; `{tag}` can otherwise become a reserved name.
Preserve this preflight when changing packaging: checking templates alone or checking names while writing permits overwrite before rejection.
`tests/validator-dist.test.mjs` covers expanded duplicates with an empty-output assertion and a tag expanding to a reserved checksum filename.
