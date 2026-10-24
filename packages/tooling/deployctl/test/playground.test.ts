import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { test } from "node:test"

test("redeploy refreshes defaults, preserves generated identities and overrides, and fails closed on AWS errors", () => {
  const directory = mkdtempSync(`${tmpdir()}/plyg-settings-`)
  const prefix = "/obsidion/plyg/deployments/p003/"
  const defaults = "/obsidion/plyg/defaults/"
  const stateFile = `${directory}/state.json`
  const state = {
    denied: false,
    parameters: {
      [`${defaults}common/L1_RPC_URL`]: "https://l1.example.com/first",
      [`${defaults}common/AZTEC_NODE_URL`]: "https://v6.example.com",
      [`${defaults}deploy/L1_PRIVATE_KEY`]: "shared-test-funder",
      [`${defaults}deploy/GOOGLE_CLIENT_ID`]: "test-client",
      [`${defaults}deploy/AZTEC_NODE_API_KEY`]: "test-node-key",
      [`${defaults}deploy/FPC_PASSWORD`]: "test-shared-fpc",
      [`${defaults}web-wallet/V5_ARCHIVE_NODE_URL`]: "https://shared-archive.example.com",
      [`${defaults}v6/account-service/OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY`]: "test-domain-key",
      [`${prefix}overrides/account-service/ACCOUNT_REGISTRATION_FEE`]: "100",
      [`${prefix}overrides/deploy/ADMIN_SECRET_KEY`]: "test-initial-admin",
      [`${prefix}overrides/web-wallet/V5_ARCHIVE_NODE_URL`]: "https://slot-archive.example.com",
    } as Record<string, string>,
  }
  const save = () => writeFileSync(stateFile, JSON.stringify(state))
  const load = () => JSON.parse(readFileSync(stateFile, "utf8")) as typeof state
  try {
    mkdirSync(`${directory}/bin`)
    writeFileSync(
      `${directory}/bin/aws`,
      `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2)
const state = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'))
const input = JSON.parse(fs.readFileSync(args[args.indexOf('--cli-input-json') + 1].slice(7), 'utf8'))
const fail = code => { console.error('An error occurred (' + code + ') hidden-test-credential'); process.exit(254) }
let result = {}
if (args[0] === 'sts') result = {Account: '537528034684'}
else if (state.denied) fail('AccessDeniedException')
else if (args[1] === 'get-parameters-by-path') result = {Parameters: Object.entries(state.parameters)
  .filter(([name]) => name.startsWith(input.Path)).map(([Name, Value]) => ({Name, Value}))}
else if (args[1] === 'put-parameter') {
  if (!input.Overwrite && state.parameters[input.Name] !== undefined) fail('ParameterAlreadyExists')
  state.parameters[input.Name] = input.Value
} else if (args[1] === 'delete-parameter') delete state.parameters[input.Name]
else fail('UnexpectedOperation')
fs.writeFileSync(process.env.STATE, JSON.stringify(state))
console.log(JSON.stringify(result))
`,
    )
    chmodSync(`${directory}/bin/aws`, 0o755)
    const run = (env: Record<string, string> = {}) =>
      spawnSync(
        process.execPath,
        [resolve(import.meta.dirname, "../src/playground.ts"), "secrets", "playground/p003"],
        {
          env: {
            ...process.env,
            PATH: `${directory}/bin:${process.env.PATH}`,
            STATE: stateFile,
            NODE_URL: "",
            PLYG_NODE_OVERRIDE: "",
            V5_ARCHIVE_NODE_URL: "https://github-archive.example.com",
            PLYG_ARCHIVE_NODE_OVERRIDE: "",
            ...env,
          },
          encoding: "utf8",
        },
      )
    const succeed = () => {
      const result = run()
      assert.equal(result.status, 0, result.stderr)
      assert.doesNotMatch(result.stdout + result.stderr, /test-node-key|test-domain-key|test-claim-password/)
      Object.assign(state, load())
    }
    save()
    const missing = run()
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Missing playground default: deploy\/CLAIM_FPC_PASSWORD/)
    assert.deepEqual(load(), state)
    state.parameters[`${defaults}deploy/CLAIM_FPC_PASSWORD`] = "test-claim-password"
    save()
    succeed()
    const admin = state.parameters[`${prefix}generated/deploy/ADMIN_SECRET_KEY`]
    const fpc = state.parameters[`${prefix}generated/deploy/FPC_PASSWORD`]
    assert.equal(state.parameters[`${prefix}deploy/ADMIN_SECRET_KEY`], "test-initial-admin")
    assert.notEqual(admin, "test-initial-admin")
    assert.equal(state.parameters[`${prefix}deploy/FPC_PASSWORD`], "test-shared-fpc")
    assert.notEqual(fpc, "test-shared-fpc")
    assert.equal(state.parameters[`${prefix}web-wallet/V5_ARCHIVE_NODE_URL`], "https://slot-archive.example.com")
    state.parameters[`${defaults}common/L1_RPC_URL`] = "https://l1.example.com/second"
    state.parameters[`${defaults}account-service/ACCOUNT_REGISTRATION_FEE`] = "999"
    state.parameters[`${defaults}deploy/ADMIN_SECRET_KEY`] = "test-shared-admin"
    state.parameters[`${defaults}deploy/FPC_PASSWORD`] = "test-refreshed-fpc"
    state.parameters[`${prefix}overrides/deploy/ADMIN_SECRET_KEY`] = "test-admin-override"
    delete state.parameters[`${defaults}deploy/AZTEC_NODE_API_KEY`]
    save()
    succeed()
    assert.equal(state.parameters[`${prefix}common/L1_RPC_URL`], "https://l1.example.com/second")
    assert.equal(state.parameters[`${prefix}account-service/OXIDE_ACCOUNT_L1_RPC_URL`], "https://l1.example.com/second")
    assert.equal(state.parameters[`${prefix}account-service/ACCOUNT_REGISTRATION_FEE`], "100")
    assert.equal(state.parameters[`${prefix}deploy/ADMIN_SECRET_KEY`], "test-admin-override")
    assert.equal(state.parameters[`${prefix}generated/deploy/ADMIN_SECRET_KEY`], admin)
    assert.equal(state.parameters[`${prefix}deploy/FPC_PASSWORD`], "test-refreshed-fpc")
    assert.equal(state.parameters[`${prefix}account-service/AZTEC_NODE_API_KEY`], undefined)
    delete state.parameters[`${prefix}overrides/deploy/ADMIN_SECRET_KEY`]
    delete state.parameters[`${prefix}overrides/web-wallet/V5_ARCHIVE_NODE_URL`]
    save()
    succeed()
    assert.equal(state.parameters[`${prefix}deploy/ADMIN_SECRET_KEY`], "test-shared-admin")
    assert.equal(state.parameters[`${prefix}web-wallet/V5_ARCHIVE_NODE_URL`], "https://shared-archive.example.com")
    delete state.parameters[`${defaults}deploy/ADMIN_SECRET_KEY`]
    delete state.parameters[`${defaults}deploy/FPC_PASSWORD`]
    save()
    succeed()
    assert.equal(state.parameters[`${prefix}deploy/ADMIN_SECRET_KEY`], admin)
    assert.equal(state.parameters[`${prefix}deploy/FPC_PASSWORD`], fpc)
    const archiveOverride = run({ PLYG_ARCHIVE_NODE_OVERRIDE: "https://invocation-archive.example.com" })
    assert.equal(archiveOverride.status, 0, archiveOverride.stderr)
    Object.assign(state, load())
    assert.equal(state.parameters[`${prefix}web-wallet/V5_ARCHIVE_NODE_URL`], "https://invocation-archive.example.com")
    state.denied = true
    save()
    const before = readFileSync(stateFile, "utf8")
    const denied = run()
    assert.equal(denied.status, 1)
    assert.match(denied.stderr, /AccessDeniedException/)
    assert.doesNotMatch(denied.stdout + denied.stderr, /hidden-test-credential/)
    assert.equal(readFileSync(stateFile, "utf8"), before)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
