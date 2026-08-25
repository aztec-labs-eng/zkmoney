// S3 object store for the Noir build caches, with the trusted/pr pool split.
//
// The pool is derived here from the run's own ref rather than passed in by a
// workflow, so no caller can ask to write trusted/ from a pull request. IAM
// enforces the same split independently (iac/accounts/staging/noir-cache.tf) —
// this is the half that decides where to look, not the half that grants it.
//
//   next          read trusted/            write trusted/
//   pull request  read trusted/ + own pool write pr/<number>/
//   anything else read trusted/            write nothing
//
// A pull request gets its own pool rather than a shared pr/ prefix: cross-PR
// reuse of unreviewed compiler output is the poisoning vector the split exists
// to close. The warm pool every PR shares is trusted/, published from next.

import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';

export function poolsFor(env = process.env) {
  const ref = env.GITHUB_REF || '';
  const event = env.GITHUB_EVENT_NAME || '';

  if (ref === 'refs/heads/next') {
    return { read: ['trusted/'], write: 'trusted/', label: 'next' };
  }
  if (event === 'pull_request' || event === 'pull_request_target') {
    // GITHUB_REF is refs/pull/<n>/merge on a PR run.
    const n = (ref.match(/^refs\/pull\/(\d+)\//) || [])[1];
    if (!n) throw new Error(`pull_request run with an unparsable GITHUB_REF: ${ref || '(unset)'}`);
    return { read: ['trusted/', `pr/${n}/`], write: `pr/${n}/`, label: `pr/${n}` };
  }
  return { read: ['trusted/'], write: null, label: 'read-only' };
}

const aws = (args) =>
  execFileSync('aws', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// A cache is an optimisation: every S3 fault degrades to recompiling, and none
// of them may fail a build that would otherwise pass. One line per run, so a
// bucket-wide outage does not bury the log under sixteen copies.
function reason(err) {
  const text = `${err.stderr || ''}${err.stdout || ''}`.trim();
  return text.split('\n').pop() || err.message;
}

export class S3Store {
  // trustedOnly narrows both directions to trusted/, for artefacts where a
  // pull request's own pool is too weak a provenance — the nargo seed is
  // compiler input, so a PR reads trusted/ or builds its own and publishes
  // nothing.
  constructor(bucket, { trustedOnly = false } = {}) {
    this.bucket = bucket;
    const p = poolsFor();
    this.pools = trustedOnly
      ? {
        read: ['trusted/'],
        write: p.write === 'trusted/' ? 'trusted/' : null,
        label: `${p.label} (trusted-only)`,
      }
      : p;
  }

  // First pool that holds the key wins; trusted/ is always ordered first.
  find(key) {
    for (const prefix of this.pools.read) {
      try {
        aws(['s3api', 'head-object', '--bucket', this.bucket, '--key', `${prefix}${key}`]);
        return `${prefix}${key}`;
      } catch (err) {
        // A miss is a 404. Anything else — expired credentials, a denied
        // prefix, the wrong region — degrades every lookup into a miss and
        // silently rebuilds the world, so say so once rather than looking slow.
        const text = `${err.stderr || ''}${err.stdout || ''}`;
        if (!/Not Found|404/.test(text)) {
          this.warnOnce(`lookup failed (${prefix}): ${reason(err)}`);
        }
      }
    }
    return null;
  }

  warnOnce(message) {
    if (this.warned) return;
    this.warned = true;
    process.stderr.write(
      `::warning::S3 Noir cache degraded (${this.bucket}): ${message}. `
        + `Falling back to compiling.\n`,
    );
  }

  get(key, destPath) {
    const found = this.find(key);
    if (!found) return false;
    try {
      aws(['s3', 'cp', `s3://${this.bucket}/${found}`, destPath, '--only-show-errors']);
    } catch (err) {
      // A half-written download must not survive to be mistaken for an object.
      rmSync(destPath, { force: true });
      this.warnOnce(`download of ${found} failed: ${reason(err)}`);
      return false;
    }
    return true;
  }

  // No-op where the run has no write pool (deploys, releases, dispatches).
  put(key, srcPath) {
    if (!this.pools.write) return false;
    const target = `${this.pools.write}${key}`;
    // Keys are content hashes, so a concurrent writer is writing identical
    // bytes; skipping an existing key saves the upload, it does not resolve a
    // conflict.
    try {
      aws(['s3api', 'head-object', '--bucket', this.bucket, '--key', target]);
      return false;
    } catch {
      // absent — upload below
    }
    try {
      aws(['s3', 'cp', srcPath, `s3://${this.bucket}/${target}`, '--only-show-errors']);
    } catch (err) {
      // The compile already succeeded; publishing is best-effort from here.
      this.warnOnce(`upload of ${target} failed: ${reason(err)}`);
      return false;
    }
    return true;
  }
}

// Presence of the bucket variable is what turns S3 on, so the workflows work
// unchanged before the terraform in iac/accounts/staging is applied.
export function storeFor(env = process.env, opts = {}) {
  const bucket = env.NOIR_CACHE_BUCKET;
  return bucket ? new S3Store(bucket, opts) : null;
}
