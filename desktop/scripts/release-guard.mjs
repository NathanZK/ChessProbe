// First job of desktop-release.yml: refuses a release before anything is built or any secret is used.
// The release is started by hand (`workflow_dispatch`) from the desktop branch; `RELEASE_REF` names the commit or
// the `desktop-v*` tag to release. These checks live in the workflow's own file, so they are not enough on their
// own: the branch protection (pull requests only, administrators included) is what stops an edited guard from
// reaching the desktop branch (docs/architecture/desktop.md, "Releasing").
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DESKTOP_BRANCH = 'desktop/local-application';
export const DESKTOP_MANIFEST = 'desktop/package.json';
const COMMIT = /^[0-9a-f]{40}$/;
const TAG = /^desktop-v[0-9A-Za-z.+-]+$/;

/**
 * `ref` is the 40-character commit or the tag the person chose, `sha` what it resolves to, `isTag` whether it names
 * a tag, `workflowRef` the ref the run was started from. `firstParent` is the commits of
 * `git rev-list --first-parent origin/desktop/local-application`. Plain ancestry is not used: after a sync every
 * `main` commit is an ancestor of the desktop branch, but a merge brings it in as a second parent, so only the
 * branch's own line of merges and commits is on this list.
 * The first-parent list also holds the `main` history the branch was cut from, which predates the desktop application,
 * so history alone does not say a commit contains it: `hasDesktopApp` is whether the commit has `desktop/package.json`.
 * It is required, and a missing value counts as false.
 * No check results are read: a merge commit has none of its own. The release run validates the commit itself.
 */
export function evaluate({ ref, sha, isTag, version, firstParent, workflowRef, hasDesktopApp }) {
  const failures = [];
  if (workflowRef !== `refs/heads/${DESKTOP_BRANCH}`) failures.push(`the run was started from ${workflowRef}, not ${DESKTOP_BRANCH}`);
  if (!COMMIT.test(ref) && !TAG.test(ref)) failures.push(`"${ref}" is neither a 40-character commit nor a desktop-v* tag`);
  if (!sha) return [...failures, `"${ref}" does not name a commit`];
  if (!firstParent.includes(sha)) failures.push(`commit ${sha} is not on the first-parent history of ${DESKTOP_BRANCH}`);
  if (hasDesktopApp !== true) failures.push(`commit ${sha} does not contain ${DESKTOP_MANIFEST}, so it is not a commit of the desktop application`);
  if (isTag && ref !== `desktop-v${version}`) failures.push(`tag ${ref} does not match desktop/package.json version ${version} (expected desktop-v${version})`);
  return failures;
}

/** Whether `commit` has `file`, read from git's object store (no checkout needed). */
export function commitHasFile(commit, file, cwd) {
  try {
    execFileSync('git', ['cat-file', '-e', `${commit}:${file}`], { stdio: 'ignore', cwd });
    return true;
  } catch {
    return false;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { RELEASE_REF: ref = '', GITHUB_REF: workflowRef } = process.env;
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
  const tryGit = (...args) => { try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  git('fetch', '--no-tags', 'origin', `+refs/heads/${DESKTOP_BRANCH}:refs/remotes/origin/${DESKTOP_BRANCH}`);
  const isTag = TAG.test(ref);
  if (isTag) tryGit('fetch', '--no-tags', 'origin', `+refs/tags/${ref}:refs/tags/${ref}`);
  const safe = COMMIT.test(ref) || isTag;
  const sha = safe ? tryGit('rev-parse', '--verify', '--quiet', `${ref}^{commit}`) : '';
  const version = sha ? JSON.parse(tryGit('show', `${sha}:desktop/package.json`) || '{}').version : undefined;
  const failures = evaluate({
    ref,
    sha,
    isTag,
    version,
    firstParent: git('rev-list', '--first-parent', `origin/${DESKTOP_BRANCH}`).split('\n'),
    workflowRef,
    hasDesktopApp: sha ? commitHasFile(sha, DESKTOP_MANIFEST) : false,
  });
  const lines = failures.length
    ? [`### Release refused for ${ref}`, ...failures.map((failure) => `- ${failure}`)]
    : [`### Release guard passed for ${ref}`, `- ${sha} is on the first-parent history of ${DESKTOP_BRANCH}`, `- it contains ${DESKTOP_MANIFEST}`, `- version ${version}`];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  if (!failures.length && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\nversion=${version}\n`);
  process.exit(failures.length ? 1 : 0);
}
