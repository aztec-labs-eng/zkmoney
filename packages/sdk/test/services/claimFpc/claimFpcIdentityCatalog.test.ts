import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractService } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"
import {
  ClaimFpcCatalogUnavailableError,
  bindClaimFpcCatalog,
  claimFpcCatalogEntries,
  fieldToL1Address,
  identityBindingFromConfig,
  readClaimFpcIdentityCatalog,
  type ClaimFpcConfigFields,
} from "../../../src/services/claimFpc/claimFpcIdentityCatalog.js"
import { openRailSpec, testClaimFpcConfigJson } from "../../utils/claimFpc/testClaimFpcConfig.js"

const CURRENT = `0x${"0b".repeat(32)}`
const RETIRED = `0x${"0a".repeat(32)}`
const OLDER = `0x${"09".repeat(32)}`

const PORTAL = `0x${"00".repeat(19)}e1`
const OTHER_PORTAL = `0x${"00".repeat(19)}e2`
const ZERO_PORTAL = `0x${"00".repeat(20)}`

const withPortal: ClaimFpcConfigFields = {
  factory_address: 0xc1n,
  implementation_address: 0xd1n,
  name_portal_address: 0xe1n,
}
/** A pre-portal class: the field is not in its struct at all. */
const withoutPortal: ClaimFpcConfigFields = {
  factory_address: 0xc2n,
  implementation_address: 0xd2n,
}

describe("fieldToL1Address", () => {
  it("keeps a full-width address", () => {
    expect(fieldToL1Address(BigInt(`0x${"c1".repeat(20)}`))).toBe(`0x${"c1".repeat(20)}`)
  })

  it("refuses a field wider than an L1 address rather than truncating it", () => {
    expect(() => fieldToL1Address(BigInt(`0x${"c1".repeat(21)}`))).toThrow(
      /wider than an L1 address/,
    )
  })
})

describe("identityBindingFromConfig", () => {
  it("takes the lent portal when the config has none", () => {
    expect(identityBindingFromConfig(RETIRED, withoutPortal, OTHER_PORTAL)).toEqual({
      fpcAddress: RETIRED,
      accountFactory: `0x${"00".repeat(19)}c2`,
      implementation: `0x${"00".repeat(19)}d2`,
      namePortal: OTHER_PORTAL,
    })
  })

  it("reads a zero portal as a value, not an absence", () => {
    const zero = { ...withoutPortal, name_portal_address: 0n }
    expect(identityBindingFromConfig(RETIRED, zero, OTHER_PORTAL).namePortal).toBe(ZERO_PORTAL)
  })

  it("refuses a config missing a factory or implementation, naming the FPC", () => {
    const noFactory = { implementation_address: 0xd1n, name_portal_address: 0xe1n }
    expect(() =>
      identityBindingFromConfig(RETIRED, noFactory as unknown as ClaimFpcConfigFields),
    ).toThrow(new RegExp(`${RETIRED}.*factory_address`))
    const noImplementation = { factory_address: 0xc1n, name_portal_address: 0xe1n }
    expect(() =>
      identityBindingFromConfig(RETIRED, noImplementation as unknown as ClaimFpcConfigFields),
    ).toThrow(new RegExp(`${RETIRED}.*implementation_address`))
  })
})

describe("bindClaimFpcCatalog", () => {
  it("leaves a retired config's own portal alone", async () => {
    const own = { ...withoutPortal, name_portal_address: 0xe2n }
    const bindings = await bindClaimFpcCatalog(CURRENT, [
      { fpcAddress: CURRENT, config: withPortal },
      { fpcAddress: RETIRED, config: own },
    ])
    expect(bindings[1]!.namePortal).toBe(OTHER_PORTAL)
  })

  it("finds the current FPC in any position and however its address is cased", async () => {
    const bindings = await bindClaimFpcCatalog(CURRENT.toUpperCase(), [
      { fpcAddress: RETIRED, config: withoutPortal },
      { fpcAddress: OLDER, config: withoutPortal },
      { fpcAddress: CURRENT, config: withPortal },
    ])
    expect(bindings.map((b) => b.namePortal)).toEqual([PORTAL, PORTAL, PORTAL])
  })

  it("never lends the current FPC a portal: a current config without one is refused", async () => {
    await expect(
      bindClaimFpcCatalog(CURRENT, [
        { fpcAddress: CURRENT, config: withoutPortal },
        { fpcAddress: RETIRED, config: withPortal },
      ]),
    ).rejects.toThrow(new RegExp(`${CURRENT}.*name_portal_address`))
  })

  it("refuses a retired config without a portal when the profile names no current FPC", async () => {
    await expect(
      bindClaimFpcCatalog(undefined, [{ fpcAddress: RETIRED, config: withoutPortal }]),
    ).rejects.toThrow(ClaimFpcCatalogUnavailableError)
  })

  it("binds a retired-only profile whose configs are complete", async () => {
    const bindings = await bindClaimFpcCatalog(undefined, [
      { fpcAddress: RETIRED, config: withPortal },
      { fpcAddress: OLDER, config: { ...withPortal, name_portal_address: 0xe2n } },
    ])
    expect(bindings.map((b) => b.namePortal)).toEqual([PORTAL, OTHER_PORTAL])
  })

  it("names the FPC whose field is wider than an address", async () => {
    const wide = { ...withPortal, name_portal_address: BigInt(`0x${"c1".repeat(21)}`) }
    await expect(
      bindClaimFpcCatalog(CURRENT, [
        { fpcAddress: CURRENT, config: withPortal },
        { fpcAddress: RETIRED, config: wide },
      ]),
    ).rejects.toThrow(new RegExp(`${RETIRED} does not answer:.*wider than an L1 address`))
  })
})

describe("readClaimFpcIdentityCatalog", () => {
  /** A profile whose record is `meta`. No artifact is there to read, so a chain read fails. */
  const profile = (meta: Record<string, unknown>) => {
    const asked: string[] = []
    const contractService = {
      getContractRecord: async () => ({ address: AztecAddress.fromStringUnsafe(CURRENT), meta }),
      getArtifactForContract: (_name: string, address: AztecAddress) => {
        asked.push(address.toString())
        return address.toString() === RETIRED
          ? Promise.reject(new Error("no artifact for this class"))
          : new Promise(() => {})
      },
    } as unknown as ContractService
    return { asked, read: () => readClaimFpcIdentityCatalog({} as ObsidionWallet, contractService) }
  }

  it("binds generations that publish their config without reading the chain", async () => {
    const config = await testClaimFpcConfigJson([openRailSpec()])
    const { asked, read } = profile({ config, retired: [{ address: RETIRED, config }] })
    const identity = {
      accountFactory: config.accountFactory.toLowerCase(),
      implementation: config.accountImplementation.toLowerCase(),
      namePortal: config.namePortal.toLowerCase(),
    }
    expect(await read()).toEqual([
      { fpcAddress: CURRENT, ...identity },
      { fpcAddress: RETIRED, ...identity },
    ])
    expect(asked).toEqual([])
  })

  it("binds a retired generation whose config predates a rail's field", async () => {
    const config = await testClaimFpcConfigJson([openRailSpec()])
    const older = {
      ...config,
      rails: config.rails.map(({ maxRelayLifetime: _, ...rail }) => rail),
    }
    const { read } = profile({ config, retired: [{ address: RETIRED, config: older }] })
    expect((await read()).map(({ fpcAddress }) => fpcAddress)).toEqual([CURRENT, RETIRED])
  })

  it("reports a published config it cannot read against its FPC", async () => {
    const config = await testClaimFpcConfigJson([openRailSpec()])
    const { read } = profile({ config, retired: [{ address: RETIRED, config: { rails: [] } }] })
    await expect(read()).rejects.toThrow(
      new RegExp(`${RETIRED} does not answer: invalid ClaimFPC config`),
    )
  })

  it("reports a failed artifact lookup against the FPC it was for, without waiting on the others", async () => {
    const { asked, read } = profile({ retired: [{ address: RETIRED }] })
    await expect(read()).rejects.toThrow(
      new RegExp(`${RETIRED} does not answer: no artifact for this class`),
    )
    expect(asked).toEqual([CURRENT, RETIRED])
    // A serialised read would hang on the pending lookup; fail fast.
  }, 5_000)
})

describe("claimFpcCatalogEntries", () => {
  const current = AztecAddress.fromStringUnsafe(CURRENT)
  const config = { published: true }

  it("carries each generation's published config, and none for one that keeps it on chain", () => {
    const meta = { config, retired: [{ address: RETIRED, config }, { address: OLDER }] }
    expect(claimFpcCatalogEntries(current, meta)).toEqual([
      { fpcAddress: CURRENT, config },
      { fpcAddress: RETIRED, config },
      { fpcAddress: OLDER },
    ])
  })

  it("keeps a retired instance when the profile names no current one", () => {
    expect(claimFpcCatalogEntries(undefined, { retired: [{ address: RETIRED }] })).toEqual([
      { fpcAddress: RETIRED },
    ])
  })

  it("names one address once when the retired list repeats the current instance", () => {
    expect(
      claimFpcCatalogEntries(current, {
        config,
        retired: [{ address: CURRENT.toUpperCase() }, { address: RETIRED }],
      }),
    ).toEqual([{ fpcAddress: CURRENT, config }, { fpcAddress: RETIRED }])
  })

  it.each([
    ["that names no address, because dropping it hides an account", [{}]],
    ["whose address is not a string", [{ address: 7 }]],
    ["whose address is not well formed", [{ address: "0xabc" }]],
    ["beside a good one, so no generation is lost", [{ address: RETIRED }, { address: null }]],
  ])("refuses a retired entry %s", (_, retired) => {
    expect(() => claimFpcCatalogEntries(current, { retired })).toThrow(
      ClaimFpcCatalogUnavailableError,
    )
  })

  it("refuses a retired list that is not a list, rather than reading it as none", () => {
    expect(() => claimFpcCatalogEntries(current, { retired: "not-a-list" })).toThrow(
      ClaimFpcCatalogUnavailableError,
    )
  })

  it.each([
    ["no record", undefined],
    ["an empty record", {}],
    ["an empty retired list", { retired: [] }],
  ])("refuses a profile that publishes no ClaimFPC: %s", (_, meta) => {
    expect(() => claimFpcCatalogEntries(undefined, meta)).toThrow(ClaimFpcCatalogUnavailableError)
  })

  it("is the current instance alone when the profile publishes no retired list", () => {
    expect(claimFpcCatalogEntries(current, undefined)).toEqual([{ fpcAddress: CURRENT }])
    expect(claimFpcCatalogEntries(current, {})).toEqual([{ fpcAddress: CURRENT }])
  })
})
