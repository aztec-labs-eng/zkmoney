import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveTarget } from "../src/target.ts"

test("playground derives stable identity across generations and isolates siblings", () => {
  const root = mkdtempSync(join(tmpdir(), "playground-target-"))
  try {
    mkdirSync(join(root, "packages/contracts"), { recursive: true })
    const generation = (major: number) =>
      writeFileSync(
        join(root, "packages/contracts/package.json"),
        JSON.stringify({ dependencies: { "@aztec/aztec.js": `v${major}.0.0` } }),
      )
    const env = {
      PLAYGROUND_AWS_ACCOUNT_ID: "123456789012",
      PLAYGROUND_STATE_BUCKET: "playground-state",
      NODE_URL: "https://v5.example.com",
      OXIDE_MANIFEST_URL: "https://oxide.example.com/releases.json",
      OXIDE_PORTAL: `0x${"a".repeat(40)}`,
      MANIFEST_AZTEC_VERSION: "v5",
    }
    generation(5)
    const a5 = resolveTarget(root, "playground/migr-a", undefined, env)
    generation(6)
    const a6 = resolveTarget(root, "playground/migr-a", undefined, {
      ...env,
      MANIFEST_AZTEC_VERSION: "v6",
      NODE_URL: "https://v6.example.com",
      V5_ARCHIVE_NODE_URL: "https://archive-v5.example.com",
    })
    for (const field of [
      "walletOrigin",
      "passkeyRpId",
      "resourcePrefix",
      "ssmPrefix",
      "stateKey",
      "listenerPriority",
    ])
      assert.equal(a5[field], a6[field])
    assert.equal(a6.walletOrigin, "https://wallet.migr-a.playground.zk.money")
    assert.equal(a6.expectedProfileId, "plyg-migr-a-v6")
    assert.equal(a6.terraformRoot, "playground-app")
    const maximum = resolveTarget(root, "playground/abcdefgh", undefined, {})
    assert.equal(maximum.resourcePrefix, "obsidion-plyg-abcdefgh")
    assert.equal(maximum.ssmPrefix, "/obsidion/plyg/deployments/abcdefgh")
    assert.equal(maximum.stateKey, "iac/envs/plyg/deployments/abcdefgh/terraform.tfstate")
    assert.equal(resolveTarget(root, "playground/a", undefined, {}).installation, "a")

    const defaults = resolveTarget(root, "playground/migr-a", undefined, {})
    assert.equal(defaults.awsAccountId, "537528034684")
    assert.equal(defaults.stateBucket, "zkmoney-tfstate-dev")
    const b = resolveTarget(root, "playground/migr-b", undefined, {
      ...env,
      MANIFEST_AZTEC_VERSION: "v6",
    })
    for (const field of ["walletOrigin", "passkeyRpId", "resourcePrefix", "ssmPrefix", "stateKey"])
      assert.notEqual(a6[field], b[field])
    assert.equal(a6.v5ArchiveNodeUrl, "https://archive-v5.example.com")
    assert.equal(a6.nodeUrl, "https://v6.example.com")
    assert.throws(() => resolveTarget(root, "playground/migr-a", undefined, env), /match/)
    for (const selection of [
      "dev/migr-a",
      "staging/migr-a",
      "prod/migr-a",
      "playground/../dev",
      "playground/a-",
      "playground/a/b",
      "playground/abcdefghi",
      "playground/abcdefghijklmnopqrst",
      "playground/",
    ])
      assert.throws(() => resolveTarget(root, selection, undefined, env))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("legacy targets retain their environment state and namespace", () => {
  const root = mkdtempSync(join(tmpdir(), "legacy-target-"))
  try {
    mkdirSync(join(root, "targets"))
    for (const tier of ["dev", "staging", "prod"]) {
      writeFileSync(
        join(root, `targets/${tier}.json`),
        JSON.stringify({
          awsAccountId: "123456789012",
          awsRegion: "eu-west-2",
          ssmPrefix: `/obsidion/${tier}`,
        }),
      )
      const target = resolveTarget(root, tier, "v5", {})
      assert.equal(target.ssmPrefix, `/obsidion/${tier}`)
      assert.equal(target.stateKey, `iac/envs/${tier}/app/terraform.tfstate`)
      assert.equal(target.terraformRoot, "zkmoney-app")
      assert.equal(target.installation, null)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
