/** What the wallet reads off a batch the ClaimFPC sponsors, and the gas its rail pays for. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import {
  encodeArguments,
  FunctionCall,
  FunctionSelector,
  FunctionType,
} from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { describe, expect, it } from "vitest"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcBatchTerms,
  type ClaimFpcGateWitness,
} from "../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  affordableGas,
  allowanceShortfall,
  sponsoredFeeBudget,
  sponsorEntrypoint,
} from "../../src/obsidion/sponsoredBatch.js"
import { makeTestClaimFpcConfig, openRailSpec } from "../utils/claimFpc/testClaimFpcConfig.js"

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
const USER = AztecAddress.fromNumberUnsafe(0xa11ce)
const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)

const transfer = FunctionCall.from({
  name: "transfer",
  to: AztecAddress.fromNumberUnsafe(0x70c),
  selector: FunctionSelector.fromField(new Fr(1)),
  type: FunctionType.PRIVATE,
  isStatic: false,
  hideMsgSender: false,
  args: [new Fr(7)],
})

const REGISTRATION_GATE: ClaimFpcGateWitness = {
  kind: "registration",
  nameHash: new Uint8Array(32).fill(1),
  bootstrapPubKeyX: new Uint8Array(32).fill(2),
  bootstrapPubKeyY: new Uint8Array(32).fill(3),
  keyWitness: new Uint8Array(32).fill(4),
  leafIndex: new Fr(9),
}

describe("the terms of a sponsored batch", () => {
  const opts = { fpcAddress: FPC, fpcArtifact, user: USER, innerCalls: [transfer] }

  it.each([
    ["a sponsor batch with a charge", 2, 12_345n * 10n ** 18n],
    ["a sponsor batch with none", 0, undefined],
  ])("reads the rail, the user and the charge of %s", async (_, railId, charge) => {
    const payload = await buildClaimSponsorPayload({ ...opts, railId, charge })
    const entrypoint = sponsorEntrypoint(payload)!
    expect(entrypoint.name).toBe("sponsor")
    expect(claimFpcBatchTerms(entrypoint)).toEqual({ railId, user: USER, charge: charge ?? 0n })
  })

  it.each([
    ["an ungated rail", { kind: "none" } as ClaimFpcGateWitness],
    ["a gated rail", REGISTRATION_GATE],
  ])("reads the same of a subscribe batch on %s", async (_, gate) => {
    const payload = await buildClaimSubscribePayload({ ...opts, railId: 3, charge: 77n, gate })
    const entrypoint = sponsorEntrypoint(payload)!
    expect(entrypoint.name).toBe("subscribe")
    expect(claimFpcBatchTerms(entrypoint)).toEqual({ railId: 3, user: USER, charge: 77n })
  })

  it("finds no entrypoint in a batch the FPC does not pay for", async () => {
    const { calls } = await buildClaimSponsorPayload({ ...opts, railId: 1 })
    expect(sponsorEntrypoint(new ExecutionPayload(calls, [], [], [], USER))).toBeUndefined()
    expect(sponsorEntrypoint(new ExecutionPayload([transfer], [], [], [], FPC))).toBeUndefined()
  })
})

describe("the L2 fee a rail pays for", () => {
  const outOfGas = new Error("Out of gas")

  /** A batch that charges 30 on a rail with an allowance of 100, for a user with `left` of it. */
  const batchOn = async (kind: "sponsor" | "subscribe", maxL2Fee: bigint, left = 0n) => {
    const { config } = await makeTestClaimFpcConfig([openRailSpec({ allowance: 100n, maxL2Fee })])
    const store = fpcArtifact.functions.find(({ name }) => name === "store_config")!
    const reads: Record<string, Fr[]> = {
      get_config: encodeArguments(store, [config]),
      get_allowance: [new Fr(left)],
    }
    const wallet = {
      executeUtility: async ({ name }: FunctionCall) => ({
        result: reads[name],
        offchainEffects: [],
        anchorBlockTimestamp: 0n,
      }),
    } as unknown as Wallet
    const opts = { fpcAddress: FPC, fpcArtifact, user: USER, innerCalls: [transfer] }
    const batch = { ...opts, railId: 0, charge: 30n }
    const payload =
      kind === "sponsor"
        ? await buildClaimSponsorPayload(batch)
        : await buildClaimSubscribePayload({ ...batch, gate: { kind: "none" } })
    return { wallet, entrypoint: sponsorEntrypoint(payload)! }
  }

  it.each([
    ["the whole allowance less the charge", "subscribe", 100n, undefined, 70n],
    ["what is left of the allowance less the charge", "sponsor", 100n, 50n, 20n],
    ["the rail's fee cap when that is less", "subscribe", 40n, undefined, 40n],
    ["the rail's fee cap when that is less", "sponsor", 15n, 50n, 15n],
    ["nothing when the charge takes all", "sponsor", 100n, 30n, 0n],
  ] as const)("is %s, on a %s", async (_, kind, maxL2Fee, left, budget) => {
    const { wallet, entrypoint } = await batchOn(kind, maxL2Fee, left)
    expect(await sponsoredFeeBudget(wallet, entrypoint)).toBe(budget)
  })

  it.each([
    ["the fee cap", "subscribe", 40n, undefined, "feesTooHigh", /^L2 fee above the cap/],
    [
      "the whole allowance",
      "subscribe",
      100n,
      undefined,
      "feesTooHigh",
      /^cost above the allowance/,
    ],
    [
      "what is left of the allowance",
      "sponsor",
      100n,
      50n,
      "allowanceExhausted",
      /^allowance exhausted/,
    ],
  ] as const)(
    "words a batch that needs more gas than %s pays for as the contract does",
    async (_, kind, maxL2Fee, left, refusal, words) => {
      const { wallet, entrypoint } = await batchOn(kind, maxL2Fee, left)
      const error = await allowanceShortfall(wallet, entrypoint, outOfGas)
      expect(error.refusal).toBe(`sponsorship.${refusal}`)
      expect(error.message).toMatch(words)
      expect(error.cause).toBe(outOfGas)
    },
  )
})

describe("affordableGas", () => {
  const TX_LIMITS = new Gas(1_000_000, 6_000_000)
  const FEES = new GasFees(2n, 5n)
  /** A whole tx at `FEES`: 1e6 x 2 + 6e6 x 5. */
  const WHOLE = 32_000_000n
  const cost = (gas: Gas) =>
    BigInt(gas.daGas) * FEES.feePerDaGas + BigInt(gas.l2Gas) * FEES.feePerL2Gas

  it.each([WHOLE, WHOLE + 1n, WHOLE * 1_000n])(
    "declares the node's tx limits when a budget of %d pays for a whole tx",
    (budget) => {
      expect(affordableGas(budget, FEES, TX_LIMITS)).toEqual(TX_LIMITS)
    },
  )

  it("declares the same share of both dimensions when the budget pays for less", () => {
    expect(affordableGas(WHOLE / 4n, FEES, TX_LIMITS)).toEqual(new Gas(250_000, 1_500_000))
  })

  it.each([WHOLE - 1n, WHOLE / 3n, 12_345n, 1n, 0n])(
    "never declares gas that costs more than a budget of %d",
    (budget) => {
      const gas = affordableGas(budget, FEES, TX_LIMITS)
      expect(cost(gas)).toBeLessThanOrEqual(budget)
      // And wastes less than one unit of each dimension.
      expect(budget - cost(gas)).toBeLessThan(FEES.feePerDaGas + FEES.feePerL2Gas + 1n)
    },
  )
})
