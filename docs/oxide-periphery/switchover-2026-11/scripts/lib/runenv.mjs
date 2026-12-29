// runenv.mjs GITHUB_ENV_FILE... -- COMMAND ARGS: runs COMMAND with the values that the workflow's earlier steps wrote to
// GITHUB_ENV (GitHub's KEY=VALUE and KEY<<DELIMITER forms), on top of the current environment. It never passes an L2
// deployer secret, so publish_root_l2 fails before sending anything if the Broadcaster were missing.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const split = process.argv.indexOf('--');
const files = process.argv.slice(2, split);
const [command, ...args] = process.argv.slice(split + 1);
const values = {};
for (const file of files) {
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const heredoc = /^([^=<]+)<<(.+)$/.exec(lines[i]);
    if (heredoc) {
      const body = [];
      while (lines[++i] !== heredoc[2]) body.push(lines[i]);
      values[heredoc[1]] = body.join('\n');
    } else if (lines[i].includes('=')) {
      values[lines[i].slice(0, lines[i].indexOf('='))] = lines[i].slice(lines[i].indexOf('=') + 1);
    }
  }
}
const env = { ...process.env, ...values };
for (const name of ['AZTEC_DEPLOYER_SECRET', 'L2_DEPLOYER_SECRET', 'DEPLOYER_PRIVATE_KEY']) delete env[name];
const result = spawnSync(command, args, { env, stdio: 'inherit' });
process.exit(result.status ?? 1);
