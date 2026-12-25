/**
 * A burn as a wallet sends it, with no chain, prover or enclave behind it: Oxide's own finalizer runs
 * over what the fakes below answer.
 */
import { TxSimulationResultWithAppOffset } from "@aztec-labs/aztec.js/wallet"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Gas } from "@aztec-labs/stdlib/gas"
import { BlockHeader, ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import { computeWithdrawMessageHash } from "@oxide/oxide-lib/hash.js"
import {
  ACCOUNTING_EFFECT_IDENTIFIER,
  WITHDRAWAL_EFFECT_TYPE,
} from "@oxide/oxide-lib/oxide_constants.gen.js"
import { ZERO_K1_NOTE_SIGNATURE, type TokenOperation } from "@oxide/oxide-lib/types.js"
import {
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { vi } from "vitest"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { PORTAL, TX } from "./burnEvents.js"

/** A contract call that a payload names and nothing runs. */
export const callOf = (name: string) => {
  const made = { request: async () => new ExecutionPayload([{ name } as never], [], [], []) }
  return { ...made, with: () => made }
}

/** An enclave that attests whatever it is given. */
export const attestingSigner = {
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
}

/** What `BaseWallet` keeps protected of a send: its simulation and its request. */
type SendSteps = {
  simulateViaEntrypoint: BaseWallet["simulateViaEntrypoint"]
  createTxExecutionRequestFromPayloadAndFee: BaseWallet["createTxExecutionRequestFromPayloadAndFee"]
}

/**
 * A wallet whose simulation emits the effects of `withdrawals`, and whose proven tx is `TX`. Restore
 * its spies after the test.
 */
export function burningWallet(withdrawals: WithdrawalFinalizationData[]) {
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
