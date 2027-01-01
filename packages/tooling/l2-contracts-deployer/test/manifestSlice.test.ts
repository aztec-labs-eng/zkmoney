/**
 * The contracts slice is the deployment's published provenance: which class every client should
 * accept and which address it lives at. A wrong artifact mapping is invisible on-chain and wrong
 * forever in the document, so the mapping itself is asserted rather than the output it happens to
 * produce.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  SchnorrAccountContractArtifact,
  SchnorrInitializerlessAccountContractArtifact,
} from "@aztec-labs/accounts/schnorr"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractName } from "@obsidion/core/types"
import {
  ADMIN_ACCOUNT_ARTIFACT,
  buildManifestSlice,
  carryRetiredClaimFpc,
  readSeedEnvelope,
  manifestArtifacts,
  manifestClassIds,
  manifestOxideProvenance,
  resolveManifestHandoff,
  writeManifestEnvelope,
} from "../src/manifestSlice.js"
import type { ManifestEnvelope, ManifestSliceInput } from "../src/manifestSlice.js"

/** A stand-in that carries only the contract it came from, so the mapping is what gets asserted. */
const tagged = (contract: ContractName) => ({ tag: contract } as unknown as ContractArtifact)

const CATALOG: Partial<Record<ContractName, ContractArtifact>> = Object.fromEntries(
  (
    [
      "sponsorFPC",
      "oidcKeyRegistry",
      "passwordFPC",
      "claimFpc",
      "paylinkDirect",
      "paylinkEmail",
      "obsidionAccountAlpha",
      "linkLocator",
      "noticeboard",
      "oxideToken",
    ] as const
  ).map((contract) => [contract, tagged(contract)]),
)

const hex = (n: number, bytes: number) => "0x" + n.toString(16).padStart(bytes * 2, "0")
const CLASS = (n: number) => hex(n, 32)
const L2 = (n: number) => hex(0xa0 + n, 32)

const CLASS_IDS: Record<string, string> = {
  adminAccount: CLASS(1),
  sponsorFPC: CLASS(2),
  oidcKeyRegistry: CLASS(4),
  passwordFPC: CLASS(5),
  claimFpc: CLASS(6),
  paylinkDirect: CLASS(7),
  paylinkEmail: CLASS(8),
  obsidionAccountAlpha: CLASS(9),
  linkLocator: CLASS(11),
  noticeboard: CLASS(12),
}

const CONFIG = {
  relayLedger: L2(13),
  namePortalRecipient: L2(14),
  rails: [
    { name: "registration", gate: "nameClaim" },
    { name: "registered", gate: "registration" },
  ],
}

const testnetInput = (overrides: Partial<ManifestSliceInput> = {}): ManifestSliceInput => ({
  classIds: CLASS_IDS,
  addresses: {
    adminAccount: L2(1),
    sponsorFPC: L2(2),
    oidcKeyRegistry: L2(4),
    claimFpc: L2(5),
    passwordFPC: L2(6),
  },
  claimFpcMeta: { config: CONFIG },
  ...overrides,
})

describe("manifest artifact mapping", () => {
  it("takes the admin's class id from the initializerless account artifact, not the ordinary one", async () => {
    expect(ADMIN_ACCOUNT_ARTIFACT).toBe(SchnorrInitializerlessAccountContractArtifact)

    const initializerless = await manifestClassIds({ adminAccount: ADMIN_ACCOUNT_ARTIFACT })
    const ordinary = await manifestClassIds({ adminAccount: SchnorrAccountContractArtifact })

    expect(initializerless.adminAccount).not.toEqual(ordinary.adminAccount)
  })

  it("maps every manifest entry to its own contract's artifact", () => {
    expect(manifestArtifacts(CATALOG)).toEqual({
      adminAccount: ADMIN_ACCOUNT_ARTIFACT,
      sponsorFPC: tagged("sponsorFPC"),
      oidcKeyRegistry: tagged("oidcKeyRegistry"),
      passwordFPC: tagged("passwordFPC"),
      claimFpc: tagged("claimFpc"),
      paylinkDirect: tagged("paylinkDirect"),
      paylinkEmail: tagged("paylinkEmail"),
      obsidionAccountAlpha: tagged("obsidionAccountAlpha"),
      linkLocator: tagged("linkLocator"),
      noticeboard: tagged("noticeboard"),
    })
  })

  it("fails loudly when a catalog artifact is missing", () => {
    const { claimFpc: _dropped, ...incomplete } = CATALOG
    expect(() => manifestArtifacts(incomplete)).toThrow(/claimFpc/)
  })
})

describe("manifest slice", () => {
  it("emits addresses, class ids and ClaimFPC's config for a testnet deployment", () => {
    expect(buildManifestSlice(testnetInput())).toEqual({
      contracts: {
        adminAccount: { address: L2(1), classId: CLASS(1) },
        sponsorFPC: { address: L2(2), classId: CLASS(2) },
        oidcKeyRegistry: { address: L2(4), classId: CLASS(4) },
        claimFpc: { address: L2(5), classId: CLASS(6), meta: { config: CONFIG } },
        passwordFPC: { address: L2(6), classId: CLASS(5) },
        paylinkDirect: { classId: CLASS(7) },
        paylinkEmail: { classId: CLASS(8) },
        obsidionAccountAlpha: { classId: CLASS(9) },
        linkLocator: { classId: CLASS(11) },
        noticeboard: { classId: CLASS(12) },
      },
    })
  })

  it("omits a contract this run did not deploy", () => {
    const { passwordFPC: _absent, ...addresses } = testnetInput().addresses
    const { contracts } = buildManifestSlice(testnetInput({ addresses }))

    expect(contracts).not.toHaveProperty("passwordFPC")
    expect(contracts).toHaveProperty("claimFpc")
  })

  it("refuses a ClaimFPC without the config its address commits to", () => {
    expect(() => buildManifestSlice(testnetInput({ claimFpcMeta: undefined }))).toThrow(
      /without its config/,
    )
  })

  it("refuses an address for anything it does not publish an instance of", () => {
    const poisoned = testnetInput({
      addresses: { ...testnetInput().addresses, oxideToken: L2(9) },
      classIds: { ...CLASS_IDS, oxideToken: CLASS(10) },
    })

    expect(() => buildManifestSlice(poisoned)).toThrow(/oxideToken/)
  })

  it("fails loudly when a deployed contract has no class id", () => {
    const { claimFpc: _missing, ...classIds } = CLASS_IDS

    expect(() => buildManifestSlice(testnetInput({ classIds }))).toThrow(/claimFpc/)
  })
})

describe("manifest handoff", () => {
  it("leaves a deploy with neither option chain-only", () => {
    expect(resolveManifestHandoff({})).toBeUndefined()
  })

  it("refuses half a handoff", () => {
    expect(() => resolveManifestHandoff({ manifestSlicePath: "/run/contracts.json" })).toThrow(
      /pair/,
    )
    expect(() => resolveManifestHandoff({ sourceCommit: "a".repeat(40) })).toThrow(/pair/)
  })

  it("carries both through when the pipeline supplies them", () => {
    expect(
      resolveManifestHandoff({
        manifestSlicePath: "/run/contracts.json",
        sourceCommit: "a".repeat(40),
      }),
    ).toEqual({ slicePath: "/run/contracts.json", gitSha: "a".repeat(40) })
  })
})

describe("manifest envelope", () => {
  let dir: string

  const oxide = {
    manifestUrl: "https://env.example/manifest.json",
    portal: "0x92308cE04e2416f20b03e941a14F9238C3603334",
    timestamp: "2026-08-19T12:00:00Z",
  }

  const envelope = () => ({
    network: "testnet",
    slot: "0.0.3",
    gitSha: "a".repeat(40),
    oxide,
    ...buildManifestSlice(testnetInput()),
  })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "manifest-slice-"))
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("carries the run's identity and oxide provenance beside the slice", () => {
    const path = join(dir, "run", "contracts.json")
    writeManifestEnvelope(path, envelope())

    const written = JSON.parse(readFileSync(path, "utf8"))
    expect(written).toMatchObject({
      network: "testnet",
      slot: "0.0.3",
      gitSha: "a".repeat(40),
      oxide,
    })
  })

  it("creates the parent directory and leaves no staging file behind", () => {
    const runDir = join(dir, "nested", "run")
    writeManifestEnvelope(join(runDir, "contracts.json"), envelope())

    expect(readdirSync(runDir)).toEqual(["contracts.json"])
    expect(existsSync(join(runDir, "contracts.json.tmp"))).toBe(false)
  })
})

describe("oxide provenance", () => {
  const read = (gitSha: string) => ({
    manifestUrl: "https://env-registry.example/staging.json",
    tuple: {
      timestamp: "2026-08-19T12:00:00Z",
      gitSha,
      portal: "0x92308cE04e2416f20b03e941a14F9238C3603334",
    },
  })

  it("carries the entry's commit when it names one", () => {
    expect(manifestOxideProvenance(read("a".repeat(40)))).toEqual({
      manifestUrl: "https://env-registry.example/staging.json",
      portal: "0x92308cE04e2416f20b03e941a14F9238C3603334",
      timestamp: "2026-08-19T12:00:00Z",
      gitSha: "a".repeat(40),
    })
  })

  it("drops a placeholder sha rather than publishing a pin nothing can match", () => {
    for (const placeholder of ["local", "", "A".repeat(40), "abc123", "0".repeat(40)]) {
      expect(manifestOxideProvenance(read(placeholder))).not.toHaveProperty("gitSha")
    }
  })
})

describe("readSeedEnvelope", () => {
  it("replaces an empty seed with a complete envelope and no retired ClaimFPC history", () => {
    const dir = mkdtempSync(join(tmpdir(), "seed-"))
    const path = join(dir, "contracts.json")
    writeFileSync(path, JSON.stringify({ contracts: {} }))

    const retired = carryRetiredClaimFpc(readSeedEnvelope(path), L2(5))
    expect(retired).toEqual([])

    writeManifestEnvelope(path, {
      network: "testnet",
      slot: "0.0.3",
      gitSha: "a".repeat(40),
      oxide: {
        manifestUrl: "https://env-registry.example/staging.json",
        portal: "0x" + "ab".repeat(20),
        timestamp: "2026-08-19T12:00:00Z",
      },
      ...buildManifestSlice(testnetInput({ claimFpcMeta: { config: CONFIG, retired } })),
    })

    const fresh = JSON.parse(readFileSync(path, "utf8"))
    expect(fresh.contracts.claimFpc.meta).toEqual({ config: CONFIG })
    expect(fresh.contracts).toHaveProperty("sponsorFPC")
    rmSync(dir, { recursive: true, force: true })
  })

  it("is undefined when no seed file exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "seed-"))
    expect(readSeedEnvelope(join(dir, "missing.json"))).toBeUndefined()
    rmSync(dir, { recursive: true, force: true })
  })

  it("throws on a seed file that does not parse", () => {
    const dir = mkdtempSync(join(tmpdir(), "seed-"))
    const path = join(dir, "contracts.json")
    writeFileSync(path, "{ truncated")
    expect(() => readSeedEnvelope(path)).toThrow(SyntaxError)
    rmSync(dir, { recursive: true, force: true })
  })

  it("refuses a seed whose ClaimFPC record the carry cannot read", () => {
    const dir = mkdtempSync(join(tmpdir(), "seed-"))
    const path = join(dir, "contracts.json")
    const A = "0x" + "0a".repeat(32)
    const B = "0x" + "0b".repeat(32)
    const seed = (claimFpc: unknown) => {
      writeFileSync(path, JSON.stringify({ contracts: { claimFpc } }))
      return () => readSeedEnvelope(path)
    }
    expect(seed({ address: 7 })).toThrow(/no string address/)
    expect(seed({ address: "0x0aa" })).toThrow(/32-byte/)
    expect(seed({ address: A, meta: "config" })).toThrow(/meta is not an object/)
    expect(seed({ address: A, meta: {} })).toThrow(/no config and no policyManifest/)
    expect(seed({ address: A, meta: { config: false } })).toThrow(/no config and no policyManifest/)
    expect(seed({ address: A, meta: { config: {}, retired: {} } })).toThrow(/not an array/)
    expect(seed({ address: A, meta: { config: {}, retired: [{ config: {} }] } })).toThrow(
      /retired\[0\]/,
    )
    expect(
      seed({ address: A, meta: { config: {}, retired: [{ address: "0x0bb", config: {} }] } }),
    ).toThrow(/32-byte/)
    for (const unusable of [{ address: B }, { address: B, config: false }]) {
      expect(seed({ address: A, meta: { config: {}, retired: [unusable] } })).toThrow(
        /retired\[0\]/,
      )
    }
    expect(
      seed({
        address: A,
        meta: {
          config: {},
          retired: [
            { address: B, config: {} },
            { address: B.toUpperCase().replace("0X", "0x"), policyManifest: {} },
          ],
        },
      }),
    ).toThrow(/twice/)
    expect(
      seed({
        address: A,
        meta: { policyManifest: {}, retired: [{ address: B, policyManifest: {} }] },
      })(),
    ).toBeDefined()
    expect(
      seed({ address: A, meta: { config: {}, retired: [{ address: B, config: {} }] } })(),
    ).toBeDefined()
    expect(seed({ address: A })()).toBeDefined()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe("carryRetiredClaimFpc", () => {
  const CONFIG_A = { namePortal: "0x0a" }
  const CONFIG_B = { namePortal: "0x0b" }
  const POLICY = { root: "0x0c" }
  const envelope = (claimFpc: Record<string, unknown>): ManifestEnvelope =>
    ({ contracts: { claimFpc } } as unknown as ManifestEnvelope)

  it("moves the displaced live record into retired, deduped by address", () => {
    const prev = envelope({ address: "0x0AA", meta: { config: CONFIG_A } })
    const once = carryRetiredClaimFpc(prev, "0x0bb")
    expect(once).toEqual([{ address: "0x0AA", config: CONFIG_A }])
    const again = carryRetiredClaimFpc(
      envelope({ address: "0x0aa", meta: { config: CONFIG_A, retired: once } }),
      "0x0bb",
    )
    expect(again).toEqual([{ address: "0x0aa", config: CONFIG_A }])
  })

  it("carries the policy of an instance that keeps its config on chain", () => {
    const prev = envelope({
      address: "0x0aa",
      meta: { configHash: "0x01", policyManifest: POLICY, retired: [] },
    })
    expect(carryRetiredClaimFpc(prev, "0x0bb")).toEqual([
      { address: "0x0aa", policyManifest: POLICY },
    ])
  })

  it("replaces a same-address entry whose config differs", () => {
    const prev = envelope({
      address: "0x0aa",
      meta: {
        config: CONFIG_B,
        retired: [{ address: "0x0AA", config: CONFIG_A }],
      },
    })
    expect(carryRetiredClaimFpc(prev, "0x0bb")).toEqual([{ address: "0x0aa", config: CONFIG_B }])
  })

  it("drops a retired entry equal to the new live address (crash-after-retire leftovers)", () => {
    const prev = envelope({
      address: "0x0bb",
      meta: {
        config: CONFIG_B,
        retired: [{ address: "0x0BB", config: CONFIG_A }],
      },
    })
    expect(carryRetiredClaimFpc(prev, "0x0bb")).toEqual([])
  })

  it("is empty without a previous envelope or without an address/config pair", () => {
    expect(carryRetiredClaimFpc(undefined, "0x0bb")).toEqual([])
    expect(carryRetiredClaimFpc(envelope({ address: "0x0aa", meta: {} }), "0x0bb")).toEqual([])
  })

  it("throws on a carried entry without a string address", () => {
    const prev = envelope({
      address: "0x0aa",
      meta: { config: CONFIG_A, retired: [{ config: CONFIG_B }] },
    })
    expect(() => carryRetiredClaimFpc(prev, "0x0bb")).toThrow(/retired\[0\]/)
  })

  it("carried retired entries precede the displaced live record", () => {
    const prev = envelope({
      address: "0x0aa",
      meta: {
        config: CONFIG_A,
        retired: [{ address: "0x099", policyManifest: POLICY }],
      },
    })
    expect(carryRetiredClaimFpc(prev, "0x0bb")).toEqual([
      { address: "0x099", policyManifest: POLICY },
      { address: "0x0aa", config: CONFIG_A },
    ])
  })
})
