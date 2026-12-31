/**
 * A batch the ClaimFPC refuses comes back from the wallet as the refusal's code, whichever rail it
 * went out on: the wallet reads the rail off the batch's `sponsor` or `subscribe` call. A flow
 * waits for the registered and the migration rail to refill, so an allowance refusal on the voucher
 * or registration rail stays the flow's own failure.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { GasFees } from "@aztec-labs/stdlib/gas"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS, getHardcodedArtifact, type ContractService } from "@obsidion/contracts"
import type { ErrorCode } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  RAIL_MIGRATION,
  RAIL_REGISTERED,
  RAIL_REGISTRATION,
  RAIL_VOUCHER,
} from "../../src/feePaymentMethod/claimFpc/rails.js"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { SponsorShortfallError } from "../../src/obsidion/sponsoredBatch.js"
import { TEST_RAIL_TERMS, testClaimFpcConfigJson } from "../utils/claimFpc/testClaimFpcConfig.js"

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
const USER = AztecAddress.fromNumberUnsafe(0xa11ce)

/** The deployment's rails, in `rail_id` order. */
const RAILS = [
  { name: RAIL_REGISTRATION, gate: "nameClaim" },
  { name: RAIL_REGISTERED, gate: "registration" },
  { name: RAIL_VOUCHER, gate: "none" },
  { name: RAIL_MIGRATION, gate: "migration" },
] as const
/** The rails whose spent allowance has a code. */
const WAITED: readonly string[] = [RAIL_REGISTERED, RAIL_MIGRATION]
const config = await testClaimFpcConfigJson([...RAILS])
const contracts = {
  getContractRecord: async () => ({ address: FPC, meta: { config } }),
} as unknown as ContractService

const REFUSALS = {
  "sponsorship.paused": new Error(
    "Invalid tx: Insufficient fee payer balance (required=7484993534692000000, available=7303099756045634134)",
  ),
  "sponsorship.feesTooHigh": new Error(
    "Assertion failed: cost above the allowance 'assert(cost <= allowance, " +
      '"cost above the allowance")\'',
  ),
  "sponsorship.allowanceExhausted": new Error("Simulation failed", {
    cause: new Error("Assertion failed: allowance exhausted"),
  }),
} satisfies Partial<Record<ErrorCode, Error>>

const FEES = new GasFees(1n, 1n)
/** Less than a tx at the node's limits costs at `FEES`. */
const SHORT_BUDGET = 1_000_000n

/**
 * A wallet whose PXE fails every batch it runs with `failure`, as the ClaimFPC's assertions do.
 * Its batches have `budget` to pay their fee with, by default more than a whole tx costs.
 */
class FailingWallet extends ObsidionWallet {
  constructor(
    private readonly failure: Error,
    private readonly budget = TEST_RAIL_TERMS.allowance,
  ) {
    const info = { l1ChainId: 1, rollupVersion: 1, txsLimits: { gas: { daGas: 1e6, l2Gas: 1e7 } } }
    const node = {
      getPredictedMinFees: async () => [FEES],
      getNodeInfo: async () => info,
    }
    const pxe = { sync: async () => {}, getSyncedBlockHeader: async () => ({}) }
    super(pxe as never, node as never, "0xrollup", { contractService: () => contracts })
  }

  protected override sponsoredFeeBudget(): Promise<bigint> {
    return Promise.resolve(this.budget)
  }

  protected override allowanceShortfall(_: FunctionCall, cause: unknown) {
    return Promise.resolve(
      new SponsorShortfallError("sponsorship.allowanceExhausted", "stubbed", cause),
    )
  }

  protected override simulateViaEntrypoint(): Promise<never> {
    return Promise.reject(this.failure)
  }
}

const batch = async (railId: number, entrypoint: "sponsor" | "subscribe") => {
  const opts = {
    fpcAddress: FPC,
    fpcArtifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
    railId,
    user: USER,
    innerCalls: [
      FunctionCall.from({
        name: "transfer",
        to: AztecAddress.fromNumberUnsafe(0x70c),
        selector: FunctionSelector.fromField(new Fr(1)),
        type: FunctionType.PRIVATE,
        isStatic: false,
        hideMsgSender: false,
        args: [],
      }),
    ],
  }
  return entrypoint === "sponsor"
    ? buildClaimSponsorPayload(opts)
    : buildClaimSubscribePayload({ ...opts, gate: { kind: "none" } })
}

const tries = {
  simulate: (wallet: ObsidionWallet, payload: ExecutionPayload) =>
    wallet.simulateTx(payload, { from: NO_FROM, additionalScopes: [USER] }),
  send: (wallet: ObsidionWallet, payload: ExecutionPayload) =>
    wallet.sendTx(payload, { from: NO_FROM, additionalScopes: [USER] }),
}

const cases = RAILS.flatMap(({ name }, railId) =>
  (Object.keys(REFUSALS) as (keyof typeof REFUSALS)[]).map((refusal) => {
    const coded = refusal !== "sponsorship.allowanceExhausted" || WAITED.includes(name)
    return {
      name,
      railId,
      refusal,
      code: coded ? refusal : undefined,
      outcome: coded ? refusal : "itself",
    }
  }),
)

describe.each(Object.entries(tries))("a refused batch the wallet was asked to %s", (_, run) => {
  it.each(cases)(
    "$refusal on the $name rail comes back as $outcome",
    async ({ railId, refusal, code }) => {
      const failure = REFUSALS[refusal]
      for (const entrypoint of ["sponsor", "subscribe"] as const) {
        const refused = run(new FailingWallet(failure), await batch(railId, entrypoint))
        if (code) await expect(refused).rejects.toMatchObject({ code, cause: failure })
        else await expect(refused).rejects.toBe(failure)
      }
    },
  )

  it.each([
    [
      "the node's refusal of max fees under the block's",
      "sponsorship.feesTooHigh",
      "Invalid tx: Insufficient fee per gas (maxFee=da:10000000000000,l2:10000000000000 required=da:0,l2:11184955600000)",
    ],
    [
      "an L2 fee above the rail's cap",
      "sponsorship.feesTooHigh",
      "Assertion failed: L2 fee above the cap 'fee <= rail.max_l2_fee'",
    ],
    [
      "a relay the FPC's relay balance cannot cover",
      "sponsorship.paused",
      "Assertion failed: attempt to subtract with overflow 'balance.read() - max_cost'",
    ],
    [
      "a relay that leaves the other rails too little of the relay balance",
      "sponsorship.paused",
      "Assertion failed: relay balance reserved for other rails 'balance >= needed'",
    ],
  ])("reads %s as %s", async (_, code, message) => {
    const failure = new Error(message)
    const refused = run(new FailingWallet(failure), await batch(1, "sponsor"))
    await expect(refused).rejects.toMatchObject({ code, cause: failure })
  })

  describe("a simulation that ran out of gas", () => {
    const outOfGas = new Error(
      "Out of gas: total L2 used 643402 of 215037, total DA used 736 of 1835",
    )

    it("is the allowance's refusal when the allowance pays for less than a whole tx", async () => {
      const refused = run(new FailingWallet(outOfGas, SHORT_BUDGET), await batch(1, "sponsor"))
      await expect(refused).rejects.toMatchObject({
        code: "sponsorship.allowanceExhausted",
        cause: { cause: outOfGas },
      })
    })

    it("stays the flow's own failure on a rail no flow waits for", async () => {
      const voucher = await batch(2, "sponsor")
      const refused = run(new FailingWallet(outOfGas, SHORT_BUDGET), voucher)
      await expect(refused).rejects.toBeInstanceOf(SponsorShortfallError)
    })

    it("stays itself when the allowance pays for a whole tx", async () => {
      const refused = run(new FailingWallet(outOfGas), await batch(1, "sponsor"))
      await expect(refused).rejects.toBe(outOfGas)
    })

    it("stays any other failure under a short allowance", async () => {
      const down = new Error("node unreachable")
      const refused = run(new FailingWallet(down, SHORT_BUDGET), await batch(1, "sponsor"))
      await expect(refused).rejects.toBe(down)
    })
  })

  it("keeps any other failure, and a refusal of a batch the ClaimFPC does not pay for", async () => {
    const down = new Error("node unreachable")
    await expect(run(new FailingWallet(down), await batch(1, "sponsor"))).rejects.toBe(down)
    const selfPaid = new ExecutionPayload((await batch(1, "sponsor")).calls, [], [], [], USER)
    const refusal = REFUSALS["sponsorship.paused"]
    await expect(run(new FailingWallet(refusal), selfPaid)).rejects.toBe(refusal)
  })
})
