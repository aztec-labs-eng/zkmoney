import { describe, expect, it } from "vitest"
import { createHash } from "crypto"
import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { readContractLedger } from "../src/contractLedger.ts"
import { reconcileProfile } from "../src/reconcile.ts"
import type { DeploymentRelease } from "../src/releaseRecords.ts"
import { parseConfigProfile } from "../src/schema.ts"
import { stagingDoc } from "./helpers.ts"

/**
 * The end-to-end question the unit tests never asked: can the deploy path actually produce a
 * document `parseConfigProfile` accepts?
 *
 * Everything else in this package tests one function against fixtures written alongside it. Those
 * fixtures encode the controller's own narrower model of a release, so they pass whether or not the
 * real ledger can feed it. These tests start from the two artifacts that are actually committed —
 * `profiles/staging.json` and `address-registry/deployed-contracts.json` — and run the whole chain.
 */

const SHA = "b".repeat(40)
const AT = "2026-08-13T10:00:00Z"
const LEDGER = join(
  import.meta.dirname,
  "../../address-registry/deployed-contracts.json",
)
const SLOT = "0.0.3"

/**
 * The ten contracts a valid staging profile needs, by the shape each one takes. `accountFactory` is
 * the tenth and appears in none of these lists: the OxideAccountFactory is deployed by the operator
 * runbook, so no release of ours can record it and reconcile inherits it from the baseline version.
 */
const STANDING = ["accountFactory"] as const
const L2_INSTANCE = [
  "adminAccount",
  "sponsorFPC",
  "obsidionFPC",
  "oidcKeyRegistry",
  "passwordFPC",
  "claimFpc",
] as const
const L2_CLASS = ["paylinkDirect", "paylinkEmail", "alphaAccount"] as const

// Deterministic hex from an arbitrary label, so a fixture value is traceable to the thing it
// stands for without hand-counting nibbles.
const hex = (label: string, width: number) =>
  `0x${createHash("sha256").update(label).digest("hex").slice(0, width)}`
const field = (label: string) => hex(label, 64)
const l1 = (label: string) => hex(label, 40)

const POLICY_MANIFEST = {
  version: 1,
  depth: 6,
  root: field("a1"),
  entries: [{ kind: 1, target: field("b2"), selector: field("c3"), maxFee: "1000" }],
}

/**
 * A release covering every contract in the shape that contract actually takes. This is what the
 * deploy path has to be able to produce; if reconcile cannot turn this into a valid profile, no
 * real deploy can either.
 */
function completeRelease(overrides: Partial<DeploymentRelease> = {}): DeploymentRelease {
  const contracts: DeploymentRelease["components"]["contracts"] = {}
  for (const name of L2_INSTANCE) {
    contracts[name] = {
      address: field(`${name}/address`),
      classId: field(`${name}/classId`),
      artifactHash: field(`${name}/artifactHash`),
      recordedAt: AT,
      ...(name === "claimFpc"
        ? { meta: { configHash: field("cf"), policyManifest: POLICY_MANIFEST } }
        : {}),
    } as DeploymentRelease["components"]["contracts"][string]
  }
  for (const name of L2_CLASS) {
    // No address: a class deployed without a canonical instance has none to record.
    contracts[name] = { classId: field(`${name}/classId`), recordedAt: AT }
  }
  return {
    sourceCommit: SHA,
    target: "staging",
    profileId: "staging",
    network: "testnet",
    plan: {
      infra: false,
      backendServices: [],
      contracts: [...L2_INSTANCE, ...L2_CLASS],
    },
    components: { backend: {}, contracts },
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  }
}

/**
 * A ledger slot in the shape the deploy path must write once it records class ids: network-scoped
 * class ids for every L2 contract, policy metadata on ClaimFPC, and oxide's `assertedToken` row left
 * exactly as the real file has it — an empty placeholder that must be skipped, not read.
 */
function completeLedger(): Record<string, unknown> {
  const slot: Record<string, unknown> = {
    assertedToken: { address: { testnet: "", mainnet: "", sandbox: "" }, artifactHash: "" },
    l1Addresses: { sandbox: { token: l1("token"), portal: l1("portal") } },
  }
  for (const name of L2_INSTANCE) {
    const ledgerKey = name
    slot[ledgerKey] = {
      address: { testnet: field(`${name}/address`), mainnet: "", sandbox: "" },
      artifactHash: field(`${name}/artifactHash`),
      artifactHashByNetwork: { testnet: field(`${name}/artifactHash`) },
      classIdByNetwork: { testnet: field(`${name}/classId`) },
      ...(name === "claimFpc"
        ? { configHash: { testnet: field("cf") }, policyManifest: { testnet: POLICY_MANIFEST } }
        : {}),
    }
  }
  // The ledger keys these by their deploy names; `alphaAccount` is `obsidionAccountAlpha` there.
  const LEDGER_KEYS: Record<string, string> = { alphaAccount: "obsidionAccountAlpha" }
  for (const name of L2_CLASS) {
    slot[LEDGER_KEYS[name] ?? name] = { classIdByNetwork: { testnet: field(`${name}/classId`) } }
  }
  return { [SLOT]: slot, l1Addresses: { testnet: { factory: l1("factory") } } }
}

function writeLedger(ledger: Record<string, unknown>): string {
  const path = join(mkdtempSync(join(tmpdir(), "ledger-")), "deployed-contracts.json")
  writeFileSync(path, JSON.stringify(ledger, null, 2))
  return path
}

describe("release → profile, end to end", () => {
  it("turns a release covering all three contract shapes into a document the schema accepts", () => {
    const profile = parseConfigProfile(stagingDoc())
    const result = reconcileProfile({
      profile,
      release: completeRelease(),
      now: () => new Date(AT),
    })

    // The whole point: the composed document round-trips through the client-facing parser.
    const published = parseConfigProfile(result.profile)
    const version = published.versions[result.versionId]

    // Inherited, not recorded: it must survive reconcile untouched and keep its L1 shape.
    for (const name of STANDING) {
      expect(version.contracts[name], `${name} must be inherited as an L1 entry`).toEqual(
        profile.versions[profile.canonical].contracts[name],
      )
    }
    for (const name of L2_INSTANCE) {
      const entry = version.contracts[name] as Record<string, unknown>
      expect(entry.classId, `${name} must carry a class id`).toBeDefined()
      expect(entry.address, `${name} must carry an address`).toBeDefined()
      expect(entry.artifactHash, `${name} must not leak deploy evidence`).toBeUndefined()
    }
    for (const name of L2_CLASS) {
      const entry = version.contracts[name] as Record<string, unknown>
      expect(entry.classId, `${name} must carry a class id`).toBeDefined()
      expect(entry.address, `${name} is class-only and must have no invented address`).toBeUndefined()
    }
  })

  it("carries fresh ClaimFPC policy metadata from the release, never the previous version's", () => {
    const doc = stagingDoc()
    // A stale manifest the previous version happened to hold. Inheriting it against a newly
    // deployed address is the failure mode: consumers recompute the policy root, so the mismatch
    // surfaces at the wallet rather than at publish.
    doc.versions[doc.canonical].contracts.claimFpc = {
      address: field("99"),
      classId: field("88"),
      meta: { configHash: field("77"), policyManifest: { ...POLICY_MANIFEST, root: field("de") } },
    }
    const profile = parseConfigProfile(doc)

    const result = reconcileProfile({ profile, release: completeRelease(), now: () => new Date(AT) })
    const entry = result.profile.versions[result.versionId].contracts.claimFpc as Record<string, any>

    expect(entry.address).toBe(field("claimFpc/address"))
    expect(entry.meta?.policyManifest?.root).toBe(POLICY_MANIFEST.root)
    expect(entry.meta?.configHash).toBe(field("cf"))
  })

  it("refuses to publish a policy-bearing contract whose policy metadata is missing", () => {
    const release = completeRelease()
    const claim = release.components.contracts.claimFpc as Record<string, unknown>
    delete claim.meta

    expect(() =>
      reconcileProfile({ profile: parseConfigProfile(stagingDoc()), release, now: () => new Date(AT) }),
    ).toThrow(/claimFpc/)
  })

  /**
   * The committed ledger cannot yet feed a profile, and this pins exactly why: the rows it holds
   * predate class-id recording, so every L2 instance is missing the one field a wallet verifies
   * against. It is asserted rather than skipped so that backfilling the ledger — or landing a real
   * deploy that records class ids — turns this test red and forces it to be replaced by the
   * round-trip below.
   */
  it("names the committed ledger's remaining gap", () => {
    expect(() => readContractLedger(LEDGER, SLOT, "testnet")).toThrow(/missing classIdByNetwork/)
  })

  it("skips ledger rows no profile carries, rather than failing the read", () => {
    // `assertedToken` is oxide's, and its row is an empty placeholder. Before the catalog drove this,
    // its presence failed the whole reconcile.
    const complete = completeLedger()
    delete (complete[SLOT] as Record<string, unknown>).adminAccount
    const facts = readContractLedger(writeLedger(complete), SLOT, "testnet")
    expect(Object.keys(facts)).not.toContain("assertedToken")
    expect(Object.keys(facts)).not.toContain("adminAccount")
  })

  it("round-trips a complete ledger into a document the schema accepts", () => {
    const facts = readContractLedger(writeLedger(completeLedger()), SLOT, "testnet")
    expect(Object.keys(facts).sort()).toEqual([...L2_CLASS, ...L2_INSTANCE].sort())

    const contracts = Object.fromEntries(
      Object.entries(facts).map(([name, fact]) => [name, { ...fact, recordedAt: AT }]),
    )
    const result = reconcileProfile({
      profile: parseConfigProfile(stagingDoc()),
      release: completeRelease({
        plan: { infra: false, backendServices: [], contracts: Object.keys(contracts) },
        components: { backend: {}, contracts },
      }),
      now: () => new Date(AT),
    })

    const published = parseConfigProfile(result.profile)
    const version = published.versions[result.versionId]
    // The class-only contracts came out of the ledger with class ids and no invented addresses.
    for (const name of L2_CLASS) {
      expect((version.contracts[name] as Record<string, unknown>).address).toBeUndefined()
    }
    // ClaimFPC's policy metadata survived the ledger → release → profile trip.
    const claim = version.contracts.claimFpc as Record<string, any>
    expect(claim.meta.policyManifest.root).toBe(POLICY_MANIFEST.root)
  })
})
