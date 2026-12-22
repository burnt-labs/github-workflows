# Terraform plans and applies

`terraform.yml` runs a Terragrunt stack through two operations:

- `plan`, on a pull request: plans the stack with a read-only role. The job
  summary shows the plan and its fingerprint. It takes no lock.
- `apply`, on a manual run from the default branch: plans again with the lock,
  stops unless the fingerprint is the reviewed one, and applies that plan file.
  It then requires an empty plan.

A caller:

```yaml
name: Terraform
on:
  pull_request:
    paths: [environments/master/aws/example/**, aws/example/**]
  workflow_dispatch:
    inputs:
      reviewed-plan:
        description: Fingerprint of the plan you reviewed
        required: true
        type: string
permissions:
  contents: read
  id-token: write
jobs:
  example:
    uses: burnt-labs/github-workflows/.github/workflows/terraform.yml@<sha> # vX.Y.Z
    with:
      stack: example
      operation: ${{ github.event_name == 'workflow_dispatch' && 'apply' || 'plan' }}
      reviewed-plan: ${{ inputs.reviewed-plan }}
```

Do not pass `secrets: inherit`. The flow reads no secret.

## terraform-policy.jsonc

```jsonc
{
  "schemaVersion": 1,
  "stacks": {
    "example": {
      // Holds the stack's terragrunt.hcl.
      "workingDirectory": "environments/master/aws/example",
      "awsRegion": "us-east-1",
      // Read-only role, assumed through GitHub OIDC.
      "awsPlanRoleArn": "arn:aws:iam::123456789012:role/terraform-example-github-plan",
      // Optional. Set it when the provider block names an AWS profile.
      "awsProfile": "example-master",
      // Optional. Without it the stack cannot be applied through this flow.
      "apply": {
        "awsRoleArn": "arn:aws:iam::123456789012:role/terraform-example-github-apply",
        "githubEnvironment": "aws-example",
        // GitHub logins that may start an apply.
        "approvers": ["a-person"],
      },
    },
  },
}
```

The Terraform and Terragrunt versions come from `.terraform-version` and
`.terragrunt-version` at the root of the consumer repository.

## The approval gate

Environment protection with required reviewers needs GitHub Enterprise on a
private repository. This flow works without it: the person who approves starts
the apply and passes the fingerprint of the plan they read. Enforce that in AWS,
not only here. AWS STS can check these GitHub claims by name in the apply role's
trust policy (the GitHub tab under "Available keys for AWS OIDC federation" in the
[IAM condition key reference](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html)):

- `sub`: `repo:<owner>/<repository>:environment:<githubEnvironment>`, with the
  default branch as the environment's only deployment branch;
- `ref`: `refs/heads/<default branch>`;
- `job_workflow_ref`: this workflow at the revision the caller pins;
- `actor_id`: the approver's permanent GitHub ID.

`actor_id` stays the same when another person re-runs a job, so the apply job
also checks who started each attempt. The gate identifies a GitHub account. Anyone who
holds a token of that account that can start workflows passes it.

## The plan role

The plan runs the pull request's code with this role, so anyone who can push a
branch can use everything the role allows. Give it only:

- `s3:GetObject` on the stack's one state object, with an explicit deny on every
  other object and on every write;
- the read calls that refresh the stack's own resources.

Its trust policy names `repo:<owner>/<repository>:pull_request` as the exact
`sub`. The state object must exist first. Without `s3:ListBucket` on the whole
bucket, S3 answers 403 for a missing object, and Terraform stops.

## What stops a run

- A plan outside `pull_request`, or for a branch in a fork.
- An apply outside `workflow_dispatch` on the default branch, or by a person the
  stack does not name.
- A policy with an unknown field, or a stack that is not in it.
- A plan that destroys or replaces a resource, in both operations. The summary
  still shows the plan.
- An apply whose plan is not the reviewed one. The fingerprint is a SHA-256 over
  every resource and output change with its values, the input variables and the
  configuration.

Terraform masks values it knows are sensitive. Other values in the plan are
readable by everyone who can read the repository's Actions runs.
