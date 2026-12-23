# Terraform plans and applies

`terraform.yml` runs a Terragrunt stack through two operations:

- `plan`, on a pull request: after an approver has approved the exact commit,
  plans the stack with a read-only role. The job summary shows what changes in
  the stack's declared resources, and the plan's fingerprint. It takes no lock.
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
  pull-requests: read # the approval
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
      // Every resource the stack manages, by exact Terraform address. A plan
      // that covers any other resource is refused.
      "resources": ["aws_kms_key.example", "aws_kms_alias.example"],
      "apply": {
        "awsRoleArn": "arn:aws:iam::123456789012:role/terraform-example-github-apply",
        "githubEnvironment": "aws-example",
        // GitHub logins that may approve a commit and start an apply.
        "approvers": ["a-person"],
      },
    },
  },
}
```

The Terraform and Terragrunt versions come from `.terraform-version` and
`.terragrunt-version` at the root of the consumer repository.

## Review before anything runs

The first run on a new commit fails and says whose approval it waits for. An
approver reads the commit, approves the pull request, and re-runs the failed
job. Only then is the commit checked out.

Each job asks GitHub for the approval before it checks out the commit, and again
right before it takes AWS credentials. It asks on every attempt, because a re-run
keeps the event payload and the finished jobs of the first one. A plan needs all
of these:

- an approval, by a person that the stack's `approvers` on the **default branch**
  names, whose commit is exactly the commit of this run. The author does not
  count, and a pull request cannot add its own approvers;
- no later dismissal, and no approver who requests changes;
- a pull request that is open, targets the default branch, and still has this
  commit as its head. The job runs that head, not GitHub's merge of it.

An apply needs the same approval for the pull request whose merge is the newest
commit of the default branch, and the merged files must equal the approved ones.
So bring the pull request up to date before it is approved, and apply before
anything else merges. Otherwise a new reviewed pull request is needed.

If GitHub does not answer, the job stops. A new stack can be planned only after
its policy entry is on the default branch.

## The approval gate in AWS

Environment protection with required reviewers needs GitHub Enterprise on a
private repository. This flow works without it, but a check in a workflow only
holds if AWS refuses every other workflow. AWS STS can check these GitHub claims
by name in a role's trust policy (the GitHub tab under "Available keys for AWS
OIDC federation" in the
[IAM condition key reference](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html)).

Both roles:

- `job_workflow_ref`: this workflow at the exact revision the caller pins. A
  wildcard would accept a revision without the review check, which a pull request
  can pin.

The plan role:

- `sub`: `repo:<owner>/<repository>:pull_request`.

The apply role:

- `sub`: `repo:<owner>/<repository>:environment:<githubEnvironment>`, with the
  default branch as the environment's only deployment branch;
- `ref`: `refs/heads/<default branch>`;
- `actor_id`: the approver's permanent GitHub ID.

A new pin therefore needs both trust policies to change with it.

The review and the apply identify a GitHub account, not a person. Anyone who holds
a token of an approver's account that can review or start workflows passes.

## The plan role

The plan runs the approved commit with this role. Give it only:

- `s3:GetObject` on the stack's one state object, with an explicit deny on every
  other object and on every write;
- the read calls that refresh the stack's own resources.

The state object must exist first. Without `s3:ListBucket` on the whole bucket,
S3 answers 403 for a missing object, and Terraform stops.

## What the summary shows

For each address in `resources`: the action and the names of the attributes that
change. Values appear only for booleans, numbers and nulls. Read the others in the
approved commit. The summary holds no other text of the plan, and Terraform's
output is not printed. A failed step shows only the headings of its errors.

The fingerprint covers what the summary leaves out. It is a SHA-256 over every
resource and output change with its values, the input variables and the
configuration.

## What stops a run

- A missing, stale or withdrawn approval, as above.
- A plan outside `pull_request`, or for a branch in a fork.
- An apply outside `workflow_dispatch` on the default branch, or by a person the
  stack does not name.
- A policy with an unknown field, or a stack that is not in it.
- A plan that covers a resource the policy does not list.
- A plan that destroys or replaces a resource, in both operations. The summary
  still shows it.
- An apply whose plan is not the reviewed one.
