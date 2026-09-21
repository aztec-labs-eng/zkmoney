import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"

const exec = promisify(execFile)
const source = new URL("../../", import.meta.url)

function fixture(t, overrides = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "generation-publish-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of [
    ".github/scripts/web-wallet-publish.sh",
    ".github/scripts/read-ssm-facts.sh",
    "packages/web-wallet/scripts/assert-bridge-standalone.mjs",
    "packages/metrics-policy/build.mjs",
    "targets/staging.json",
  ]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    copyFileSync(new URL(file, source), path.join(root, file))
  }
  const files = {
    "index.html": "<html><script src='/assets/app-hash.js'></script></html>",
    "bridge.html": '<html><script type="module">window.ready=true</script></html>',
    "build-target.json": JSON.stringify({ desiredRequestId: "request" }),
    "metrics-target.json": JSON.stringify({
      version: 1,
      app: "wallet",
      environment: "staging",
      analyticsUrl: "/svc/usage",
    }),
    "assets/sqlite3.wasm": "wasm",
    "assets/sqlite3-opfs-async-proxy.js": "sqlite",
    "assets/app-hash.js": "app",
    "assets/prover.wasm": "prover",
  }
  for (const [file, bytes] of Object.entries(files)) {
    const dest = path.join(root, "packages/web-wallet/dist", file)
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, bytes)
  }
  mkdirSync(path.join(root, "bin"))
  writeFileSync(
    path.join(root, "bin/aws"),
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const value = key => args[args.indexOf(key) + 1];
fs.appendFileSync('calls.jsonl', JSON.stringify(args) + '\\n');
const put = (file, target) => {
  if (!target.startsWith('s3://wallet-bucket/generations/wallet-gen-fresh/')) throw Error('unexpected write destination');
  const dest = path.join('objects', target.slice('s3://wallet-bucket/'.length));
  fs.mkdirSync(path.dirname(dest), {recursive:true}); fs.copyFileSync(file,dest);
};
if(args[0] === 'sts') console.log(process.env.WRONG_ACCOUNT ? '000000000000' : '482881544723');
else if(args[0] === 'ssm') {
 const name = value('--name').split('/facts/')[1];
 console.log({'web-wallet/bucket':'wallet-bucket','web-wallet/distribution-id':'canonical','web-wallet/proxy-function':'proxy','web-wallet/preview-distribution-id':'preview'}[name]);
} else if(args[0] === 'cloudfront' && args[1] === 'get-distribution') {
 if(value('--id') !== 'preview') throw Error('wrong distribution');
 console.log(JSON.stringify({Distribution:{DistributionConfig:{Enabled:true,Aliases:{Items:[process.env.WRONG_HOST ? '*.other.zk.money' : '*.staging.zk.money']},DefaultCacheBehavior:{TargetOriginId:'s3'},Origins:{Items:[{Id:'s3',DomainName:process.env.WRONG_BUCKET ? 'other.s3.eu-west-2.amazonaws.com' : 'wallet-bucket.s3.eu-west-2.amazonaws.com',OriginPath:''}]}}}}));
} else if(args[0] === 's3api' && args[1] === 'head-bucket') {
 if(value('--expected-bucket-owner') !== '482881544723') throw Error('owner missing');
} else if(args[0] === 's3' && args[1] === 'sync' && args[2].startsWith('s3://')) {
 const prefix = path.join('objects', args[2].slice('s3://wallet-bucket/'.length));
 const read = dir => {
  for(const item of fs.readdirSync(dir, {withFileTypes:true})) {
   const file = path.join(dir, item.name);
   if(item.isDirectory()) {read(file);continue;}
   const rel = path.relative(prefix, file);
   if(process.env.FAIL_READ && rel.endsWith(process.env.FAIL_READ)) process.exit(1);
   const dest = path.join(args[3], rel);
   fs.mkdirSync(path.dirname(dest), {recursive:true});
   fs.copyFileSync(file, dest);
   if(process.env.CORRUPT && rel.endsWith(process.env.CORRUPT)) fs.appendFileSync(dest,'corrupt');
  }
 }; read(prefix);
} else if(args[0] === 's3' && args[1] === 'sync') {
 const excluded = args.flatMap((arg,i) => arg === '--exclude' ? [args[i+1]] : []);
 const walk = dir => {
  for(const item of fs.readdirSync(dir, {withFileTypes:true})) {
   const file = path.join(dir, item.name);
   if(item.isDirectory()) {walk(file);continue;}
   const rel = path.relative(args[2],file);
   if(excluded.some(pattern => pattern === rel || (pattern === 'assets/*' && rel.startsWith('assets/')) || (pattern === '*.wasm' && rel.endsWith('.wasm')))) continue;
   if(process.env.SKIP_CORRUPT && rel === process.env.SKIP_CORRUPT) {
    const target = args[3].replace(/\\/$/,'')+'/'+rel;
    put(file,target);
    fs.appendFileSync(path.join('objects',target.slice('s3://wallet-bucket/'.length)),'corrupt');
    continue;
   }
   put(file,args[3].replace(/\\/$/,'')+'/'+rel);
  }
 }; walk(args[2]);
} else if(args[0] === 's3' && args[1] === 'cp') put(args[2],args[3]);
else if(args[0] === 's3' && args[1] === 'rm') fs.rmSync(path.join('objects', args[2].slice('s3://wallet-bucket/'.length)), {force:true});
else throw Error('unexpected AWS command: '+args.join(' '));
`,
    { mode: 0o700 },
  )
  return {
    run: (args = ["staging", "wallet-gen-fresh"]) =>
      exec("bash", [".github/scripts/web-wallet-publish.sh", ...args], {
        cwd: root,
        env: {
          ...process.env,
          PATH: path.join(root, "bin") + ":" + process.env.PATH,
          ...overrides,
        },
      }),
    calls: () => {
      try {
        return readFileSync(path.join(root, "calls.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map(JSON.parse)
      } catch {
        return []
      }
    },
    files,
    root,
  }
}

test("generation publish verifies every uploaded object before its completion stamp", async (t) => {
  const f = fixture(t)
  await f.run()
  const calls = f.calls()
  const verified = calls.filter((a) => a[1] === "sync" && a[2].startsWith("s3://"))
  assert.equal(verified.length, 1)
  assert.equal(verified[0][2], "s3://wallet-bucket/generations/wallet-gen-fresh")
  const last = calls.at(-1)
  assert.equal(last[1], "cp")
  assert.equal(last[3], "s3://wallet-bucket/generations/wallet-gen-fresh/build-target.json")
  assert.ok(!calls.some((a) => a[0] === "lambda" || a[1] === "create-invalidation"))
})

test("generation publish removes a previous completion stamp before its first root write", async (t) => {
  const f = fixture(t)
  const stamp = "objects/generations/wallet-gen-fresh/build-target.json"
  mkdirSync(path.dirname(path.join(f.root, stamp)), { recursive: true })
  writeFileSync(path.join(f.root, stamp), JSON.stringify({ desiredRequestId: "previous" }))
  await f.run()
  const calls = f.calls()
  const removal = calls.findIndex((a) => a[1] === "rm")
  const firstRootWrite = calls.findIndex(
    (a) => (a[1] === "sync" || a[1] === "cp") && !a[3].includes("/assets"),
  )
  assert.ok(removal >= 0)
  assert.equal(
    calls[removal][2],
    "s3://wallet-bucket/generations/wallet-gen-fresh/build-target.json",
  )
  assert.ok(removal < firstRootWrite)
  assert.equal(readFileSync(path.join(f.root, stamp), "utf8"), f.files["build-target.json"])
})

for (const overrides of [{ WRONG_ACCOUNT: "1" }, { WRONG_HOST: "1" }, { WRONG_BUCKET: "1" }]) {
  test(`generation publish refuses destination drift: ${Object.keys(overrides)[0]}`, async (t) => {
    const f = fixture(t, overrides)
    await assert.rejects(f.run())
    assert.ok(!f.calls().some((a) => a[0] === "s3" || a[0] === "lambda"))
  })
}

for (const overrides of [
  { SKIP_CORRUPT: "app-hash.js" },
  { FAIL_READ: "index.html" },
  { CORRUPT: "index.html" },
  { CORRUPT: "assets/prover.wasm" },
]) {
  test(`generation publish withholds completion on failed verification ${JSON.stringify(
    overrides,
  )}`, async (t) => {
    const f = fixture(t, overrides)
    await assert.rejects(f.run())
    assert.ok(!f.calls().some((a) => a[1] === "cp" && a[2].endsWith("build-target.json")))
  })
}

for (const args of [
  ["prod", "wallet-gen-fresh"],
  ["staging", "wallet-gen-fresh", "--prod-backed"],
  ["staging", "wallet-gen-../canonical"],
]) {
  test(`invalid generation destination fails before AWS: ${args.join(" ")}`, async (t) => {
    const f = fixture(t)
    await assert.rejects(f.run(args))
    assert.deepEqual(f.calls(), [])
  })
}
