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
  PRIVATE_LOG_CIPHERTEXT_LEN,
  PUBLIC_TX_L2_GAS_OVERHEAD,
} from "@aztec-labs/constants"
import { computePublishDaLogEmittedLengths } from "../../../oxide/token/publishDaLogs.js"
import { SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH } from "./claimFpcOverhead.js"
import type { ClaimFpcMeasuredTx } from "./claimFpcGasTable.js"

export interface SideEffects {
  nullifiers: number
  noteHashes: number
  privateLogEmittedLengths: number[]
  l2ToL1Msgs: number
}

const DELIVERY_LOG_LENGTH = SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH
export const WITHDRAWAL_RECOVERY_CHUNKS = 2
export const MAX_WITHDRAWAL_RECOVERY_CHUNKS = 7
export const TEE_METADATA_FIELDS = 6

export const SPEND_LADDER = {
  initialNotes: 2,
  recursiveNotes: 8,
  initialDeposits: 2,
  recursiveDeposits: 8,
}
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

export function publicSideEffectGas(effects: SideEffects): ClaimFpcMeasuredTx {
  return {
    daGas: daFields(effects) * DA_GAS_PER_FIELD,
    l2Gas:
      effects.nullifiers * AVM_EMITNULLIFIER_BASE_L2_GAS +
      effects.noteHashes * AVM_EMITNOTEHASH_BASE_L2_GAS +
      effects.l2ToL1Msgs * AVM_SENDL2TOL1MSG_BASE_L2_GAS +
      effects.privateLogEmittedLengths.length * L2_GAS_PER_PRIVATE_LOG,
  }
}

export function txGasWithPublicCalls(
  effects: SideEffects,
  publicCalls: number,
): ClaimFpcMeasuredTx {
  const sideEffects = publicSideEffectGas(effects)
  return {
    daGas: sideEffects.daGas,
    l2Gas: PUBLIC_TX_L2_GAS_OVERHEAD + publicCalls * FIXED_AVM_STARTUP_L2_GAS + sideEffects.l2Gas,
  }
}

export const mergeEffects = (...parts: SideEffects[]): SideEffects => ({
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

const addGas = (a: ClaimFpcMeasuredTx, b: ClaimFpcMeasuredTx): ClaimFpcMeasuredTx => ({
  daGas: a.daGas + b.daGas,
  l2Gas: a.l2Gas + b.l2Gas,
})

const subGas = (a: ClaimFpcMeasuredTx, ...parts: ClaimFpcMeasuredTx[]): ClaimFpcMeasuredTx => ({
  daGas: parts.reduce((acc, p) => acc - p.daGas, a.daGas),
  l2Gas: parts.reduce((acc, p) => acc - p.l2Gas, a.l2Gas),
})

function avmExecutionGas(
  measuredTx: ClaimFpcMeasuredTx,
  effects: SideEffects,
  publicCalls: number,
  what: string,
): ClaimFpcMeasuredTx {
  const counted = txGasWithPublicCalls(effects, publicCalls)
  const gas = subGas(measuredTx, counted)
  if (gas.daGas < 0 || gas.l2Gas < 0) {
    throw new Error(
      `ClaimFPC gas model: the side-effect model for ${what} exceeds its measured tx ` +
        `(da=${gas.daGas}, l2=${gas.l2Gas} left) — the modeled shape no longer matches the ` +
        `contracts; fix the effects in claimFpcGasModel.ts and re-measure`,
    )
  }
  return gas
}

export const entrypointEffects = (): SideEffects => ({
  nullifiers: 2,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

export const authorizeIntentsEffects = (): SideEffects => ({
  nullifiers: 1,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

export const registrationGateEffects = (): SideEffects => ({
  nullifiers: 0,
  noteHashes: 0,
  privateLogEmittedLengths: [],
  l2ToL1Msgs: 0,
})

export const giftVoucherEffects = (): SideEffects => ({
  nullifiers: 1,
  noteHashes: 2,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH, DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

const eventEffects = (deliveries: number): SideEffects => ({
  ...NO_EFFECTS,
  nullifiers: 1,
  privateLogEmittedLengths: Array.from({ length: deliveries }, () => DELIVERY_LOG_LENGTH),
})

const handshakeEffects = (count: number): SideEffects => ({
  nullifiers: count,
  noteHashes: count,
  privateLogEmittedLengths: Array.from({ length: 2 * count }, () => DELIVERY_LOG_LENGTH),
  l2ToL1Msgs: 0,
})

export const linkAnnounceEffects = (): SideEffects => ({
  nullifiers: 0,
  noteHashes: 0,
  privateLogEmittedLengths: [1 + PRIVATE_LOG_CIPHERTEXT_LEN],
  l2ToL1Msgs: 0,
})

export const noticeboardPostEffects = (posts: number): SideEffects => ({
  nullifiers: 0,
  noteHashes: 0,
  privateLogEmittedLengths: Array.from({ length: posts }, () => 1 + PRIVATE_LOG_CIPHERTEXT_LEN),
  l2ToL1Msgs: 0,
})

const transferEventEffects = () => eventEffects(2)

export const sipaNotifyEffects = () => eventEffects(1)

export function worstGiftVoucherMarginal(): ClaimFpcMeasuredTx {
  return publicSideEffectGas(mergeEffects(giftVoucherEffects(), handshakeEffects(1)))
}

const OPERATION_PUBLIC_CALLS = 1

export function operationAvmExecutionGas(
  measuredBroadcastTx: ClaimFpcMeasuredTx,
  publicCalls: 1 | 2,
): ClaimFpcMeasuredTx {
  return avmExecutionGas(
    measuredBroadcastTx,
    entrypointEffects(),
    publicCalls,
    "L1 operation broadcast",
  )
}

function publicCallSurcharge(
  execution: ClaimFpcMeasuredTx,
  publicCalls: number,
  budgetedBase: ClaimFpcMeasuredTx,
): ClaimFpcMeasuredTx {
  const surcharge = subGas(
    addGas(
      txGasWithPublicCalls(
        mergeEffects(entrypointEffects(), registrationGateEffects()),
        publicCalls,
      ),
      execution,
    ),
    budgetedBase,
    privateSideEffectGas(registrationGateEffects()),
  )
  return { daGas: Math.max(0, surcharge.daGas), l2Gas: surcharge.l2Gas }
}

export function operationBroadcastMarginal(
  measured: ClaimFpcMeasuredTx,
  publicCalls: 1 | 2,
  budgetedBase: ClaimFpcMeasuredTx,
  operationDa: number,
): ClaimFpcMeasuredTx {
  const surcharge = publicCallSurcharge(
    operationAvmExecutionGas(measured, publicCalls),
    publicCalls,
    budgetedBase,
  )
  return { ...surcharge, daGas: Math.max(surcharge.daGas, publicCalls * operationDa) }
}

export function firstDepositTxGas(
  operationExecutionGas: ClaimFpcMeasuredTx,
  gate: SideEffects,
): ClaimFpcMeasuredTx {
  return addGas(
    txGasWithPublicCalls(
      mergeEffects(entrypointEffects(), gate, sipaNotifyEffects()),
      OPERATION_PUBLIC_CALLS,
    ),
    operationExecutionGas,
  )
}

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

export const publishDaCeilingEffects = (): SideEffects =>
  publishDaEffects({
    teeNotes: MAX_NOTE_HASHES_PER_TX,
    requiredNullifiers: MAX_NULLIFIERS_PER_TX,
    withdrawalMessageHashes: MAX_L2_TO_L1_MSGS_PER_TX,
  })

export function worstPublishDaMarginal(): ClaimFpcMeasuredTx {
  return publicSideEffectGas(publishDaCeilingEffects())
}

const spendEffects = (opts: { recipientNote: boolean }): SideEffects => {
  const createdNotes = (opts.recipientNote ? 1 : 0) + 1
  return {
    nullifiers: 1 + ladderNotes() + ladderDeposits(),
    noteHashes: createdNotes,
    privateLogEmittedLengths: Array.from({ length: createdNotes }, () => DELIVERY_LOG_LENGTH),
    l2ToL1Msgs: 0,
  }
}

export function worstTransferMarginal(): ClaimFpcMeasuredTx {
  return publicSideEffectGas(
    mergeEffects(
      spendEffects({ recipientNote: true }),
      transferEventEffects(),
      handshakeEffects(2),
    ),
  )
}

const withdrawEffects = (recoveryChunks = WITHDRAWAL_RECOVERY_CHUNKS): SideEffects =>
  mergeEffects(
    { ...NO_EFFECTS, l2ToL1Msgs: 1 },
    ...Array.from({ length: recoveryChunks }, () => eventEffects(1)),
  )

export function worstWithdrawMarginal(recoveryChunks: number): ClaimFpcMeasuredTx {
  if (!Number.isInteger(recoveryChunks) || recoveryChunks < 1) {
    throw new RangeError(`a withdrawal emits at least one recovery chunk, not ${recoveryChunks}`)
  }
  return publicSideEffectGas(
    mergeEffects(spendEffects({ recipientNote: false }), withdrawEffects(recoveryChunks)),
  )
}

const paylinkExitWorstEffects = (): SideEffects =>
  mergeEffects(
    { ...NO_EFFECTS, nullifiers: 1 },
    spendEffects({ recipientNote: false }),
    withdrawEffects(),
  )

export function worstPaylinkClaimToL1Marginal(): ClaimFpcMeasuredTx {
  return publicSideEffectGas(paylinkExitWorstEffects())
}

export function worstPaylinkClaimWithWithdrawalMarginal(): ClaimFpcMeasuredTx {
  return publicSideEffectGas(mergeEffects(paylinkExitWorstEffects(), worstClaimEffects()))
}

export function worstPaylinkEmailClaimToL1Marginal(
  measuredEmailClaim: ClaimFpcMeasuredTx,
  budgetedBase: ClaimFpcMeasuredTx,
): ClaimFpcMeasuredTx {
  return addGas(
    publicSideEffectGas(paylinkExitWorstEffects()),
    publicCallSurcharge(
      emailClaimAvmExecutionGas(measuredEmailClaim),
      EMAIL_CLAIM_PUBLIC_CALLS,
      budgetedBase,
    ),
  )
}

const paylinkNoteEffects = (): SideEffects => ({
  nullifiers: 1,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

export function worstPaylinkDepositMarginal(): ClaimFpcMeasuredTx {
  return publicSideEffectGas(
    mergeEffects(
      paylinkNoteEffects(),
      { ...NO_EFFECTS, nullifiers: 1 },
      spendEffects({ recipientNote: true }),
      transferEventEffects(),
      handshakeEffects(1),
    ),
  )
}

const claimStructuralEffects = (): SideEffects =>
  mergeEffects(
    {
      nullifiers: 3,
      noteHashes: 1,
      privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
      l2ToL1Msgs: 0,
    },
    transferEventEffects(),
  )

const claimPublishDaEffects = () =>
  publishDaEffects({ teeNotes: 1, requiredNullifiers: 1, withdrawalMessageHashes: 0 })

export function paylinkClaimTxGas(base: ClaimFpcMeasuredTx): ClaimFpcMeasuredTx {
  return addGas(
    base,
    privateSideEffectGas(
      mergeEffects(authorizeIntentsEffects(), claimStructuralEffects(), claimPublishDaEffects()),
    ),
  )
}

const claimWorstExtraEffects = (): SideEffects => ({
  nullifiers: SPEND_LADDER.initialNotes - 1 + SPEND_LADDER.initialDeposits,
  noteHashes: 1,
  privateLogEmittedLengths: [DELIVERY_LOG_LENGTH],
  l2ToL1Msgs: 0,
})

const EMAIL_CLAIM_PUBLIC_CALLS = 1

function emailClaimAvmExecutionGas(measuredEmailClaimTx: ClaimFpcMeasuredTx): ClaimFpcMeasuredTx {
  return avmExecutionGas(
    measuredEmailClaimTx,
    mergeEffects(
      entrypointEffects(),
      authorizeIntentsEffects(),
      claimStructuralEffects(),
      claimPublishDaEffects(),
    ),
    EMAIL_CLAIM_PUBLIC_CALLS,
    "email paylink claim",
  )
}

const worstClaimEffects = (): SideEffects =>
  mergeEffects(claimStructuralEffects(), claimWorstExtraEffects())

export function worstPaylinkClaimMarginal(): ClaimFpcMeasuredTx {
  return publicSideEffectGas(worstClaimEffects())
}

export function worstPaylinkEmailClaimMarginal(
  measuredEmailClaimTx: ClaimFpcMeasuredTx,
  budgetedBase: ClaimFpcMeasuredTx,
): ClaimFpcMeasuredTx {
  return addGas(
    publicSideEffectGas(worstClaimEffects()),
    publicCallSurcharge(
      emailClaimAvmExecutionGas(measuredEmailClaimTx),
      EMAIL_CLAIM_PUBLIC_CALLS,
      budgetedBase,
    ),
  )
}
