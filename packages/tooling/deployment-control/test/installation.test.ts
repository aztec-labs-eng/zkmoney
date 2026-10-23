import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, test } from "node:test"
import { resolveTarget, targetEnvironment } from "../src/target.ts"
import { composeRelease, digest } from "../src/release.ts"

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))
const pin = "a".repeat(40)
const portal = `0x${"1".repeat(40)}`

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wallet-installation-"))
  roots.push(root)
  for (const directory of ["targets", "deployments/dev", "packages/contracts"])
    mkdirSync(join(root, directory), { recursive: true })
  const write = (path: string, value: unknown) =>
    writeFileSync(join(root, path), JSON.stringify(value))
  write("targets/dev.json", {
    target: "dev",
    network: "testnet",
    awsAccountId: "537528034684",
    awsRegion: "eu-west-2",
    ssmPrefix: "/obsidion/dev",
    shared: { l1ChainId: 11155111 },
  })
  write("packages/contracts/package.json", { dependencies: { "@aztec/aztec.js": "v5.2.0" } })
  const binding = {
    nodeUrl: "https://v5.example.com",
    rollupVersion: "123",
    nameRegistry: `0x${"3".repeat(40)}`,
    oxide: { manifestUrl: "https://oxide.example.com/releases.json", portal, expectedGitSha: pin },
  }
  const installation = {
    schemaVersion: 1,
    installation: "migration-a",
    owner: "wallet-qa",
    listenerPriority: 1000,
    generations: {
      v5: binding,
      v6: { ...binding, nodeUrl: "https://v6.example.com", rollupVersion: "456" },
    },
  }
  write("deployments/dev/migration-a.json", installation)
  write("deployments/dev/migration-b.json", {
    ...installation,
    installation: "migration-b",
    listenerPriority: 1002,
    generations: {
      v5: {
        ...binding,
        nameRegistry: `0x${"4".repeat(40)}`,
        oxide: { ...binding.oxide, portal: `0x${"2".repeat(40)}` },
      },
    },
  })
  return { root, write, installation }
}

test("generation transitions preserve origin, RP, namespace and state, while installations remain independent", () => {
  const { root } = fixture()
  const a5 = resolveTarget(root, "dev/migration-a", "v5")
  const a6 = resolveTarget(root, "dev/migration-a", "v6")
  const b5 = resolveTarget(root, "dev/migration-b", "v5")
  for (const key of ["walletOrigin", "passkeyRpId", "ssmPrefix", "stateKey", "resourcePrefix"]) {
    assert.equal(a5[key], a6[key], key)
    assert.notEqual(a6[key], b5[key], key)
  }
  assert.notEqual(a5.configProfileUrl, a6.configProfileUrl)
  assert.notEqual(a5.shared.rollupVersion, a6.shared.rollupVersion)
  assert.equal(targetEnvironment(a6).VITE_PASSKEY_INSTALLATION, "migration-a")
})

test("legacy aliases keep canonical resource and secret names", () => {
  const { root } = fixture()
  const target = resolveTarget(root, "dev/default")
  assert.equal(target.target, "dev")
  assert.equal(target.ssmPrefix, "/obsidion/dev")
  assert.equal(target.resourcePrefix, "obsidion-dev")
  assert.equal(target.stateKey, "iac/envs/dev/app/terraform.tfstate")
})

test("shared ALB priorities cannot overlap", () => {
  const { root, write, installation } = fixture()
  write("deployments/dev/migration-b.json", {
    ...installation,
    installation: "migration-b",
    listenerPriority: 1001,
  })
  assert.throws(() => resolveTarget(root, "dev/migration-a"), /overlaps/)
})

test("target selection refuses path traversal and non-dev installations", () => {
  const { root } = fixture()
  for (const target of [
    "dev/../prod",
    "prod/migration-a",
    "dev/a;whoami",
    "dev/a\nb",
    "dev/a/other",
  ]) {
    assert.throws(() => resolveTarget(root, target))
  }
})

test("release composition preserves immutable generation ancestry and refuses sibling history", () => {
  const { root } = fixture()
  const a6 = resolveTarget(root, "dev/migration-a", "v6")
  const profile = {
    profileId: a6.expectedProfileId,
    current: "0.1.0",
    shared: {
      rollupVersion: a6.shared.rollupVersion,
      previousGenerationProfile: {
        profileUrl: "https://cdn.migration-a.dev.zk.money/profiles/v5/0.2.0.json",
        expectedProfileId: "dev-migration-a-v5",
        expectedVersion: "0.2.0",
      },
    },
    versions: {
      "0.1.0": {
        gitSha: pin,
        nodeUrl: a6.nodeUrl,
        oxide: a6.oxide,
        contracts: { token: { classId: "0x01" } },
        artifactManifestSha256: "b".repeat(64),
      },
    },
  }
  const bundle = {
    registrationMode: a6.registrationMode,
    target: a6.target,
    generation: "v6",
    origin: a6.walletOrigin,
    rpId: a6.passkeyRpId,
    profileId: a6.expectedProfileId,
    gitSha: pin,
    bundleSha256: "c".repeat(64),
  }
  const backend = {
    "account-service": {
      image: `registry/repo:account-service-${pin}`,
      digest: `sha256:${"e".repeat(64)}`,
    },
  }
  const compose = (p = profile, b = bundle) => composeRelease(a6, p, b, backend)
  const release = compose()
  assert.equal(release.record.previousGenerationProfile.expectedProfileId, "dev-migration-a-v5")
  assert.deepEqual(compose(), release)
  assert.throws(() => compose(profile, { ...bundle, target: "dev/migration-b" }), /artifact/)
  const previous = profile.shared.previousGenerationProfile
  previous.expectedProfileId = "dev-migration-b-v5"
  assert.throws(() => compose(), /ancestor/)
  previous.expectedProfileId = "dev-migration-a-v5"
  previous.profileUrl = "https://cdn.migration-a.dev.zk.money/profiles/v5/current.json"
  assert.throws(() => compose(), /ancestor/)
})

test("installation inputs reject multiline URLs and sibling protocol reuse", () => {
  const { root, write, installation } = fixture()
  write("deployments/dev/migration-b.json", {
    ...installation,
    installation: "migration-b",
    listenerPriority: 1002,
  })
  assert.throws(() => resolveTarget(root, "dev/migration-a"), /portal is shared/)
  write("deployments/dev/migration-b.json", {
    ...installation,
    installation: "migration-b",
    listenerPriority: 1002,
    generations: {
      v5: {
        ...installation.generations.v5,
        oxide: { ...installation.generations.v5.oxide, portal: `0x${"5".repeat(40)}` },
      },
    },
  })
  assert.throws(() => resolveTarget(root, "dev/migration-a"), /NameRegistry is shared/)
  write("deployments/dev/migration-b.json", {
    ...installation,
    installation: "migration-b",
    listenerPriority: 1002,
    generations: {},
  })
  installation.generations.v5.nodeUrl += "\nGITHUB_ENV=bad"
  write("deployments/dev/migration-a.json", installation)
  assert.throws(() => resolveTarget(root, "dev/migration-a"), /Aztec node URL/)
})

test("release digests are independent of object key order", () => {
  assert.equal(digest({ a: 1, b: { d: 4, c: 3 } }), digest({ b: { c: 3, d: 4 }, a: 1 }))
})

test("registration mode configures paired wallet and backend test behavior", () => {
  const { root, write, installation } = fixture()
  const campaign = resolveTarget(root, "dev/migration-a")
  assert.equal(targetEnvironment(campaign).VITE_ACCOUNT_SERVICE_TEST_MODE, "false")
  write("deployments/dev/migration-a.json", { ...installation, registrationMode: "test" })
  const target = resolveTarget(root, "dev/migration-a")
  assert.equal(target.registrationMode, "test")
  assert.equal(targetEnvironment(target).VITE_ACCOUNT_SERVICE_TEST_MODE, "true")
  assert.equal(targetEnvironment(target).VITE_ADMISSION_GATE, "false")
  assert.equal(target.walletOrigin, campaign.walletOrigin)
})
