import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { bundleDigest, verifyBundle } from "../src/bundle.ts"
import type { ResolvedTarget } from "../src/target.ts"

test("publication refuses another installation, generation, or modified wallet asset", () => {
  const directory = mkdtempSync(join(tmpdir(), "wallet-bundle-"))
  try {
    const target = {
      target: "dev/migration-a",
      installation: "migration-a",
      generation: "v5",
      walletOrigin: "https://wallet.migration-a.dev.zk.money",
      passkeyRpId: "migration-a.dev.zk.money",
      configProfileUrl: "https://cdn.migration-a.dev.zk.money/profiles/v5/current.json",
      expectedProfileId: "dev-migration-a-v5",
      environment: "dev",
      profilePrefix: "dev-migration-a",
      resourcePrefix: "obsidion-dev-migration-a",
      ssmPrefix: "/obsidion/dev/deployments/migration-a",
      awsAccountId: "537528034684",
      awsRegion: "eu-west-2",
    } as ResolvedTarget
    mkdirSync(join(directory, "assets"))
    writeFileSync(join(directory, "index.html"), '<script src="/assets/wallet.js"></script>')
    writeFileSync(join(directory, "assets/wallet.js"), "original wallet")
    writeFileSync(
      join(directory, "passkey-target.json"),
      JSON.stringify({
        environment: "dev",
        installation: target.installation,
        rpId: target.passkeyRpId,
        profileId: target.expectedProfileId,
        profileUrl: target.configProfileUrl,
      }),
    )
    const bundle = {
      target: target.target,
      generation: target.generation,
      origin: target.walletOrigin,
      rpId: target.passkeyRpId,
      profileId: target.expectedProfileId,
      gitSha: "a".repeat(40),
      bundleSha256: bundleDigest(directory),
    }
    writeFileSync(join(directory, "deployment-build.json"), JSON.stringify(bundle))
    assert.deepEqual(verifyBundle(target, directory), bundle)
    assert.throws(() => verifyBundle({ ...target, generation: "v6" }, directory), /artifact/)
    assert.throws(
      () => verifyBundle({ ...target, installation: "migration-b" }, directory),
      /build inputs/,
    )
    writeFileSync(join(directory, "assets/wallet.js"), "changed after validation")
    assert.throws(() => verifyBundle(target, directory), /digest/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
