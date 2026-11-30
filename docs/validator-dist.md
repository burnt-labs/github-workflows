# Validator distribution

`validator-dist.yml` hands built release binaries to validators through the
validator distribution service (`burnt-labs/xion-validator-dist`: a Worker over
a private R2 bucket, `https://validators.xion.burnt.com`). It is the one entry
flow for that platform; its first operation is `publish`, and a later need
(for example `revoke`) becomes another operation here, not another workflow.

A caller job is this, with the build job it depends on uploading the binaries
as run artifacts:

```yaml
publish-validators:
  needs: [build-linux]
  uses: burnt-labs/github-workflows/.github/workflows/validator-dist.yml@<sha> # vX.Y.Z
  secrets: inherit
```

## dist-policy.jsonc

```jsonc
{
  "schemaVersion": 1,
  // The only repository allowed to publish. Any other repository, a branch or a
  // pull request is refused before the credential is read.
  "repository": "burnt-labs/xion_private",
  "baseUrl": "https://validators.xion.burnt.com", // a bare https origin
  "adminId": "ci", // the Worker's admin token id
  // GitHub secret holding that admin token. Selected by name at the last step.
  "adminTokenSecret": "VALIDATOR_DIST_ADMIN_TOKEN",
  // Real GitHub Environment; give it required reviewers to gate publication.
  "githubEnvironment": "validator-release",
  // Anchored regular expression the release tag must match.
  "tagPattern": "^v[0-9]+\\.[0-9]+\\.[0-9]+-sec(-rc[0-9]+)?$",
  // Which run artifacts to download.
  "artifactPattern": "xiond-linux-*",
  "files": [
    {
      "source": "xiond-linux-amd64", // exact file name inside the artifacts
      "name": "xiond_{tag}_linux_amd64.tar.gz", // {tag} is the only placeholder
      "archive": "tar.gz", // or "none"
      "member": "xiond", // the one executable inside the archive
    },
  ],
}
```

## What `publish` does

1. `policy` job: the operation must be `publish`, the repository, tag type and
   tag must match policy. No credential is available here.
2. `publish` job, in the policy's GitHub Environment (approval gate), serialized
   per repository and tag, never cancelled:
   - download the run's artifacts matching `artifactPattern`;
   - package each `file` (a reproducible `tar.gz`: sorted, uid/gid 0, fixed
     mtime, `gzip -n`, so two runs give the same bytes), refusing a missing or
     ambiguous source and anything over 95 MB (a Worker request body is capped
     at 100 MB);
   - write `SHA256SUMS` over what is uploaded and `BINARIES-SHA256SUMS` over the
     archived binaries;
   - `PUT` every file under `<tag>/`, then check each object's size with `HEAD`
     and re-download `SHA256SUMS` to compare its hash;
   - print the SHA-256 of `SHA256SUMS` in the job summary: announce it out of
     band.

Releases on the service are immutable. A re-run over identical bytes passes
("unchanged"); a different file under an existing name fails.

## Credential boundary

The admin token is read from the secret the policy names, in the environment of
the last step only, and only by the pinned central bundle. Callers pass
`secrets: inherit`; nothing else is selected. No consumer command, dependency
install or log line receives it.

Rebuild `scripts/validator-dist.bundle.mjs` with `pnpm build` after changing
`scripts/validator-dist.mjs` or its CLI, and point the workflow's tools
checkout at the commit that contains the new bundle (a separate commit).
