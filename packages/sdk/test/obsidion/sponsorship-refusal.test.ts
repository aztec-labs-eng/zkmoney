/**
 * A batch the ClaimFPC refuses comes back from the wallet as the refusal's code, whichever rail it
 * went out on: the wallet reads the rail off the batch's `sponsor` or `subscribe` call. Only the
 * account's registered rail spends an allowance it renews, so an allowance refusal on the voucher or
 * registration-broadcast rail stays the flow's own failure.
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
  KIND_BY_ANY,
  buildClaimFpcPolicy,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  serializeClaimFpcPolicyManifest,
} from "../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  RAIL_REGISTERED,
  RAIL_REGISTRATION_BROADCAST,
  RAIL_VOUCHER,
} from "../../src/feePaymentMethod/claimFpc/rails.js"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
const USER = AztecAddress.fromNumberUnsafe(0xa11ce)
const policy = await buildClaimFpcPolicy([
  { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n },
])

/** The deployment's rails in `rail_id` order, as its manifest publishes them. */
const RAILS = [
  { name: RAIL_REGISTRATION_BROADCAST, gate: "nameClaim" },
  { name: RAIL_REGISTERED, gate: "registration" },
  { name: RAIL_VOUCHER, gate: "none" },
] as const
const manifest = serializeClaimFpcPolicyManifest(
  RAILS.map((rail) => ({ ...rail, policy })),
  policy.maxFeePerGas,
)
const contracts = {
  getContractRecord: async () => ({ address: FPC, meta: { policyManifest: manifest } }),
} as unknown as ContractService

const REFUSALS = {
  "sponsorship.paused": new Error(
    "Invalid tx: Insufficient fee payer balance (required=7484993534692000000, available=7303099756045634134)",
  ),
  "sponsorship.feesTooHigh": new Error(
    "Assertion failed: Gas settings exceed whitelist max_fee 'assert(max_possible_fee <= max_fee, " +
      '"Gas settings exceed whitelist max_fee")\'',
  ),
  "sponsorship.allowanceExhausted": new Error("Simulation failed", {
    cause: new Error("Assertion failed: allowance exhausted"),
  }),
} satisfies Partial<Record<ErrorCode, Error>>

/** A wallet whose PXE fails every batch it runs with `failure`, as the ClaimFPC's assertions do. */
class FailingWallet extends ObsidionWallet {
  constructor(private readonly failure: Error) {
    const info = { l1ChainId: 1, rollupVersion: 1, txsLimits: { gas: { daGas: 1e6, l2Gas: 1e7 } } }
    const node = {
      getPredictedMinFees: async () => [GasFees.empty()],
      getNodeInfo: async () => info,
    }
    const pxe = { sync: async () => {}, getSyncedBlockHeader: async () => ({}) }
    super(pxe as never, node as never, "0xrollup", { contractService: () => contracts })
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
    policy,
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
    const coded = refusal !== "sponsorship.allowanceExhausted" || name === RAIL_REGISTERED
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

  it("reads the node's refusal of max fees under the block's as sponsorship.feesTooHigh", async () => {
    const failure = new Error(
      "Invalid tx: Insufficient fee per gas (maxFee=da:10000000000000,l2:10000000000000 required=da:0,l2:11184955600000)",
    )
    const refused = run(new FailingWallet(failure), await batch(1, "sponsor"))
    await expect(refused).rejects.toMatchObject({ code: "sponsorship.feesTooHigh", cause: failure })
  })

  it("keeps any other failure, and a refusal of a batch the ClaimFPC does not pay for", async () => {
    const down = new Error("node unreachable")
    await expect(run(new FailingWallet(down), await batch(1, "sponsor"))).rejects.toBe(down)
    const selfPaid = new ExecutionPayload((await batch(1, "sponsor")).calls, [], [], [], USER)
    const refusal = REFUSALS["sponsorship.paused"]
    await expect(run(new FailingWallet(refusal), selfPaid)).rejects.toBe(refusal)
  })
})
