import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  ClaimFpcCatalogUnavailableError,
  claimFpcCatalogAddresses,
  fieldToL1Address,
  identityBindingFromConfig,
} from "../../src/services/claimFpcIdentityCatalog.js"

const CURRENT = `0x${"0b".repeat(32)}`
const RETIRED = `0x${"0a".repeat(32)}`

describe("fieldToL1Address", () => {
  it("left-pads a short field to twenty bytes", () => {
    expect(fieldToL1Address(0xf1n)).toBe(`0x${"00".repeat(19)}f1`)
  })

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
  it("maps the three config words to the generation's triple", () => {
    expect(
      identityBindingFromConfig(RETIRED, {
        factory_address: 0xc1n,
        implementation_address: 0xd1n,
        name_portal_address: 0xe1n,
      }),
    ).toEqual({
      fpcAddress: RETIRED,
      accountFactory: `0x${"00".repeat(19)}c1`,
      implementation: `0x${"00".repeat(19)}d1`,
      namePortal: `0x${"00".repeat(19)}e1`,
    })
  })
})

describe("claimFpcCatalogAddresses", () => {
  const current = AztecAddress.fromStringUnsafe(CURRENT)

  it("lists the current instance first, then the retired ones", () => {
    expect(claimFpcCatalogAddresses(current, { retired: [{ address: RETIRED }] })).toEqual([
      CURRENT,
      RETIRED,
    ])
  })

  it("keeps a retired instance when the profile names no current one", () => {
    expect(claimFpcCatalogAddresses(undefined, { retired: [{ address: RETIRED }] })).toEqual([
      RETIRED,
    ])
  })

  it("names one address once when the retired list repeats the current instance", () => {
    expect(
      claimFpcCatalogAddresses(current, {
        retired: [{ address: CURRENT.toUpperCase() }, { address: RETIRED }],
      }),
    ).toEqual([CURRENT, RETIRED])
  })

  it("refuses a retired entry that names no address, because dropping it hides an account", () => {
    expect(() => claimFpcCatalogAddresses(current, { retired: [{}] })).toThrow(
      ClaimFpcCatalogUnavailableError,
    )
  })

  it("refuses a retired entry whose address is not a well-formed address", () => {
    expect(() => claimFpcCatalogAddresses(current, { retired: [{ address: 7 }] })).toThrow(
      ClaimFpcCatalogUnavailableError,
    )
    expect(() => claimFpcCatalogAddresses(current, { retired: [{ address: "0xabc" }] })).toThrow(
      ClaimFpcCatalogUnavailableError,
    )
  })

  it("refuses a retired list that is not a list, rather than reading it as none", () => {
    expect(() => claimFpcCatalogAddresses(current, { retired: "not-a-list" })).toThrow(
      ClaimFpcCatalogUnavailableError,
    )
  })

  it("refuses a profile that publishes no ClaimFPC at all, rather than reporting none", () => {
    expect(() => claimFpcCatalogAddresses(undefined, undefined)).toThrow(
      ClaimFpcCatalogUnavailableError,
    )
    expect(() => claimFpcCatalogAddresses(undefined, {})).toThrow(ClaimFpcCatalogUnavailableError)
    expect(() => claimFpcCatalogAddresses(undefined, { retired: [] })).toThrow(
      ClaimFpcCatalogUnavailableError,
    )
  })

  it("is the current instance alone when the profile publishes no retired list", () => {
    expect(claimFpcCatalogAddresses(current, undefined)).toEqual([CURRENT])
    expect(claimFpcCatalogAddresses(current, {})).toEqual([CURRENT])
  })

  it("refuses a good entry beside a malformed one, so no generation is quietly lost", () => {
    expect(() =>
      claimFpcCatalogAddresses(current, { retired: [{ address: RETIRED }, { address: null }] }),
    ).toThrow(ClaimFpcCatalogUnavailableError)
  })
})
