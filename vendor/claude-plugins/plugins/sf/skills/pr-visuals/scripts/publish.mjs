#!/usr/bin/env node
// publish: commits PR media (GIFs, MP4s, PNGs) to a separate assets branch, without touching the
// working tree, the index, or the current branch, and prints commit-pinned URLs and Markdown for
// the PR description. Needs git.
//
// Usage: node publish.mjs --branch <assets-branch> [--dir <path>] [--remote <name>]
//                         [--message <text>] [--push] [--repo <dir>] <file>...
//
// The new commit's parent is the remote branch's tip, so links in earlier descriptions keep
// working. Without --push nothing leaves the machine. It refuses the checked-out branch, the
// remote's default branch, and any branch holding files that are not media.
//
// Prints JSON: { branch, commit, pushed, files: [{ path, url }], markdown: [...] }, where pushed
// says whether the remote branch now holds the commit. A GIF with an MP4 of the same name becomes a
// GIF that links to its MP4. URLs are built for GitHub and GitLab remotes; elsewhere they are null.
// Exit codes: 0 success, 1 git failed, 2 bad usage or a refused branch.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MEDIA = /\.(gif|mp4|webm|mov|png|jpe?g|webp|svg)$/i;

class UsageError extends Error {}

function git(repo, args, env) {
  const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${(res.stderr || res.error || '').toString().trim()}`);
  return res.stdout.trim();
}

const WEB_HOSTS = new Set(['github.com', 'gitlab.com']);
// SSH endpoints that stand in for a web host, such as GitHub's SSH over port 443.
const SSH_ENDPOINTS = { 'ssh.github.com': 'github.com', 'altssh.gitlab.com': 'gitlab.com' };

/** The host an SSH alias such as github.com-work connects to, from the user's SSH config. */
export function sshHostname(alias) {
  const res = spawnSync('ssh', ['-G', alias], { encoding: 'utf8', timeout: 5000 });
  return (res.status === 0 && /^hostname (\S+)$/m.exec(res.stdout)?.[1]) || alias;
}

/**
 * The web URL of a file at a commit, from a remote URL; null for hosts it does not know.
 * `resolveSshHost` maps the host of an SSH remote to the host it connects to.
 */
export function fileUrl(remoteUrl, commit, path, resolveSshHost = (host) => host) {
  const m = /^(?:(https?):\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/]+@)([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  if (!m) return null;
  const [, web, written, repo] = m;
  const resolved = web || WEB_HOSTS.has(written) ? written : resolveSshHost(written);
  const host = SSH_ENDPOINTS[resolved] ?? resolved;
  const file = path.split('/').map(encodeURIComponent).join('/');
  if (/github/i.test(host)) return `https://${host}/${repo}/blob/${commit}/${file}?raw=true`;
  if (/gitlab/i.test(host)) return `https://${host}/${repo}/-/raw/${commit}/${file}`;
  return null;
}

export function markdown(files) {
  const lines = [];
  for (const f of files) {
    if (!f.url) continue;
    const stem = f.path.replace(/\.[^.]+$/, '');
    const alt = basename(stem);
    const ext = extname(f.path).toLowerCase();
    if (ext === '.mp4' && files.some((g) => g.path === `${stem}.gif`)) continue;
    if (ext === '.gif') {
      const mp4 = files.find((g) => g.path === `${stem}.mp4`);
      lines.push(mp4?.url ? `[![${alt}](${f.url})](${mp4.url})` : `![${alt}](${f.url})`);
    } else if (/^\.(png|jpe?g|webp|svg)$/.test(ext)) lines.push(`![${alt}](${f.url})`);
    else lines.push(f.url);
  }
  return lines;
}

function parseArgs(argv) {
  const opts = { branch: undefined, dir: '', remote: 'origin', message: undefined, push: false, repo: process.cwd(), files: [] };
  const args = [...argv];
  const value = (flag) => {
    if (!args.length) throw new UsageError(`${flag} needs a value`);
    return args.shift();
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--branch') opts.branch = value(arg);
    else if (arg === '--dir') opts.dir = value(arg).replace(/^\/+|\/+$/g, '');
    else if (arg === '--remote') opts.remote = value(arg);
    else if (arg === '--message') opts.message = value(arg);
    else if (arg === '--push') opts.push = true;
    else if (arg === '--repo') opts.repo = value(arg);
    else if (arg.startsWith('--')) throw new UsageError(`unknown argument: ${arg}`);
    else opts.files.push(arg);
  }
  if (!opts.branch) throw new UsageError('--branch is required');
  if (!opts.files.length) throw new UsageError('name at least one file to publish');
  for (const f of opts.files) {
    if (!existsSync(f)) throw new UsageError(`no such file: ${f}`);
    if (!MEDIA.test(f)) throw new UsageError(`not a media file: ${f}`);
  }
  if (opts.dir.split('/').includes('..')) throw new UsageError('--dir must stay inside the branch');
  return opts;
}

function publish(opts) {
  const repo = git(opts.repo, ['rev-parse', '--show-toplevel']);
  const ref = `refs/heads/${opts.branch}`;
  git(repo, ['check-ref-format', ref]);
  // symbolic-ref rather than branch --show-current, which needs git 2.22; detached HEAD prints nothing.
  const current = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  if (current === opts.branch) throw new UsageError(`refusing to publish to the checked-out branch ${opts.branch}`);
  // One round trip for the remote's default branch and the assets branch's tip.
  const listed = git(repo, ['ls-remote', '--symref', opts.remote, 'HEAD', ref]).split('\n');
  const defaultBranch = listed.map((l) => /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(l)?.[1]).find(Boolean);
  if (defaultBranch === opts.branch) throw new UsageError(`refusing to publish to the default branch ${opts.branch}`);

  const remoteTip = listed.find((l) => !l.startsWith('ref: ') && l.endsWith(`\t${ref}`))?.split('\t')[0] ?? null;
  let parent = null;
  if (remoteTip) {
    git(repo, ['fetch', '--quiet', '--no-tags', opts.remote, ref]);
    parent = git(repo, ['rev-parse', 'FETCH_HEAD^{commit}']);
    const others = git(repo, ['ls-tree', '-r', '-z', '--name-only', parent]).split('\0').filter((p) => p && !MEDIA.test(p));
    if (others.length) {
      throw new UsageError(`refusing to publish to ${opts.branch}: it holds files that are not media (${others.slice(0, 3).join(', ')})`);
    }
  }

  const tmp = mkdtempSync(join(tmpdir(), 'sf-publish-'));
  const env = { GIT_INDEX_FILE: join(tmp, 'index') };
  try {
    git(repo, parent ? ['read-tree', parent] : ['read-tree', '--empty'], env);
    const files = [];
    const sources = new Map();
    for (const file of opts.files) {
      const path = opts.dir ? posix.join(opts.dir, basename(file)) : basename(file);
      if (sources.has(path)) throw new UsageError(`${sources.get(path)} and ${file} would both publish as ${path}`);
      sources.set(path, file);
      // --no-filters: the repo's clean filters (LFS, git-crypt) must not rewrite the media.
      const blob = git(repo, ['hash-object', '-w', '--no-filters', '--', resolve(file)]);
      git(repo, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], env);
      files.push({ path });
    }
    const tree = git(repo, ['write-tree'], env);
    let commit = parent;
    if (!parent || git(repo, ['rev-parse', `${parent}^{tree}`]) !== tree) {
      const message = opts.message ?? `Add PR media: ${files.map((f) => f.path).join(', ')}`;
      commit = git(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message]);
    }
    if (opts.push && commit !== remoteTip) git(repo, ['push', '--quiet', opts.remote, `${commit}:${ref}`]);
    const pushed = commit === remoteTip || opts.push;
    const remoteUrl = git(repo, ['remote', 'get-url', opts.remote]);
    let sshHost; // every file shares the remote, so ssh -G runs at most once
    for (const f of files) f.url = fileUrl(remoteUrl, commit, f.path, (host) => (sshHost ??= sshHostname(host)));
    return { branch: opts.branch, commit, pushed, files, markdown: markdown(files) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  try {
    const result = publish(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`publish: ${err.message}\n`);
    process.exit(err instanceof UsageError ? 2 : 1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
