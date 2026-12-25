// What the sdk says of a burn at send: each withdrawal by name.
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { TxSimulationResultWithAppOffset } from "@aztec-labs/aztec.js/wallet"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import { BlockHeader, ExecutionPayload, TxHash } from "@aztec-labs/stdlib/tx"
import { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { computeWithdrawMessageHash, computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import {
  ACCOUNTING_EFFECT_IDENTIFIER,
  WITHDRAWAL_EFFECT_TYPE,
} from "@oxide/oxide-lib/oxide_constants.gen.js"
import { ZERO_K1_NOTE_SIGNATURE, type TokenOperation } from "@oxide/oxide-lib/types.js"
import {
  decodeFinalizationData,
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import type { Hex } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ObsidionWallet, type TxHashCallback } from "../../../src/obsidion/ObsidionWallet.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import { buildTeeOperation } from "../../../src/services/tee/teeOperation.js"

const TX = TxHash.fromField(new Fr(7n))
const PORTAL = {
  l1Portal: EthAddress.fromNumber(0xb0),
  l1ChainId: 31337n,
  l2Token: AztecAddress.fromNumberUnsafe(3),
  teeRegistry: EthAddress.fromNumber(0xb1),
  rollupVersion: 7n,
}

/** Withdrawals of `amounts`, each with the randomness that sets it apart from an equal one. */
const withdrawalsOf = (amounts: bigint[]): WithdrawalFinalizationData[] =>
  amounts.map((amount, i) => ({
    executor: EthAddress.fromNumber(0xe0),
    amount,
    proverTip: 0n,
    randomness: new Fr(i + 1),
    withdrawalSignature: ZERO_K1_NOTE_SIGNATURE,
    userPayload: encodePlainWithdrawalPayload({
      recipient: EthAddress.fromNumber(0xa1),
      relayerTip: 2n,
    }),
  }))

const messageHashOf = (withdrawal: WithdrawalFinalizationData) =>
  computeWithdrawMessageHash(PORTAL, toOutboxWithdrawal(withdrawal))
const requestOf = (request: Hex) => decodeFinalizationData(Buffer.from(request.slice(2), "hex"))

const call = (name: string) => {
  const made = { request: async () => new ExecutionPayload([{ name } as never], [], [], []) }
  return { ...made, with: () => made }
}

/** A batch that makes `withdrawals`, signed by an enclave that attests whatever it is given. */
const batchOf = (withdrawals: WithdrawalFinalizationData[]) => ({
  tokenContract: { address: PORTAL.l2Token, methods: { publish_da: () => call("publish_da") } },
  signer: {
    teeRegistry: PORTAL.teeRegistry,
    signTokenOperation: async (operation: TokenOperation) => ({
      signatures: [],
      withdrawalSignatures: operation.withdrawals.map(() => ZERO_K1_NOTE_SIGNATURE),
      requiredNullifiers: [],
      teeNotes: [],
      withdrawalMessageHashes: operation.withdrawals.map((w) =>
        computeWithdrawMessageHash(PORTAL, w),
      ),
      publicKey: { x: Buffer32.random(), y: Buffer32.random() },
      registrationLeafIndex: 0n,
    }),
  },
  operations: withdrawals.map((w) => ({
    ...w,
    kind: "withdraw",
    buildFinalizationRequestCall: () => call("request"),
  })),
  operationClassWitnesses: [],
  buildOperationCall: () => call("withdraw"),
  plainWithdrawal: { executor: withdrawals[0]!.executor, fee: 0n },
})

const paths = {
  "sponsored": (wallet: ObsidionWallet, batch: ReturnType<typeof batchOf>) =>
    buildSponsoredTeeOperation(
      { wallet, node: wallet.node },
      batch as never,
      {
        buildClaimSponsorPayload: async () => new ExecutionPayload([], [], [], []),
        claimFpcSponsoredFee: () => ({}),
      } as never,
    ),
  "account's own": (wallet: ObsidionWallet, batch: ReturnType<typeof batchOf>) =>
    buildTeeOperation({ wallet, node: wallet.node } as never, {} as never, batch as never),
}

/** What `BaseWallet` keeps protected of a send: its simulation and its request. */
type SendSteps = {
  simulateViaEntrypoint: BaseWallet["simulateViaEntrypoint"]
  createTxExecutionRequestFromPayloadAndFee: BaseWallet["createTxExecutionRequestFromPayloadAndFee"]
}

/** A wallet whose simulation emits the effects of `withdrawals`, and whose proven tx is `TX`. */
function burningWallet(withdrawals: WithdrawalFinalizationData[]) {
  const publicInputs = {
    gasUsed: Gas.empty(),
    constants: { anchorBlockHeader: BlockHeader.empty() },
    getNonEmptyNullifiers: () => [],
    getNonEmptyNoteHashes: () => [],
  }
  const entrypoint = {
    publicInputs: { callContext: { contractAddress: PORTAL.l2Token } },
    offchainEffects: withdrawals.map(toOutboxWithdrawal).map((w) => ({
      data: [
        new Fr(ACCOUNTING_EFFECT_IDENTIFIER),
        new Fr(WITHDRAWAL_EFFECT_TYPE),
        w.executor.toField(),
        w.userPayloadHash,
        new Fr(w.amount),
        new Fr(w.proverTip),
        w.randomness,
      ],
    })),
    nestedExecutionResults: [],
  }
  const simulated = { privateExecutionResult: { entrypoint }, publicInputs } as never
  const steps = BaseWallet.prototype as unknown as SendSteps
  vi.spyOn(steps, "simulateViaEntrypoint").mockResolvedValue(
    TxSimulationResultWithAppOffset.fromResultAndOffset(simulated, 0),
  )
  vi.spyOn(steps, "createTxExecutionRequestFromPayloadAndFee").mockResolvedValue({} as never)
  const pxe = {
    sync: async () => {},
    getSyncedBlockHeader: async () => BlockHeader.empty(),
    proveTx: async () => ({
      publicInputs,
      getOffchainEffects: () => [],
      toTx: async () => ({ getTxHash: () => TX }),
    }),
  }
  const txsLimits = { gas: { daGas: 1e9, l2Gas: 1e9 } }
  const node = {
    getNodeInfo: async () => ({ l1ChainId: 1, rollupVersion: 1, txsLimits }),
    getTxEffect: async () => undefined,
    sendTx: async () => {},
  }
  return new ObsidionWallet(pxe as never, node as never, "0xrollup")
}

describe("a sent burn", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    { path: "sponsored" as const, holds: "one withdrawal", amounts: [5n] },
    { path: "sponsored" as const, holds: "two of one amount", amounts: [5n, 5n] },
    { path: "account's own" as const, holds: "one withdrawal", amounts: [5n] },
  ])("on the $path path that holds $holds names each as the portal knows it", async (c) => {
    const withdrawals = withdrawalsOf(c.amounts)
    const wallet = burningWallet(withdrawals)
    let sent: Parameters<TxHashCallback>[1] | undefined
    await wallet.sendTx(new ExecutionPayload([{} as never], [], [], []), {
      from: NO_FROM,
      wait: NO_WAIT,
      fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
      finalize: (await paths[c.path](wallet, batchOf(withdrawals))).sendOpts.finalize,
      onTxHash: async (_hash, tx) => void (sent = tx),
    })

    const reported = sent!.withdrawals!
    expect(sent!.finalizationRequests).toEqual(reported.map((w) => w.finalizationRequest))
    expect(reported).toHaveLength(withdrawals.length)
    for (const withdrawal of withdrawals) {
      const messageHash = messageHashOf(withdrawal)
      const id = computeWithdrawalId(TX, messageHash).toString()
      const named = reported.filter((w) => w.withdrawalId === id)
      const { amount } = withdrawal
      expect(named).toMatchObject([{ amount, messageHash: messageHash.toString() }])
      expect(requestOf(named[0]!.finalizationRequest)).toEqual(withdrawal)
    }
  })
})
