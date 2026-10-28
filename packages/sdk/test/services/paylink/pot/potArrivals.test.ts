import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { SkyRoute, predictSkyEscrowAddressLocally } from "@oxide/experiments/sky/sky_savings.js"
import { getUserPayloadHash } from "@oxide/oxide-lib/content_hash.js"
import { computeDepositMessageHash } from "@oxide/oxide-lib/deposit_message_hashing.js"
import { encodePlainWithdrawalPayload } from "@oxide/oxide-lib/plain_withdrawal_executor.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import type { Hex } from "viem"
import {
  POT_CREDIT_BATCH,
  capSplitShares,
  padPotCredits,
  payoutTicketFromWire,
  payoutTicketProblem,
  payoutTicketToWire,
  planPotCreditBatches,
  potArrivalCommitment,
  potArrivalMessageHash,
  potArrivalNullifier,
  potArrivalSalt,
  potEscrowNonce,
  potEscrowTipRung,
  potOutEscrow,
  potOutLeg,
  potOutRecoverySalt,
  potOutSalt,
  type PayoutTicket,
  type PotOutDestination,
} from "../../../../src/services/paylink/pot/potArrivals.js"
import {
  POT_SHARE_CAP,
  derivePotSigningPubkey,
  signPayoutTicket,
} from "../../../../src/services/paylink/pot/potSigning.js"

// pnpm test src/services/paylink/potArrivals.test.ts

const CHAIN = { chainId: new Fr(31337n), version: new Fr(1n) }
const eth = (v: bigint) => EthAddress.fromString(`0x${v.toString(16).padStart(40, "0")}`)
const DAI = eth(0xda1n)
const FACTORY = "0x00000000000000000000000000000000000fac70" as const
const EXECUTOR = eth(0x5e1n)

function destination(over: Partial<PotOutDestination["escrowArgs"]> = {}): PotOutDestination {
  return {
    factory: FACTORY,
    escrowArgs: {
      route: SkyRoute.Unstake,
      recipientCommitment: new Fr(0x11n).toString() as Hex,
      recoveryCommitment: deriveRecoveryCommitment(new Fr(7n), eth(0xbeefn)).toString() as Hex,
      relayerTip: 10n ** 18n,
      nonce: new Fr(0x33n).toString() as Hex,
      ...over,
    },
    releaseTip: 2n * 10n ** 18n,
  }
}

describe("potArrivals", () => {
  // Pinned in libs/split_link_note/src/test.nr: nhk_app 0x42.
  it("mirrors the noir arrival salt and nullifier vectors", () => {
    expect(potArrivalSalt(new Fr(0x42n), 1).toString()).toBe(
      "0x25543016bc42aa4b4162a1a56f2680dc7293138bccfa728408a7f1da3af17dbb",
    )
    expect(potArrivalNullifier(new Fr(0x99n), new Fr(0x42n)).toString()).toBe(
      "0x097b76d4a8fe2c2219815b550c68cd5aadf2bd22ecda80d18698a27b3f224fb8",
    )
  })

  it("gives each member one fixed commitment and a message only their salt opens", async () => {
    const nhk = Fr.random()
    const pot = await AztecAddress.random()
    const c0 = await potArrivalCommitment(nhk, 0, pot)
    expect(c0.equals(await computeRecipientCommitment(potArrivalSalt(nhk, 0), pot))).toBe(true)
    expect(c0.equals(await potArrivalCommitment(nhk, 1, pot))).toBe(false)
    expect(c0.equals(await potArrivalCommitment(Fr.random(), 0, pot))).toBe(false)

    const portal = {
      l1Portal: eth(0xb0n),
      l1ChainId: 31337n,
      l2Token: await AztecAddress.random(),
      rollupVersion: 1n,
    }
    const arrival = { memberIndex: 2, leafIndex: 77n, amount: 1_000n }
    const hash = await potArrivalMessageHash(portal, { nhkApp: nhk, pot, arrival })
    expect(
      hash.equals(
        await computeDepositMessageHash(portal, {
          sharedSecretSalt: potArrivalSalt(nhk, 2),
          recipient: pot,
          amount: 1_000n,
          messageLeafIndex: new Fr(77n),
        }),
      ),
    ).toBe(true)
    for (const other of [
      { ...arrival, memberIndex: 1 },
      { ...arrival, leafIndex: 78n },
      { ...arrival, amount: 999n },
    ]) {
      expect(
        hash.equals(await potArrivalMessageHash(portal, { nhkApp: nhk, pot, arrival: other })),
      ).toBe(false)
    }
  })

  it("derives escrow nonces per (secret, pot, member, counter)", async () => {
    const secret = Fr.random()
    const pot = await AztecAddress.random()
    const n = potEscrowNonce(secret, pot, 1, 0)
    expect(n).toMatch(/^0x[0-9a-f]{64}$/)
    expect(potEscrowNonce(secret, pot, 1, 0)).toBe(n)
    expect(potEscrowNonce(secret, pot, 1, 1)).not.toBe(n)
    expect(potEscrowNonce(secret, pot, 2, 0)).not.toBe(n)
    expect(potEscrowNonce(Fr.random(), pot, 1, 0)).not.toBe(n)
    expect(potEscrowNonce(secret, await AztecAddress.random(), 1, 0)).not.toBe(n)
    expect(() => potEscrowNonce(secret, pot, 1, -1)).toThrow()
  })

  it("keeps an outsider's deposit salt and recovery salt apart", () => {
    const secret = Fr.random()
    const nonce = new Fr(5n).toString() as Hex
    expect(potOutSalt(secret, nonce).equals(potOutRecoverySalt(secret, nonce))).toBe(false)
    expect(potOutSalt(secret, nonce).equals(potOutSalt(secret, new Fr(6n).toString() as Hex))).toBe(
      false,
    )
    expect(potOutSalt(secret, nonce).equals(potOutSalt(Fr.random(), nonce))).toBe(false)
  })

  it("splits a slot at the share cap", () => {
    expect(capSplitShares(10n)).toEqual({ paid: 10n, rest: 0n })
    expect(capSplitShares(POT_SHARE_CAP + 3n)).toEqual({ paid: POT_SHARE_CAP, rest: 3n })
  })

  it("batches arrivals four at a time and pads each call", () => {
    const arrivals = [0, 1, 2, 3, 4].map((i) => ({
      memberIndex: i % 2,
      leafIndex: BigInt(i),
      amount: 5n,
    }))
    const batches = planPotCreditBatches([...arrivals, arrivals[0]!])
    expect(batches.map((b) => b.length)).toEqual([POT_CREDIT_BATCH, 1])
    const padded = padPotCredits(batches[1]!)
    expect(padded.memberIndex).toEqual([0, 0, 0, 0])
    expect(padded.leafIndex.map((f) => f.toBigInt())).toEqual([4n, 0n, 0n, 0n])
    expect(padded.amount).toEqual([5n, 0n, 0n, 0n])
    expect(() => padPotCredits([])).toThrow()
    expect(() => padPotCredits([{ memberIndex: 0, leafIndex: 1n, amount: 0n }])).toThrow()
  })

  it("picks the smallest tip rung over the quote plus 10%", () => {
    expect(potEscrowTipRung(10n ** 17n)).toBe(5n * 10n ** 17n)
    expect(potEscrowTipRung(10n ** 18n)).toBe(2n * 10n ** 18n)
    expect(potEscrowTipRung(20n * 10n ** 18n)).toBeUndefined()
  })

  it("builds an unstake escrow's address, payload and run from oxide's helpers", () => {
    const d = destination()
    const built = potOutEscrow(d, DAI)
    expect(built.escrow.toString().toLowerCase()).toBe(
      predictSkyEscrowAddressLocally(d.factory, d.escrowArgs).toLowerCase(),
    )
    const payload = encodePlainWithdrawalPayload({
      recipient: built.escrow,
      relayerTip: d.releaseTip,
    })
    expect(built.userPayloadHash.equals(getUserPayloadHash(payload))).toBe(true)
    expect(built.run.target.toString().toLowerCase()).toBe(FACTORY)
    expect(built.run.payoutToken.equals(DAI)).toBe(true)
    expect(() => potOutEscrow(destination({ route: SkyRoute.Stake }), DAI)).toThrow(/unstakes/)
    const leg = potOutLeg(d, { l1Executor: EXECUTOR, amount: 9n, dai: DAI })
    expect(leg.userPayloadHash.equals(built.userPayloadHash)).toBe(true)
  })

  describe("payout tickets", () => {
    async function signed(over: Partial<PayoutTicket> = {}) {
      const master = Fr.random()
      const pot = await AztecAddress.random()
      const d = destination()
      const base = {
        l1Executor: EXECUTOR,
        destination: d,
        userPayloadHash: potOutEscrow(d, DAI).userPayloadHash,
        minOut: 100n,
        validUntil: 2_000_000_000n,
      }
      const signature = await signPayoutTicket({
        masterSecret: master,
        potAddress: pot,
        ...CHAIN,
        slot: 1,
        l1Executor: base.l1Executor,
        userPayloadHash: base.userPayloadHash,
        minOut: base.minOut,
        validUntil: base.validUntil,
      })
      const ticket: PayoutTicket = { ...base, signature, ...over }
      const ctx = {
        potAddress: pot,
        ...CHAIN,
        slot: 1,
        pubkey: await derivePotSigningPubkey(master),
        l1Executor: EXECUTOR,
        factory: FACTORY,
        dai: DAI,
        now: 1_900_000_000n,
      }
      return { ticket, ctx }
    }

    it("accepts the owner's ticket and round-trips its wire form", async () => {
      const { ticket, ctx } = await signed()
      expect(await payoutTicketProblem(ticket, ctx)).toBeNull()
      const back = payoutTicketFromWire(payoutTicketToWire(ticket))
      expect(await payoutTicketProblem(back, ctx)).toBeNull()
    })

    it("refuses an expired, foreign, retargeted or forged ticket", async () => {
      const { ticket, ctx } = await signed()
      expect(await payoutTicketProblem(ticket, { ...ctx, now: 2_000_000_000n })).toMatch(/expired/)
      expect(await payoutTicketProblem(ticket, { ...ctx, l1Executor: eth(1n) })).toMatch(/executor/)
      expect(
        await payoutTicketProblem(ticket, { ...ctx, factory: ("0x" + "1".repeat(40)) as Hex }),
      ).toMatch(/factory/)
      expect(await payoutTicketProblem(ticket, { ...ctx, slot: 0 })).toMatch(/signature/)
      expect(
        await payoutTicketProblem(ticket, {
          ...ctx,
          pubkey: await derivePotSigningPubkey(Fr.random()),
        }),
      ).toMatch(/signature/)
      // Another recipient under the same signed payload hash.
      const moved = {
        ...ticket,
        destination: destination({ recipientCommitment: new Fr(0x12n).toString() as Hex }),
      }
      expect(await payoutTicketProblem(moved, ctx)).toMatch(/does not match/)
      expect(await payoutTicketProblem({ ...ticket, minOut: 1n }, ctx)).toMatch(/signature/)
    })
  })
})
