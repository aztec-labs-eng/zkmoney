import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { createHash } from "node:crypto"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)
const script = fileURLToPath(new URL("./desired-web-wallet.mjs", import.meta.url))
const hash = (value) => createHash("sha256").update(value).digest("hex")

async function fixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), "desired-web-test-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const old = JSON.stringify({
    profileId: "staging-gen-fresh",
    network: "testnet",
    current: "0.11.0",
    versions: { "0.11.0": { historical: true } },
  })
  const priorBuild = JSON.stringify({ sourceRevision: "b".repeat(40) })
  writeFileSync(path.join(directory, "stored.json"), old)
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json")
    const statusFile = path.join(
      directory,
      req.url.includes("profiles/") ? "profile-status" : "build-status",
    )
    if (existsSync(statusFile) && req.url !== "/manifest.json") {
      res.statusCode = Number(readFileSync(statusFile, "utf8"))
      return res.end()
    }
    if (req.url === "/profiles/staging-gen-fresh.json")
      res.end(readFileSync(path.join(directory, "stored.json")))
    else if (req.url === "/build-target.json") res.end(priorBuild)
    else if (req.url === "/manifest.json")
      res.end(JSON.stringify({ deployments: [{ portal: "0x" + "1".repeat(40) }] }))
    else {
      res.statusCode = 404
      res.end()
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}`
  const profile = {
    profileId: "staging-gen-fresh",
    network: "testnet",
    current: "0.12.0",
    versions: {
      "0.11.0": { historical: true },
      "0.12.0": { oxide: { portal: "0x" + "1".repeat(40), manifestUrl: url + "/manifest.json" } },
    },
  }
  const bytes = JSON.stringify(profile)
  const request = {
    revision: "a".repeat(40),
    target: "staging",
    profileGzipBase64: gzipSync(bytes).toString("base64"),
    profileSha256: hash(bytes),
    profileId: profile.profileId,
    versionId: profile.current,
    profileUrl: "https://cdn.staging.zk.money/profiles/staging-gen-fresh.json",
    frontendUrl: "https://wallet-gen-fresh.staging.zk.money/",
    handle: "wallet-gen-fresh",
    testAccounts: true,
    portal: profile.versions[profile.current].oxide.portal,
    manifestUrl: url + "/manifest.json",
    before: { profileSha256: hash(old), buildTargetSha256: hash(priorBuild) },
  }
  const preload = path.join(directory, "route-fetch.mjs")
  writeFileSync(
    preload,
    `const original = globalThis.fetch;
const local = ${JSON.stringify(url)};
globalThis.fetch = (input, options) => {
 const url = new URL(input);
 return original(url.hostname === 'cdn.staging.zk.money' || url.hostname === 'wallet-gen-fresh.staging.zk.money' ? local + url.pathname : input, options);
};`,
  )
  const { before: _before, ...identity } = request
  const env = {
    ...process.env,
    PATH: directory + ":" + process.env.PATH,
    NODE_OPTIONS: `--import=${preload}`,
    DESIRED_REQUEST: JSON.stringify(request),
    DESIRED_REQUEST_ID: hash(JSON.stringify(identity)),
    GITHUB_SHA: request.revision,
    GITHUB_ENV: path.join(directory, "github-env"),
    EXPECTED_PROFILE_URL: request.profileUrl,
    EXPECTED_PROFILE_ID: request.profileId,
  }
  mkdirSync(path.join(directory, "targets"))
  writeFileSync(
    path.join(directory, "targets/staging.json"),
    JSON.stringify({ awsRegion: "eu-west-2", awsAccountId: "123456789012" }),
  )
  mkdirSync(path.join(directory, ".github/scripts"), { recursive: true })
  writeFileSync(
    path.join(directory, ".github/scripts/read-ssm-facts.sh"),
    '#!/bin/sh\nprintf "bucket\\ndistribution\\n"\n',
    { mode: 0o700 },
  )
  writeFileSync(
    path.join(directory, "aws"),
    `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
const value = key => a[a.indexOf(key)+1];
if(a[0]==='sts') {console.log(JSON.stringify({Account:'123456789012'}));}
else if(a[1]==='get-object') {if(process.env.STORAGE_ERROR) {console.error('('+process.env.STORAGE_ERROR+')');process.exit(1);}fs.copyFileSync('stored.json',a[a.indexOf('--key')+2]);console.log(JSON.stringify({ETag:'old-etag'}));}
else if(a[1]==='put-object') {
 if (process.env.RACE === 'true') {fs.writeFileSync('stored.json','concurrent document');console.error('PreconditionFailed');process.exit(1);}
 if(value('--if-match')!=='old-etag') throw Error('missing CAS');
 fs.copyFileSync(value('--body'),'stored.json');fs.appendFileSync('puts','put\\n');console.log('{}');
} else if(a[0]==='cloudfront') {console.log('{}');}
else {throw Error('unexpected AWS command');}
`,
    { mode: 0o700 },
  )
  return {
    directory,
    env,
    request,
    bytes,
    run: (mode, overrides = {}) =>
      exec(process.execPath, [script, mode], { cwd: directory, env: { ...env, ...overrides } }),
  }
}

test("the workflow prepares exact reviewed bytes and keeps historical profile versions", async (t) => {
  const f = await fixture(t)
  await f.run("prepare")
  assert.equal(readFileSync(path.join(f.directory, "desired-profile.json"), "utf8"), f.bytes)
  assert.match(
    readFileSync(path.join(f.directory, "github-env"), "utf8"),
    /VITE_CONFIG_PROFILE_SHA256=/,
  )
  await f.run("publish-profile")
  assert.equal(readFileSync(path.join(f.directory, "stored.json"), "utf8"), f.bytes)
  assert.equal(JSON.parse(f.bytes).versions["0.11.0"].historical, true)
  await f.run("publish-profile")
  assert.equal(readFileSync(path.join(f.directory, "puts"), "utf8"), "put\n")
})

test("a concurrent profile write survives the reviewed publication", async (t) => {
  const f = await fixture(t)
  await assert.rejects(f.run("publish-profile", { RACE: "true" }))
  assert.equal(readFileSync(path.join(f.directory, "stored.json"), "utf8"), "concurrent document")
  assert.equal(existsSync(path.join(f.directory, "puts")), false)
})

test("a changed revision is refused before any local profile is prepared", async (t) => {
  const f = await fixture(t)
  await assert.rejects(f.run("prepare", { GITHUB_SHA: "c".repeat(40) }), /identity differs/)
  assert.equal(existsSync(path.join(f.directory, "desired-profile.json")), false)
})

for (const change of ["delete", "modify"]) {
  test(`a desired release cannot ${change} a historical version`, async (t) => {
    const f = await fixture(t)
    const profile = JSON.parse(f.bytes)
    if (change === "delete") delete profile.versions["0.11.0"]
    else profile.versions["0.11.0"] = { historical: false }
    const bytes = JSON.stringify(profile)
    const request = {
      ...f.request,
      profileGzipBase64: gzipSync(bytes).toString("base64"),
      profileSha256: hash(bytes),
    }
    const { before: _before, ...identity } = request
    await assert.rejects(
      f.run("publish-profile", {
        DESIRED_REQUEST: JSON.stringify(request),
        DESIRED_REQUEST_ID: hash(JSON.stringify(identity)),
      }),
      /Historical profile version/,
    )
    assert.equal(existsSync(path.join(f.directory, "puts")), false)
  })
}

for (const override of [
  { frontendUrl: "https://wallet.staging.zk.money/" },
  { frontendUrl: "https://wallet-gen-fresh.staging.zk.money/?other=1" },
  { handle: "wallet-pr-123" },
  { profileId: "staging-v5" },
  { profileUrl: "https://cdn.staging.zk.money/profiles/staging-v5.json" },
  { testAccounts: false },
]) {
  test(`refuses an inconsistent generation destination ${JSON.stringify(override)}`, async (t) => {
    const f = await fixture(t)
    const request = { ...f.request, ...override }
    const { before: _before, ...identity } = request
    await assert.rejects(
      f.run("prepare", {
        DESIRED_REQUEST: JSON.stringify(request),
        DESIRED_REQUEST_ID: hash(JSON.stringify(identity)),
      }),
      /generation handle|scope differs/,
    )
    assert.equal(existsSync(path.join(f.directory, "desired-profile.json")), false)
    assert.equal(existsSync(path.join(f.directory, "puts")), false)
  })
}

for (const status of [403, 404]) {
  test(`a public profile HTTP ${status} needs authenticated absence evidence`, async (t) => {
    const f = await fixture(t)
    writeFileSync(path.join(f.directory, "profile-status"), String(status))
    f.request.before.profileSha256 = null
    await f.run("prepare", {
      DESIRED_REQUEST: JSON.stringify(f.request),
      STORAGE_ERROR: "NoSuchKey",
    })
    assert.equal(readFileSync(path.join(f.directory, "desired-profile.json"), "utf8"), f.bytes)
    await assert.rejects(f.run("prepare", { STORAGE_ERROR: "AccessDenied" }), /AccessDenied/)
    await assert.rejects(f.run("prepare"), /stored document exists/)
  })
}

test("a new generation build stamp also needs authenticated absence evidence", async (t) => {
  const f = await fixture(t)
  writeFileSync(path.join(f.directory, "build-status"), "403")
  f.request.before.buildTargetSha256 = null
  await f.run("prepare", { DESIRED_REQUEST: JSON.stringify(f.request), STORAGE_ERROR: "NoSuchKey" })
  await assert.rejects(f.run("prepare", { STORAGE_ERROR: "AccessDenied" }), /AccessDenied/)
})
