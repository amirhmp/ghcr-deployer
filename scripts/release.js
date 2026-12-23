// Release: bump the version, regenerate CHANGELOG.md with git-cliff, commit and tag.
//
//   npm run release                 bump decided from the commits since the last tag (git-cliff)
//   npm run release -- patch|minor|major   force the bump level
//   npm run release -- --dry-run    print the new version and changelog, change nothing
//   npm run release -- --no-git     update files only; no commit, no tag
//
// The version lives in package.json and package-lock.json. Pushing the resulting v* tag
// triggers .github/workflows/docker-publish.yml, which builds and pushes the image to GHCR.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const noGit = args.includes('--no-git');
const level = args.find((a) => ['patch', 'minor', 'major'].includes(a));
const PACKAGES = ['package.json', 'package-lock.json'];

const run = (cmd, cmdArgs) =>
  execFileSync(cmd, cmdArgs, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const cliff = (cliffArgs) => run('npx', ['--no-install', 'git-cliff', ...cliffArgs]);

const fail = (message) => {
  console.error(`release: ${message}`);
  process.exit(1);
};

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const readVersion = (file) => JSON.parse(readFileSync(join(root, file), 'utf8')).version;

function bump(version, by) {
  const [major, minor, patch] = version.match(SEMVER).slice(1).map(Number);
  if (by === 'major') return `${major + 1}.0.0`;
  if (by === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

// 1. Check the current version.
const current = readVersion('package.json');
if (!SEMVER.test(current)) fail(`package.json version "${current}" is not x.y.z`);

// 2. Refuse to release from a dirty tree (a release commit must contain only release changes).
if (!noGit && !dryRun && run('git', ['status', '--porcelain']) !== '') {
  fail('the working tree has uncommitted changes; commit or stash them first');
}

// 3. Decide the next version: forced level, otherwise git-cliff reads the commits.
let next;
if (level) {
  next = bump(current, level);
} else {
  const hasTag = run('git', ['tag', '--list', 'v*']) !== '';
  let suggested = '';
  // git-cliff bumps from the latest tag, so it can only decide once a release tag exists.
  if (hasTag) {
    try {
      suggested = cliff(['--bumped-version']).replace(/^v/, '');
    } catch (error) {
      fail(
        `git-cliff could not work out the next version (${error.stderr ?? error.message}); pass patch, minor or major`,
      );
    }
  }
  // First release (no tag yet): patch bump of the package.json version.
  next = SEMVER.test(suggested) && suggested !== current ? suggested : bump(current, 'patch');
}
if (!SEMVER.test(next)) fail(`invalid next version "${next}"`);
console.log(`release: ${current} -> ${next}`);

// 4. Changelog.
if (dryRun) {
  console.log(cliff(['--unreleased', '--tag', `v${next}`, '--strip', 'header']));
  process.exit(0);
}
for (const file of PACKAGES) {
  const path = join(root, file);
  const json = JSON.parse(readFileSync(path, 'utf8'));
  json.version = next;
  if (json.packages?.['']) json.packages[''].version = next; // package-lock.json root entry
  writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
}
cliff(['--tag', `v${next}`, '--output', 'CHANGELOG.md']);

// 5. Commit and tag.
if (noGit) {
  console.log('release: files updated (no commit, no tag)');
} else {
  run('git', ['add', 'CHANGELOG.md', ...PACKAGES]);
  run('git', ['commit', '-m', `chore(release): v${next}`]);
  run('git', ['tag', '-a', `v${next}`, '-m', `v${next}`]);
  console.log(`release: committed and tagged v${next}. Push with: git push --follow-tags`);
}
