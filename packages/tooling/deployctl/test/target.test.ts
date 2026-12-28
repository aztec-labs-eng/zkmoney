import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { resolveTarget } from "../src/target/resolve_target.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../../..")

const STAGING = {
  target: "staging",
  awsAccountId: "482881544723",
  awsRegion: "eu-west-2",
  network: "testnet",
  ssmPrefix: "/obsidion/staging",
  l1RpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
  l1ChainId: 11155111,
  domain: "staging.zk.money",
  zkmoneyApi: true,
}

function resolveStaging(fields: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "deployctl-target-"))
  try {
    mkdirSync(join(root, "targets"))
    mkdirSync(join(root, "packages/contracts"), { recursive: true })
    writeFileSync(join(root, "targets/staging.json"), JSON.stringify(fields))
    writeFileSync(
      join(root, "packages/contracts/package.json"),
      JSON.stringify({ dependencies: { "@aztec-labs/aztec.js": "6.0.0" } }),
    )
    return resolveTarget(root, "staging")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test("a complete target file resolves", () => {
  assert.doesNotThrow(() => resolveStaging(STAGING))
})

test("a target file missing a required field fails to resolve, naming the field", () => {
  for (const field of Object.keys(STAGING)) {
    const { [field]: _, ...rest } = STAGING as Record<string, unknown>
    assert.throws(() => resolveStaging(rest), new RegExp(`\\b${field}$`), field)
  }
})

test("a playground deploys the ClaimFPC of dev, which the FeeSplitter of its deployment pays", () => {
  const inputs = (selection: string) => {
    const target = resolveTarget(REPO_ROOT, selection, undefined, {})
    return [target.claimFpcNamePortalRecipient, target.claimFpcMigrationClaimDeadline]
  }
  assert.ok(inputs("dev").every(Boolean))
  assert.deepEqual(inputs("playground/demo"), inputs("dev"))
})
