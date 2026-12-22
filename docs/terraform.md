# Terraform plans

`terraform.yml` plans a Terragrunt stack on a pull request and shows the plan in
the job summary. Its only operation is `plan`. It never applies, and it takes no
lock. An apply in Actions would be a second operation here, not another workflow.

A caller:

```yaml
name: Terraform
on:
  pull_request:
    paths: [environments/master/aws/example/**, aws/example/**]
permissions:
  contents: read
  id-token: write
jobs:
  plan:
    uses: burnt-labs/github-workflows/.github/workflows/terraform.yml@<sha> # vX.Y.Z
    with:
      stack: example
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
    },
  },
}
```

The Terraform and Terragrunt versions come from `.terraform-version` and
`.terragrunt-version` at the root of the consumer repository.

## The plan role

The plan runs the pull request's code with this role, so anyone who can push a
branch can use everything the role allows. Give it only:

- `s3:GetObject` on the stack's one state object, with an explicit deny on every
  other object and on every write;
- the read calls that refresh the stack's own resources.

Its trust policy names `repo:<owner>/<repository>:pull_request` as the exact
`sub`. The state object must exist first. Without `s3:ListBucket` on the whole
bucket, S3 answers 403 for a missing object, and Terraform stops.

## What fails the job

- An event other than `pull_request`, or a branch in a fork.
- A policy with an unknown field, or a stack that is not in it.
- A plan that destroys or replaces a resource. The summary still shows the plan.

Terraform masks values it knows are sensitive. Other values in the plan are
readable by everyone who can read the repository's Actions runs.
