import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { resolveTarget } from "../src/target/resolve_target.ts"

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

test("playground wallet input replaces the bridge source without changing the profile or wallet origin", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wallet-input-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "wallet-input.json")
  const root = resolve(import.meta.dirname, "../../../..")
  const input = {
    scope: "plyg-migr-a",
    manifestUrl: `https://cdn.migr-a.plyg.zk.money/manifest/v6/plyg-migr-a/apps/revisions/${"a".repeat(64)}.json`,
    sha256: "a".repeat(64),
    portal: `0x${"1".repeat(40)}`,
    accountFactory: `0x${"2".repeat(40)}`,
  }
  const env = {
    PLAYGROUND_WALLET_INPUT: file,
    OXIDE_MANIFEST_URL: "https://upstream.example/bridges/releases.json",
    OXIDE_PORTAL: `0x${"3".repeat(40)}`,
  }
  writeFileSync(file, JSON.stringify(input))
  const target = resolveTarget(root, "playground/migr-a", undefined, env)
  assert.deepEqual(target.oxide, { manifestUrl: input.manifestUrl, portal: input.portal })
  assert.equal(target.configProfileUrl, "https://cdn.migr-a.plyg.zk.money/profiles/v6/current.json")
  assert.equal(target.expectedProfileId, "plyg-migr-a-v6")
  assert.equal(target.walletOrigin, "https://wallet.migr-a.plyg.zk.money")

  for (const change of [
    { manifestUrl: "https://cdn.migr-a.plyg.zk.money/manifest/v6/plyg-migr-a/apps/releases.json" },
    { manifestUrl: input.manifestUrl.replace("migr-a", "other") },
    { manifestUrl: `${input.manifestUrl}?active=true` },
    { sha256: "b".repeat(64) },
    { scope: "plyg-other" },
  ]) {
    writeFileSync(file, JSON.stringify({ ...input, ...change }))
    assert.throws(() => resolveTarget(root, "playground/migr-a", undefined, env), /immutable app manifest/)
  }
})
