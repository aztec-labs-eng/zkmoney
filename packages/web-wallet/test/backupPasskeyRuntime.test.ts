// @vitest-environment node
import { encodeUserHandle } from "@obsidion/passkey-web"
import type { FundingAmount } from "@obsidion/sdk"
import type { Address } from "viem"
import { describe, expect, it, vi } from "vitest"

vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({}) }))
vi.mock("../src/features/identity/walletIdentity", () => ({ loadWalletIdentity: () => null }))
vi.mock("../src/features/backupPasskey/backupRotationStore", () => ({
  getBackupRotationStore: () => ({}),
}))

const { backupUserName, signedChangeFor, sweepFunding } = await import(
  "../src/features/backupPasskey/backupPasskeyRuntime"
)

const OWNER = `0x${"ab".repeat(20)}` as Address

describe("backupUserName", () => {
  it("uses the tag when the identity has one", () => {
    expect(backupUserName("brave-otter-42", OWNER)).toBe("brave-otter-42")
  })

  it("falls back to a short owner the user handle accepts", () => {
    for (const handle of [undefined, ""]) {
      const name = backupUserName(handle, OWNER)
      expect(name).toBe("0xabab…abab")
      expect(() => encodeUserHandle(name)).not.toThrow()
    }
    expect(() => encodeUserHandle(OWNER)).toThrow()
  })
})

describe("sweepFunding", () => {
  const live = (over: Partial<FundingAmount["breakdown"]> = {}): FundingAmount => {
    const breakdown = {
      withdrawalFee: 10n,
      proverTip: 0n,
      relayerTip: 5n,
      sweepTip: 7n,
      beneficiaryFee: 3n,
      minCredited: 100n,
      margin: 50n,
      ...over,
    }
    const credited = breakdown.minCredited + breakdown.margin
    const b = breakdown
    return {
      amount:
        b.withdrawalFee + b.proverTip + b.relayerTip + b.sweepTip + b.beneficiaryFee + credited,
      credited,
      breakdown,
    }
  }

  it("is what the deposit address holds once the funding is withdrawn: the live amount before a plan, the saved one after", () => {
    expect(sweepFunding(live(), undefined)).toBe(7n + 3n + 150n)
    expect(sweepFunding(live(), "175")).toBe(160n)
  })

  it("refuses a saved funding the route's current charges no longer leave sweepable", () => {
    expect(sweepFunding(live({ withdrawalFee: 70n }), "175")).toBeUndefined()
    expect(sweepFunding(live({ minCredited: 200n }), "175")).toBeUndefined()
    expect(sweepFunding(live({ sweepTip: 60n }), "175")).toBeUndefined()
  })
})

describe("signedChangeFor", () => {
  const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
  const rotation = {
    expectedKeys: [{ key: { qx: word(14), qy: word(15) } }],
    builtOver: { l2Address: word(10) },
    add: { pubkey: { qx: word(21), qy: word(22) } },
  }
  const root = `${word(14).slice(2)}${word(15).slice(2)}`

  it("names the account the change was built over and the key it adds, for the root that signed it", () => {
    expect(signedChangeFor(rotation, root.toUpperCase())).toEqual({
      source: word(10),
      add: `${word(21).slice(2)}${word(22).slice(2)}`,
    })
  })

  it("refuses a session signed in with another passkey", () => {
    const other = `${word(21).slice(2)}${word(22).slice(2)}`
    expect(() => signedChangeFor(rotation, other)).toThrow("first passkey")
    expect(() => signedChangeFor({ ...rotation, expectedKeys: [] }, root)).toThrow("first passkey")
  })

  it("refuses a record with nothing signed", () => {
    expect(() => signedChangeFor(undefined, root)).toThrow("nothing signed")
  })
})
