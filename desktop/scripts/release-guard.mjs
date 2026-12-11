// First job of desktop-release.yml: refuses a `desktop-v*` tag before anything is built or any secret is used.
// A tag push runs the workflow file of the tagged commit whatever branch that commit is on, so these checks
// are not enough on their own: the `desktop-release` environment and the tag ruleset are what a workflow edit
// cannot remove (docs/architecture/desktop-release-review.md, section 8).
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DESKTOP_BRANCH = 'desktop/local-application';
export const REQUIRED_CHECKS = ['CI Gate', 'Journey Gate', 'Desktop Gate'];

/**
 * `firstParent` is the commits of `git rev-list --first-parent origin/desktop/local-application`. Plain
 * ancestry is not used: after a sync every `main` commit is an ancestor of the desktop branch, but a merge
 * brings it in as a second parent, so only the branch's own line of merges and commits is on this list.
 * `checkRuns` is the check runs GitHub holds for the commit.
 */
export function evaluate({ tag, sha, version, firstParent, checkRuns }) {
  const failures = [];
  if (!firstParent.includes(sha)) failures.push(`commit ${sha} is not on the first-parent history of ${DESKTOP_BRANCH}`);
  if (tag !== `desktop-v${version}`) failures.push(`tag ${tag} does not match desktop/package.json version ${version} (expected desktop-v${version})`);
  for (const name of REQUIRED_CHECKS) {
    const runs = checkRuns.filter((run) => run.name === name);
    if (!runs.some((run) => run.conclusion === 'success')) failures.push(`required check "${name}" did not succeed for ${sha}`);
  }
  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_REF_NAME: tag, GITHUB_SHA: sha, GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token } = process.env;
  const root = join(import.meta.dirname, '..');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  git('fetch', '--no-tags', 'origin', `+refs/heads/${DESKTOP_BRANCH}:refs/remotes/origin/${DESKTOP_BRANCH}`);
  const response = await fetch(`https://api.github.com/repos/${repository}/commits/${sha}/check-runs?per_page=100`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
  });
  if (!response.ok) throw new Error(`reading the check runs failed: ${response.status}`);
  const failures = evaluate({
    tag,
    sha,
    version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
    firstParent: git('rev-list', '--first-parent', `origin/${DESKTOP_BRANCH}`).split('\n'),
    checkRuns: (await response.json()).check_runs,
  });
  const lines = failures.length
    ? [`### Release refused for ${tag}`, ...failures.map((failure) => `- ${failure}`)]
    : [`### Release guard passed for ${tag}`, `- ${sha} is on the first-parent history of ${DESKTOP_BRANCH}`, `- required checks succeeded: ${REQUIRED_CHECKS.join(', ')}`];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  process.exit(failures.length ? 1 : 0);
}
