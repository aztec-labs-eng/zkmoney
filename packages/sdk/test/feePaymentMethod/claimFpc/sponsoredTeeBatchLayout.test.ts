/**
 * The sponsored TEE batch as the FPC payload builder receives it: its call layout, [account auth?, ...ops,
 * ...teeUnsignedInteractions, ...release requests, publish_da], its five-call budget, and the charge it declares for
 * the calls into the FPC. Only the simulation shape is built here; the finalized shape goes through the same assembler.
 * The last suite builds the real payload: which batches may carry intents without a signature.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"

import {
  buildClaimFpcPolicy,
  buildClaimSponsorPayload,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { byAnyEntry } from "../../../src/feePaymentMethod/claimFpc/policyEntries.js"
import { buildIntentCapsule } from "../../../src/feePaymentMethod/claimFpc/sponsoredCall.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import {
  buildWithdrawalRelease,
  type ReleasedWithdrawal,
} from "../../../src/services/withdrawal/withdrawalRelease.js"
import {
  FPC,
  LEDGER,
  deployment,
  quote,
  sponsor,
  wallet,
} from "../../services/withdrawal/releaseFixtures.js"

const interaction = (name: string) => ({ request: async () => ({ calls: [{ name }] }) } as never)

const addr = (n: number) => AztecAddress.fromNumberUnsafe(n)
const EXECUTOR = EthAddress.fromNumber(0xe0)
const ACCOUNT_CALL = { call: { name: "authorize_intents" }, classWitness: { leaf: 0 } }

const burn: WithdrawOperation = {
  kind: "withdraw",
  from: addr(2),
  executor: EXECUTOR,
  userPayload: Buffer.from("ab".repeat(180), "hex"),
  amount: 1_000n,
  proverTip: 0n,
}

/** `burn` as the planner hands it to a batch: with the request of its release. */
function released(gasLimit = 300_000n): ReleasedWithdrawal {
  const release = buildWithdrawalRelease(wallet, sponsor, deployment, burn, quote, { gasLimit })
  return { ...burn, buildFinalizationRequestCall: release.call, release }
}

interface Assembled {
  innerCalls: { name: string; to?: AztecAddress }[]
  classWitnesses: unknown[]
  charge: bigint
}

/** Builds the batch of `over` and returns what it hands the FPC payload builder. */
async function assemble(over: Record<string, unknown> = {}): Promise<Assembled> {
  const seen: Assembled[] = []
  const payload = { calls: [] } as unknown as ExecutionPayload
  const record = async (opts: Assembled) => {
    seen.push(opts)
    return payload
  }
  await buildSponsoredTeeOperation(
    { wallet, node: {} } as never,
    {
      fpcAddress: FPC,
      fpcArtifact: sponsor.fpcArtifact,
      railId: sponsor.railId,
      policy: sponsor.policy,
      user: addr(2),
      tokenContract: { address: addr(3) },
      signer: {},
      operations: [released()],
      buildOperationCall: () => interaction("withdraw"),
      operationClassWitnesses: [undefined],
      accountCall: ACCOUNT_CALL,
      withdrawalExecutor: EXECUTOR,
      ...over,
    } as never,
    { buildClaimSponsorPayload: record, buildClaimSubscribePayload: record } as never,
  )
  return seen[0]!
}

describe("buildSponsoredTeeOperation batch layout", () => {
  it("puts the riders and then the release request after the ops", async () => {
    const { innerCalls, classWitnesses } = await assemble({
      teeUnsignedInteractions: [interaction("relay_64_fields")],
    })

    // The simulation shape: `publish_da` joins when the batch is finalized.
    expect(innerCalls.map((call) => call.name)).toEqual([
      "authorize_intents",
      "withdraw",
      "relay_64_fields",
      expect.stringMatching(/^relay_\d+_fields$/),
    ])
    // The release request is the FPC's own call, which the policy matches without a class witness.
    expect(innerCalls[3]!.to).toEqual(FPC)
    expect(classWitnesses).toEqual([{ leaf: 0 }, undefined, undefined, undefined])
  })

  it("counts the riders and the release request against the five calls the FPC dispatches", async () => {
    // The account call, the burn, a rider, the release request and `publish_da` fill the batch.
    await expect(assemble({ teeUnsignedInteractions: [interaction("a")] })).resolves.toBeDefined()
    await expect(
      assemble({ teeUnsignedInteractions: [interaction("a"), interaction("b")] }),
    ).rejects.toThrow(/6 calls.*at most 5/)
  })
})

describe("buildSponsoredTeeOperation charge", () => {
  it("declares the release's max cost", async () => {
    const withdrawal = released()
    const { charge } = await assemble({ operations: [withdrawal] })
    expect(charge).toBe(withdrawal.release.charge)
    expect(charge).toBeGreaterThan(0n)
  })

  it("adds the release's max cost to what the riders cost", async () => {
    const withdrawal = released()
    const { charge } = await assemble({
      operations: [withdrawal],
      teeUnsignedInteractions: [interaction("gift_voucher")],
      charge: 7n,
    })
    expect(charge).toBe(withdrawal.release.charge + 7n)
  })

  it("declares the releases of the withdrawals an outer call nests", async () => {
    const withdrawal = released()
    const outerCall = {
      kind: "outerCall",
      interaction: interaction("claim_to_l1"),
      withdrawals: [withdrawal],
    }
    const { innerCalls, charge } = await assemble({ operations: [outerCall] })
    expect(charge).toBe(withdrawal.release.charge)
    expect(innerCalls.map((call) => call.name)).toEqual([
      "authorize_intents",
      "withdraw",
      expect.stringMatching(/^relay_\d+_fields$/),
    ])
  })

  it("declares what its riders cost when it burns nothing", async () => {
    const transfer = { kind: "transfer", from: addr(2), to: addr(4), amount: 1n }
    const { charge } = await assemble({
      operations: [transfer],
      withdrawalExecutor: undefined,
      charge: 7n,
    })
    expect(charge).toBe(7n)
  })
})

describe("buildSponsoredTeeOperation withdrawals", () => {
  it.each([
    ["no executor", undefined],
    ["another executor", EthAddress.fromNumber(0xe1)],
  ])("refuses a withdrawal when the batch names %s", async (_, withdrawalExecutor) => {
    await expect(assemble({ withdrawalExecutor })).rejects.toThrow(/its batch does not name/)
  })

  it("refuses a withdrawal that requests no release", async () => {
    await expect(assemble({ operations: [burn] })).rejects.toThrow(/must request its release/)
  })

  it("refuses a withdrawal whose request has no charge to declare", async () => {
    const unpriced = { ...burn, buildFinalizationRequestCall: released().release.call }
    await expect(assemble({ operations: [unpriced] })).rejects.toMatchObject({
      code: "invariant",
    })
  })

  it("checks the withdrawals an outer call nests", async () => {
    const outerCall = {
      kind: "outerCall",
      interaction: interaction("claim_to_l1"),
      withdrawals: [released()],
    }
    await expect(
      assemble({ operations: [outerCall], withdrawalExecutor: undefined }),
    ).rejects.toThrow(/its batch does not name/)
  })
})

describe("sponsored payload intents", () => {
  const callTo = (to: AztecAddress) =>
    FunctionCall.from({
      name: "call",
      to,
      selector: FunctionSelector.fromField(new Fr(1)),
      type: FunctionType.PRIVATE,
      isStatic: false,
      hideMsgSender: false,
      args: [],
    })
  const intentHashes = [new Fr(7), new Fr(8)]
  const opts = async (
    innerCalls: FunctionCall[],
    over: { intentsAccount?: AztecAddress } = {},
  ) => ({
    fpcAddress: addr(1),
    fpcArtifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
    railId: 0,
    policy: await buildClaimFpcPolicy([byAnyEntry()], LEDGER),
    user: addr(2),
    innerCalls,
    intentHashes,
    ...over,
  })

  it("carries intents an earlier batch authorized without calling the account", async () => {
    const payload = await buildClaimSponsorPayload(await opts([callTo(addr(3))]))
    expect(payload.capsules).toEqual([buildIntentCapsule(addr(2), intentHashes)])
    expect(payload.authWitnesses).toEqual([])
  })

  it.each<[string, { intentsAccount?: AztecAddress }]>([
    ["the user", {}],
    ["the intents account", { intentsAccount: addr(4) }],
  ])("refuses a batch that calls %s without the signature", async (_, over) => {
    const account = over.intentsAccount ?? addr(2)
    await expect(
      buildClaimSponsorPayload(await opts([callTo(account), callTo(addr(3))], over)),
    ).rejects.toThrow("intentHashes provided without the combined auth witness")
  })
})
