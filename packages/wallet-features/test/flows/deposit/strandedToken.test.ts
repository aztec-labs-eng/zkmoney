// @vitest-environment node
/** The Settings recovery's read of ETH at a deposit address: an account's address recovers it, a legacy one cannot. */
import { describe, expect, it, vi } from "vitest"
import { zeroAddress, type Address } from "viem"
import { NATIVE_ETH, type SipaDeposit } from "@obsidion/front-core/headless"
import { readStrandedToken, type StrandedSession } from "../../../src/flows/deposit/strandedToken"

const SIPA = `0x${"5a".repeat(20)}` as Address
const ETH_MARKER = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" as Address
const ACCOUNT = { protocol: "factory" } as SipaDeposit["origin"]

/** A session that keeps one record for `SIPA`, with no identity to seed registrations from. */
function session(record: Partial<SipaDeposit>, ethBalance: bigint) {
  const getBalance = vi.fn(async () => ethBalance)
  const readContract = vi.fn(async () => {
    throw new Error("ETH has no ERC-20 to read")
  })
  const stored = { sipaAddress: SIPA, l1ChainId: 1, messageSecret: "0x1", ...record }
  return {
    page: { config: { l1ChainId: 1 }, chain: { l1Client: () => ({ getBalance, readContract }) } },
    identity: { get: () => ({ value: undefined }) },
    sipaDeposits: { get: async () => stored },
    sipaKeys: null,
    sipaAddresses: null,
  } as unknown as StrandedSession
}

describe("readStrandedToken of ETH", () => {
  it.each([zeroAddress, ETH_MARKER])(
    "reads an account address's ETH balance, named %s",
    async (eth) => {
      const found = await readStrandedToken(
        session({ origin: ACCOUNT }, 1_500_000_000_000_000n),
        SIPA,
        eth,
        "mainnet",
      )
      expect(found).toMatchObject({ token: NATIVE_ETH, balance: "0.0015" })
    },
  )

  it.each([
    ["an account address holding none", { origin: ACCOUNT }, 0n, "recovery.noEth"],
    ["a legacy address, which has no recoverETH", {}, 5n, "recovery.ethUnsupported"],
  ] as const)("refuses %s", async (_, record, balance, code) => {
    await expect(
      readStrandedToken(session(record, balance), SIPA, zeroAddress, "mainnet"),
    ).rejects.toMatchObject({
      code,
    })
  })
})
