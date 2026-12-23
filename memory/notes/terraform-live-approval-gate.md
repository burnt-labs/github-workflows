---
title: Terraform approval is revalidated live on every job attempt
type: module
scope: "**/terraform*"
confidence: 0.99
sources: [81]
updated: 2026-12-23
---
`terraform.yml` invokes the pinned central bundle's `approval` command before consumer checkout in every job; plan and apply invoke it again immediately before AWS credentials.
These checks must remain job-local: rerunning only plan or apply reuses the completed policy job, and the original event payload is stale.
`assertHumanReview` in `scripts/terraform.mjs` fetches approvers from the default branch's policy each time, rather than trusting the checked-out revision's approver list.
`approversOf` deliberately validates only that list, allowing reviewed changes to other policy fields without requiring the default branch to have the newer schema fields.
Reviews must approve the exact PR head; the author does not count, latest non-comment verdicts govern, and any approver's change request blocks execution.
Plan also requires the live PR head to equal `SOURCE_COMMIT`, which is the PR head SHA rather than GitHub's synthetic merge SHA; GitHub API errors fail closed in `scripts/terraform-cli.mjs`.
`tests/terraform.test.mjs` covers withdrawn approvals on a repeated invocation and default-branch authority. Preserve these live checks when rearranging jobs or checkout steps.
