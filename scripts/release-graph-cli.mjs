import fs from "node:fs";
import process from "node:process";
import {
  driftReport,
  loadGraph,
  renderMarkdown,
  summarize,
} from "./release-graph.mjs";

// Read-only GitHub and npm registry access for the drift report. The token is
// read from the environment and only ever sent to api.github.com.
function liveSource(token) {
  const github = async (route, accept = "application/vnd.github+json") => {
    const response = await fetch(`https://api.github.com${route}`, {
      headers: {
        accept,
        "x-github-api-version": "2022-11-28",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    if (response.status === 404) return null;
    if (!response.ok)
      throw new Error(
        `GitHub ${route.split("?")[0]} returned ${response.status}`,
      );
    return accept.endsWith("raw") ? response.text() : response.json();
  };
  return {
    async npmDistTags(name) {
      const response = await fetch(
        `https://registry.npmjs.org/-/package/${name.replace("/", "%2f")}/dist-tags`,
      );
      if (!response.ok)
        throw new Error(
          `npm dist-tags for ${name} returned ${response.status}`,
        );
      return response.json();
    },
    async repository(owner, repo) {
      const info = await github(`/repos/${owner}/${repo}`);
      if (!info) throw new Error(`${owner}/${repo} is not readable`);
      const commit = await github(
        `/repos/${owner}/${repo}/commits/${encodeURIComponent(info.default_branch)}`,
      );
      const tree = await github(
        `/repos/${owner}/${repo}/git/trees/${commit.sha}?recursive=1`,
      );
      if (tree.truncated)
        throw new Error(`${owner}/${repo} tree is too large to list`);
      return {
        sha: commit.sha,
        branch: info.default_branch,
        archived: info.archived,
        paths: new Set(tree.tree.map((entry) => entry.path)),
      };
    },
    async file(owner, repo, sha, path) {
      const content = await github(
        `/repos/${owner}/${repo}/contents/${path}?ref=${sha}`,
        "application/vnd.github.raw",
      );
      if (content === null) throw new Error(`${repo}/${path} is not readable`);
      return content;
    },
    async latestRelease(owner, repo) {
      const release = await github(`/repos/${owner}/${repo}/releases/latest`);
      return release && { tag: release.tag_name };
    },
    async tagCommit(owner, repo, tag) {
      const commit = await github(
        `/repos/${owner}/${repo}/commits/${encodeURIComponent(tag)}`,
      );
      if (!commit) throw new Error(`${repo} tag ${tag} not found`);
      return commit.sha;
    },
  };
}

try {
  const [command, ...flags] = process.argv.slice(2);
  if (command !== "drift" || flags.some((f) => !["--json"].includes(f)))
    throw new Error("usage: release-graph-cli.mjs drift [--json]");
  const graph = loadGraph(
    process.env.RELEASE_GRAPH_PATH || "release-graph.jsonc",
  );
  const report = await driftReport(
    graph,
    liveSource(process.env.GH_TOKEN || process.env.GITHUB_TOKEN),
  );
  const markdown = renderMarkdown(report);
  process.stdout.write(
    flags.includes("--json")
      ? JSON.stringify(report, null, 2) + "\n"
      : markdown,
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  // Drift is the report's content, not a failure. A check that could not run
  // is: the graph no longer matches the repositories and must be fixed.
  if (summarize(report).error) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
