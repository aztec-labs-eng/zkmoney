/**
 * The sdk's link sends and reads, as the sponsored link suites fake them. This file imports nothing
 * that loads the sdk, so the factory of a suite's sdk mock can import it.
 */
import { parseUnits, type Hex } from "viem"
import { vi } from "vitest"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"

export const L2_TX = `0x${"0a".repeat(32)}` as Hex
/** The active deployment's L2 token. */
export const L2_TOKEN = `0x${"11".repeat(32)}`

// Each fragment is its own link.
export const link = (fragment = "0xsecret") => ({
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  secret: { toString: () => fragment, toBuffer: () => new Uint8Array(32) },
  classId: { toString: () => "0x1234" },
  chainId: 31337,
  rollupVersion: 1,
})

/** The escrow note the burn spends; the link itself carries no amount. */
export const escrow = { amount: parseUnits("120", 18) }
/** What the claimer's rail has left to pay a batch, of what it grants each period. */
export const allowance = { spendable: 0n, granted: 0n }

// The burn is the sdk's; here it only reports a mined tx.
export const claimToL1 = vi.fn(async () => ({ txHash: L2_TX, blockNumber: 42 }))
// The link's other sends, as the boundary tests drive them.
export const sends = {
  createSponsoredPaylink: vi.fn(),
  claimSponsoredPaylink: vi.fn(),
  refundSponsoredPaylink: vi.fn(),
}
/**
 * The link's note read: none to read, one that never answers, none after `failsAfterMs`, or the
 * `note` it reads.
 */
export const noteRead: {
  hangs: boolean
  failsAfterMs: number
  note?: { amount: bigint; tokenAddress: { toString(): string } }
} = {
  hangs: false,
  failsAfterMs: 0,
}
/** A note in the active deployment's token. */
export const activeNote = (amount: bigint) => ({
  amount,
  tokenAddress: { toString: () => L2_TOKEN },
})

/** The sdk as `load` gives it, with a link's sends and reads faked. */
export const sdkFakes = async (load: <T>() => Promise<T>) => ({
  ...(await load<object>()),
  PaylinkService: class {
    sync_note = () =>
      noteRead.note
        ? Promise.resolve(noteRead.note)
        : noteRead.hangs
        ? new Promise<never>(() => {})
        : new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("no note")), noteRead.failsAfterMs),
          )
    claimSponsoredPaylinkToL1 = claimToL1
    createSponsoredPaylink = sends.createSponsoredPaylink
    claimSponsoredPaylink = sends.claimSponsoredPaylink
    refundSponsoredPaylink = sends.refundSponsoredPaylink
  },
  decodePaylinkInline: (fragment: string) => link(fragment),
  readPaylinkEscrowNote: async () => ({
    amount: escrow.amount,
    tokenAddress: { toString: () => L2_TOKEN },
  }),
  // The link's voucher still pays for one claim.
  paylinkVoucherUses: async () => 1,
  readClaimFpcAllowance: async () => ({
    subscribed: true,
    spendable: allowance.spendable,
    allowance: allowance.granted,
    refillPeriod: 86_400,
  }),
})
