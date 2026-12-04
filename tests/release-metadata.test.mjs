import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import {
  bumpFromCommits,
  nextReleaseVersion,
} from "../scripts/release-metadata.mjs";

test("release metadata preserves repository-wide tags by default", () => {
  assert.equal(nextReleaseVersion("1.0.0", []), "1.0.1");
  assert.equal(nextReleaseVersion("1.0.0", ["v1.4.2"]), "1.4.3");
});

test("release metadata isolates app-prefixed release histories", () => {
  assert.equal(
    nextReleaseVersion(
      "1.0.0",
      ["v9.0.0", "burnt-v2.3.4", "screening-v7.8.9"],
      "burnt",
    ),
    "2.3.5",
  );
  assert.equal(
    nextReleaseVersion(
      "1.0.0",
      ["v9.0.0", "burnt-v2.3.4", "screening-v7.8.9"],
      "screening",
    ),
    "7.8.10",
  );
});

test("release metadata treats prefixes as literal text", () => {
  assert.equal(
    nextReleaseVersion("1.0.0", ["webX-v9.9.9", "web.+-v2.3.4"], "web.+"),
    "2.3.5",
  );
});

test("bump levels move the right component and reset the ones below", () => {
  assert.equal(nextReleaseVersion("0.0.0", ["v1.4.2"], "", "patch"), "1.4.3");
  assert.equal(nextReleaseVersion("0.0.0", ["v1.4.2"], "", "minor"), "1.5.0");
  assert.equal(nextReleaseVersion("0.0.0", ["v1.4.2"], "", "major"), "2.0.0");
});

test("bump defaults to patch, so existing repositories do not move", () => {
  assert.equal(nextReleaseVersion("1.0.0", ["v1.4.2"]), "1.4.3");
  assert.throws(
    () => nextReleaseVersion("1.0.0", [], "", "huge"),
    /bump must be major, minor, or patch/,
  );
});

test("conventional commits decide the bump", () => {
  assert.equal(bumpFromCommits(["fix: a thing"]), "patch");
  assert.equal(bumpFromCommits(["feat: a thing"]), "minor");
  assert.equal(bumpFromCommits(["feat(scope): a thing"]), "minor");
  assert.equal(bumpFromCommits(["feat!: a thing"]), "major");
  assert.equal(bumpFromCommits(["fix(scope)!: a thing"]), "major");
  assert.equal(
    bumpFromCommits(["fix: a thing\n\nBREAKING CHANGE: it moved"]),
    "major",
  );
  assert.equal(
    bumpFromCommits(["fix: a thing\n\nBREAKING-CHANGE: it moved"]),
    "major",
  );
});

test("the highest bump in the set wins", () => {
  assert.equal(bumpFromCommits(["fix: a", "feat: b", "chore: c"]), "minor");
  assert.equal(bumpFromCommits(["fix: a", "feat: b", "refactor!: c"]), "major");
});

test("records that start with git log's entry newline keep their subject", () => {
  // `git log --format=%B%x00` output split on NUL: every record after the
  // first starts with the newline git ends the previous entry with.
  assert.equal(bumpFromCommits(["fix: a\n", "\nfeat: b\n", "\n"]), "minor");
  assert.equal(bumpFromCommits(["fix: a\n", "\nrefactor!: b\n"]), "major");
});

test("unconventional commits are a patch, never a failure", () => {
  // A repository opting in still has old commits. Refusing to compute a
  // version because someone wrote "wip" is a worse failure than under-bumping,
  // and under-bumping is the safe direction: `^1.2` is not broken by 1.2.4.
  assert.equal(
    bumpFromCommits(["wip", "", "   ", "Merge pull request #3"]),
    "patch",
  );
  assert.equal(bumpFromCommits([]), "patch");
  assert.equal(bumpFromCommits([null, undefined, 42]), "patch");
});

test("BREAKING CHANGE only counts as a footer, not in a subject", () => {
  // Otherwise "docs: explain the BREAKING CHANGE: policy" cuts a major.
  assert.equal(
    bumpFromCommits(["docs: explain BREAKING CHANGE: policy"]),
    "patch",
  );
});

/**
 * Run npm-main.yml's own "Read commits since the last release" step in a real
 * repository, then release-metadata.mjs on the file it wrote, as the metadata
 * step does. `git log --format=%B%x00` ends every entry with a newline, so
 * every record after the first starts with one; reading that record's subject
 * as an empty first line made every commit but the newest a patch.
 */
function conventionalBumpFromRepository(t, subjects) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-metadata-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repository = path.join(root, "repository");
  fs.mkdirSync(repository);
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const git = (...args) => {
    const result = spawnSync("git", args, {
      cwd: repository,
      env: gitEnv,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q");
  fs.writeFileSync(
    path.join(repository, "package.json"),
    JSON.stringify({ version: "0.7.0" }),
  );
  git("add", "package.json");
  git("commit", "-q", "-m", "chore: seed release");
  git("tag", "types-v0.7.0");
  // Oldest first, so the last subject is the newest commit (the head).
  for (const subject of subjects) {
    git("commit", "-q", "--allow-empty", "-m", subject);
  }
  fs.writeFileSync(path.join(root, "release-tags.txt"), "types-v0.7.0\n");

  const workflow = parse(
    fs.readFileSync(".github/workflows/npm-main.yml", "utf8"),
  );
  const step = workflow.jobs.metadata.steps.find(
    (step) => step.name === "Read commits since the last release",
  );
  const read = spawnSync("bash", ["-e", "-c", step.run], {
    cwd: repository,
    env: {
      ...gitEnv,
      RUNNER_TEMP: root,
      RELEASE_PREFIX: "types",
      VERSION_STRATEGY: "conventional",
    },
    encoding: "utf8",
  });
  assert.equal(read.status, 0, read.stderr);

  const output = path.join(root, "output");
  const metadata = spawnSync(
    process.execPath,
    [path.resolve("scripts/release-metadata.mjs")],
    {
      cwd: repository,
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        GITHUB_RUN_NUMBER: "7",
        RELEASE_PREFIX: "types",
        RELEASE_TAGS: "types-v0.7.0",
        VERSION_STRATEGY: "conventional",
        COMMIT_MESSAGES_FILE: path.join(root, "commit-messages.txt"),
      },
      encoding: "utf8",
    },
  );
  assert.equal(metadata.status, 0, metadata.stderr);
  return Object.fromEntries(
    fs
      .readFileSync(output, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=")),
  );
}

test("a feat below the head of npm-main's commit range cuts a minor", (t) => {
  const outputs = conventionalBumpFromRepository(t, [
    "chore: tidy",
    "feat(registry): add a thing",
    "fix: a thing",
  ]);
  assert.equal(outputs.bump, "minor");
  assert.equal(outputs["release-tag"], "types-v0.8.0");
});

test("a breaking change below the head of npm-main's commit range cuts a major", (t) => {
  const outputs = conventionalBumpFromRepository(t, [
    "refactor!: move the registry",
    "fix: a thing",
  ]);
  assert.equal(outputs.bump, "major");
  assert.equal(outputs["release-tag"], "types-v1.0.0");
});

test("a BREAKING CHANGE footer below the head of the range cuts a major", (t) => {
  const outputs = conventionalBumpFromRepository(t, [
    "refactor: move the registry\n\nBREAKING CHANGE: the path changed",
    "fix: a thing",
  ]);
  assert.equal(outputs.bump, "major");
});

test("a range of fixes stays a patch", (t) => {
  const outputs = conventionalBumpFromRepository(t, [
    "chore: tidy",
    "fix: a thing",
  ]);
  assert.equal(outputs.bump, "patch");
  assert.equal(outputs["release-tag"], "types-v0.7.1");
});
