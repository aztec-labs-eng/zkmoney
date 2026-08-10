/**
 * Side-effect gas model for the ClaimFPC whitelist: prices each sponsorable flavor from the
 * kernel's metering constants and the contracts' actual side effects, so whitelist ceilings are
 * WORST-CASE TX SHAPES, not measured samples times a fudge factor.
 *
 * One model serves both sides of the whitelist: the deploy prices these shapes into the entries'
 * `max_fee` (packages/backend/src/claimFpcConfig.ts), and the wallet declares the same shapes as a
 * sponsored tx's gas limits (`claimFpcBatchGas`) — the FPC's fee assert bounds DECLARED limits, so
 * a client that lets them default to the network's per-tx maximum can never fit inside a ceiling
 * derived from real gas.
 *
 * A private tx is metered purely on countable side effects (nullifiers, note hashes, private-log
 * fields, L2->L1 messages), so a flavor's budget is derivable once its shape is known:
 *
 *   - authorize_intents / entrypoint_setup_intents_only / broadcast_sipa_with_proof emit a FIXED
 *     set of side effects. Their models must match the measured table to the gas (asserted in
 *     claimFpcConfig.ts) and their budgets carry zero headroom.
 *   - transfer / withdraw / paylink deposit spend notes through the token's recursion ladder
 *     (INITIAL_TRANSFER_CALL_MAX_* then RECURSIVE_TRANSFER_CALL_MAX_* per recursion, main.nr of
 *     the vendored oxide token). Their budgets price the ladder at SPONSORED_SPEND_RECURSIONS
 *     maxed-out recursive calls, with publish_da at its capsule-schema ceiling.
 *   - paylink claim enqueues two public static `check_timestamp` calls, so its whole tx meters in
 *     the PUBLIC regime (PUBLIC_TX_L2_GAS_OVERHEAD, AVM per-side-effect rates, AVM startup +
 *     opcode gas). Everything countable is modeled at AVM rates; the AVM opcode gas — the one
 *     term not derivable from side-effect counts — is solved as the residual of the measured
 *     claim tx and carried into the budget as a measured constant.
 */
import {
  AVM_EMITNOTEHASH_BASE_L2_GAS,
  AVM_EMITNULLIFIER_BASE_L2_GAS,
  AVM_SENDL2TOL1MSG_BASE_L2_GAS,
  DA_GAS_PER_FIELD,
  FIXED_AVM_STARTUP_L2_GAS,
  L2_GAS_PER_L2_TO_L1_MSG,
  L2_GAS_PER_NOTE_HASH,
  L2_GAS_PER_NULLIFIER,
  L2_GAS_PER_PRIVATE_LOG,
  MAX_L2_TO_L1_MSGS_PER_TX,
  MAX_NOTE_HASHES_PER_TX,
  MAX_NULLIFIERS_PER_TX,
  PUBLIC_TX_L2_GAS_OVERHEAD,
} from "@aztec/constants"
import { computePublishDaLogEmittedLengths } from "../oxide/publishDaLogs.js"
import { SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH } from "./claimFpcOverhead.js"
import type { ClaimFpcMeasuredTx } from "./claimFpcGasTable.js"

/** Countable side effects of one call (or one whole tx). Log entries are emittedLength values. */
export interface SideEffects {
  nullifiers: number
  noteHashes: number
  privateLogEmittedLengths: number[]
  l2ToL1Msgs: number
}

/** MessageDelivery.onchain_* note-delivery and event logs are all 16 fields. */
const DELIVERY_LOG_LENGTH = SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH
/** SIPA_BROADCAST_TAG log: tag + 5 fixed fields (sipa_broadcaster main.nr). */
const SIPA_BROADCAST_LOG_LENGTH = 6
/** WITHDRAWAL_PUBLISHING_TAG log: tag + 5 scalars + 4-field Signature (withdrawal.nr). */
const WITHDRAWAL_PUBLISHING_LOG_LENGTH = 10
/** TEEMetadata: 4 pubkey limbs + anchor block hash. */
const TEE_METADATA_FIELDS = 5

/**
 * The oxide token's note/deposit spend ladder, mirrored from the vendored token contract
 * (vendor/oxide/noir-projects/oxide_token_contract/src/main.nr:67-70). The canary test greps the
 * vendored source so a bumped pin that moves these fails loudly.
 */
export const SPEND_LADDER = {
  initialNotes: 2,
  recursiveNotes: 8,
  initialDeposits: 2,
  recursiveDeposits: 8,
}
/**
 * The sponsored worst case: the initial transfer call plus this many maxed-out recursive calls.
 * With 2, a sponsored spend covers 18 input notes and 18 consumed deposits in one tx; a wallet
 * more fragmented than that consolidates first (a self-transfer is itself sponsorable).
 */
export const SPONSORED_SPEND_RECURSIONS = 2

const ladderNotes = () =>
  SPEND_LADDER.initialNotes + SPONSORED_SPEND_RECURSIONS * SPEND_LADDER.recursiveNotes
const ladderDeposits = () =>
  SPEND_LADDER.initialDeposits + SPONSORED_SPEND_RECURSIONS * SPEND_LADDER.recursiveDeposits

const daFields = (effects: SideEffects): number =>
  effects.nullifiers +
  effects.noteHashes +
  effects.l2ToL1Msgs +
  effects.privateLogEmittedLengths.reduce((acc, len) => acc + len + 1, 0)

/** Marginal gas of side effects in the private-only metering regime (no per-tx overhead). */
export function privateSideEffectGas(effects: SideEffects): ClaimFpcMeasuredTx {
  return {
    daGas: daFields(effects) * DA_GAS_PER_FIELD,
    l2Gas:
      effects.nullifiers * L2_GAS_PER_NULLIFIER +
      effects.noteHashes * L2_GAS_PER_NOTE_HASH +
      effects.l2ToL1Msgs * L2_GAS_PER_L2_TO_L1_MSG +
      effects.privateLogEmittedLengths.length * L2_GAS_PER_PRIVATE_LOG,
  }
}

/**
 * Whole-tx gas of side effects in the with-public-calls regime: AVM per-side-effect rates, the
 * public per-tx overhead, and the fixed AVM startup per enqueued call. AVM opcode gas is NOT
 * included — callers add it as a measured residual. The fee-payer public-data write leaves DA in
 * this regime (contract_function_simulator.ts meterGasUsed), hence no PUBLIC_DATA_WRITE_LENGTH.
 */
export function publicRegimeTxGas(effects: SideEffects, publicCalls: number): ClaimFpcMeasuredTx {
  return {
    daGas: daFields(effects) * DA_GAS_PER_FIELD,
    l2Gas:
      PUBLIC_TX_L2_GAS_OVERHEAD +
      publicCalls * FIXED_AVM_STARTUP_L2_GAS +
      effects.nullifiers * AVM_EMITNULLIFIER_BASE_L2_GAS +
      effects.noteHashes * AVM_EMITNOTEHASH_BASE_L2_GAS +
      effects.l2ToL1Msgs * AVM_SENDL2TOL1MSG_BASE_L2_GAS +
      effects.privateLogEmittedLengths.length * L2_GAS_PER_PRIVATE_LOG,
  }
}

const mergeEffects = (...parts: SideEffects[]): SideEffects => ({
  nullifiers: parts.reduce((a, p) => a + p.nullifiers, 0),
  noteHashes: parts.reduce((a, p) => a + p.noteHashes, 0),
  privateLogEmittedLengths: parts.flatMap((p) => p.privateLogEmittedLengths),
  l2ToL1Msgs: parts.reduce((a, p) => a + p.l2ToL1Msgs, 0),
})

const NO_EFFECTS: SideEffects = {
  nullifiers: 0,
  noteHashes: 0,
  privateLogEmittedLengths: [],
  l2ToL1Msgs: 0,
}

/** The FPC entrypoint's own side effects: claim/note-pop nullifier + tx-request nullifier,
 * refreshed SubscriptionNote + its delivery log (the shape CLAIM_FPC_OVERHEAD_GAS charges). */
export const entrypointEffects = (): SideEffects => ({
  nullifiers: 2,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

/** authorize_intents: intent-hash init nullifier, BoolNote, delivery log. Fixed shape. */
export const authorizeIntentsEffects = (): SideEffects => ({
  nullifiers: 1,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

/** entrypoint_setup_intents_only: initializer + key-enable + intent-hash nullifiers, two
 * BoolNotes, two delivery logs. Fixed shape. */
export const accountSetupEffects = (): SideEffects => ({
  nullifiers: 3,
  noteHashes: 2,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH, DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

/** broadcast_sipa_with_proof: resolution nullifier, SIPANote + delivery log, broadcast tag log.
 * The recursive proof verify is circuit work, not metered gas. Fixed shape. */
export const sipaBroadcastEffects = (): SideEffects => ({
  nullifiers: 1,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH, SIPA_BROADCAST_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

/** claim_fee_juice: the protocol FeeJuice contract consumes the L1->L2 deposit message (one
 * nullifier); no notes, no logs. The enqueued `_increase_public_balance` call reprices the whole
 * tx into the AVM regime (see `worstClaimFeeJuiceMarginal`). Fixed shape. */
export const claimFeeJuiceEffects = (): SideEffects => ({
  nullifiers: 1,
  noteHashes: 0,
  privateLogEmittedLengths: [],
  l2ToL1Msgs: 0,
})

/** The one enqueued public call: `FeeJuice._increase_public_balance`. */
const CLAIM_FEE_JUICE_PUBLIC_CALLS = 1

/**
 * PROVISIONAL AVM allowance for the claim_fee_juice tx: the AVM opcode gas of
 * `_increase_public_balance` (calldata hash, one storage read + write) plus the DA terms the
 * side-effect model does not count (TX_DA_GAS_OVERHEAD, the public-call request, the fee-payer and
 * balance public-data writes). No measured shape exists yet, so this is sized to dominate
 * comfortably — over-declaring a rare maintenance tx only costs it fee headroom, while
 * under-declaring makes it unprovable. Once a sandbox measurement lands in the gas table
 * (CLAIMFPC_GAS_REPORT=1, key `sponsor[fpc.claim_fee_juice]`), the dominance check in
 * `deriveClaimFpcGasBudgets` pins it and this constant can be tightened.
 */
export const CLAIM_FEE_JUICE_AVM_ALLOWANCE: ClaimFpcMeasuredTx = { daGas: 20_000, l2Gas: 400_000 }

/**
 * Worst-case claim_fee_juice ENTRY budget. Like paylink claim, the enqueued public call reprices
 * the whole tx into the AVM regime while the circuit still charges the base at
 * `CLAIM_FPC_OVERHEAD_GAS`, so this entry absorbs the regime delta: the worst whole tx (countables
 * at AVM rates + the provisional AVM allowance) minus what the base already budgets.
 */
export function worstClaimFeeJuiceMarginal(budgetedBase: ClaimFpcMeasuredTx): ClaimFpcMeasuredTx {
  const worstTx = publicRegimeTxGas(
    mergeEffects(entrypointEffects(), claimFeeJuiceEffects()),
    CLAIM_FEE_JUICE_PUBLIC_CALLS,
  )
  return {
    daGas: worstTx.daGas + CLAIM_FEE_JUICE_AVM_ALLOWANCE.daGas - budgetedBase.daGas,
    l2Gas: worstTx.l2Gas + CLAIM_FEE_JUICE_AVM_ALLOWANCE.l2Gas - budgetedBase.l2Gas,
  }
}

/** publish_da's private logs for given capsule item counts (da.nr chunking, 15 items per log). */
export function publishDaEffects(counts: {
  teeNotes: number
  requiredNullifiers: number
  withdrawalMessageHashes: number
}): SideEffects {
  return {
    nullifiers: 0,
    noteHashes: 0,
    privateLogEmittedLengths: computePublishDaLogEmittedLengths({
      ...counts,
      metadataFields: TEE_METADATA_FIELDS,
    }),
    l2ToL1Msgs: 0,
  }
}

/**
 * publish_da at the capsule schema's hard maxima (BoundedVec caps in da.nr). The TEE decides the
 * item counts (spent notes, squashed transients, dummies all feed them), so the budget takes the
 * bound the contract itself enforces rather than modeling TEE behavior.
 */
export const publishDaCeilingEffects = (): SideEffects =>
  publishDaEffects({
    teeNotes: MAX_NOTE_HASHES_PER_TX,
    requiredNullifiers: MAX_NULLIFIERS_PER_TX,
    withdrawalMessageHashes: MAX_L2_TO_L1_MSGS_PER_TX,
  })

/** A token spend at the full sponsored ladder: authwit nullifier + one nullifier per input note
 * and consumed deposit, recipient note (optional) + change note, one delivery log per created
 * note, and the Transfer event log (transfer-flavored calls only). */
const spendEffects = (opts: { recipientNote: boolean; transferEventLog: boolean }): SideEffects => {
  const createdNotes = (opts.recipientNote ? 1 : 0) + 1 // + change note
  return {
    nullifiers: 1 + ladderNotes() + ladderDeposits(),
    noteHashes: createdNotes,
    privateLogEmittedLengths: [
      ...Array.from({ length: createdNotes }, () => DELIVERY_LOG_LENGTH),
      ...(opts.transferEventLog ? [DELIVERY_LOG_LENGTH] : []),
    ],
    l2ToL1Msgs: 0,
  }
}

/** Worst-case oxide_token.transfer marginal, publish_da leg included. */
export function worstTransferMarginal(): ClaimFpcMeasuredTx {
  return privateSideEffectGas(
    mergeEffects(
      spendEffects({ recipientNote: true, transferEventLog: true }),
      publishDaCeilingEffects(),
    ),
  )
}

/** Worst-case oxide_token.withdraw marginal: ladder spend, change note only, the L2->L1 message,
 * the withdrawal publishing tag log, publish_da leg included. */
export function worstWithdrawMarginal(): ClaimFpcMeasuredTx {
  return privateSideEffectGas(
    mergeEffects(
      spendEffects({ recipientNote: false, transferEventLog: false }),
      {
        ...NO_EFFECTS,
        privateLogEmittedLengths: [WITHDRAWAL_PUBLISHING_LOG_LENGTH],
        l2ToL1Msgs: 1,
      },
      publishDaCeilingEffects(),
    ),
  )
}

/** PaylinkNote creation: init nullifier, note hash, delivery log. */
const paylinkNoteEffects = (): SideEffects => ({
  nullifiers: 1,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

/** Worst-case paylink_direct.deposit marginal: PaylinkNote + a full ladder transfer into the
 * escrow, publish_da leg included. */
export function worstPaylinkDepositMarginal(): ClaimFpcMeasuredTx {
  return privateSideEffectGas(
    mergeEffects(
      paylinkNoteEffects(),
      spendEffects({ recipientNote: true, transferEventLog: true }),
      publishDaCeilingEffects(),
    ),
  )
}

/** The claim's structural spend: the escrow holds the single deposit note and claim pays out the
 * full amount, so the inner transfer spends 1 note with no change. Recipient's claim authwit +
 * the paylink replay nullifier on top. */
const claimStructuralEffects = (): SideEffects => ({
  nullifiers: 2 + 1,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH, DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

/** Claim's worst spend allowance beyond structural: a dust-topped escrow can add a change note,
 * and the initial transfer call can pull its per-call maxima before any recursion (the deposit
 * note always covers the amount alone, so the ladder cannot recurse). */
const claimWorstExtraEffects = (): SideEffects => ({
  nullifiers: SPEND_LADDER.initialNotes - 1 + SPEND_LADDER.initialDeposits,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

/** The two enqueued public static `check_timestamp` calls that flip the tx into the AVM regime. */
const CLAIM_PUBLIC_CALLS = 2

/**
 * Solve the AVM opcode residual from the measured bare claim tx (no publish_da leg): whatever the
 * measurement shows beyond the countable side effects at the claim's structural shape is AVM
 * execution gas plus public-call-request DA. Throws if the model overshoots the measurement —
 * that means the modeled shape is wrong, not that the residual is negative.
 */
export function solveClaimAvmResidual(measuredBareClaimTx: ClaimFpcMeasuredTx): ClaimFpcMeasuredTx {
  const countable = publicRegimeTxGas(
    mergeEffects(entrypointEffects(), authorizeIntentsEffects(), claimStructuralEffects()),
    CLAIM_PUBLIC_CALLS,
  )
  const daGas = measuredBareClaimTx.daGas - countable.daGas
  const l2Gas = measuredBareClaimTx.l2Gas - countable.l2Gas
  if (daGas < 0 || l2Gas < 0) {
    throw new Error(
      `ClaimFPC gas model: the public-regime side-effect model exceeds the measured bare claim tx ` +
        `(residual da=${daGas}, l2=${l2Gas}) — the modeled claim shape no longer matches the ` +
        `contracts; fix claimStructuralEffects/claimWorstExtraEffects and re-measure`,
    )
  }
  return { daGas, l2Gas }
}

/**
 * Worst-case paylink_direct.claim ENTRY budget. The claim reprices the whole tx into the AVM
 * regime while the circuit still charges the base at CLAIM_FPC_OVERHEAD_GAS and authorize_intents
 * at its private marginal, so this entry absorbs the regime delta for all three: it is the worst
 * whole claim tx (countables at AVM rates + the measured AVM residual + publish_da ceiling) minus
 * what the base and auth entries already budget.
 */
export function worstPaylinkClaimMarginal(
  measuredBareClaimTx: ClaimFpcMeasuredTx,
  budgetedBase: ClaimFpcMeasuredTx,
  budgetedAuth: ClaimFpcMeasuredTx,
): ClaimFpcMeasuredTx {
  const residual = solveClaimAvmResidual(measuredBareClaimTx)
  const worstTx = publicRegimeTxGas(
    mergeEffects(
      entrypointEffects(),
      authorizeIntentsEffects(),
      claimStructuralEffects(),
      claimWorstExtraEffects(),
      publishDaCeilingEffects(),
    ),
    CLAIM_PUBLIC_CALLS,
  )
  return {
    daGas: worstTx.daGas + residual.daGas - budgetedBase.daGas - budgetedAuth.daGas,
    l2Gas: worstTx.l2Gas + residual.l2Gas - budgetedBase.l2Gas - budgetedAuth.l2Gas,
  }
}
