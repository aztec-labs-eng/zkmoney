// Vendored from `@oxide/oxide-client/token_operations_collector.ts`
// (upstream `vendor/oxide/yarn-project/oxide-client/src/token_operations_collector.ts`),
// with a single local edit:
//   - `collectTokenEffects` filters offchain effects by the
//     `OFFCHAIN_MESSAGE_IDENTIFIER` discriminator, the call-authwit request
//     selector (upstream parity), AND the per-effect-type serialized length.
//     The length filter is the local addition: token contracts emit private
//     events via `self.emit(...).deliver_to(_, OFFCHAIN)` (e.g. paylink's
//     inner `transfer` emits Transfer receipts), which the upstream
//     discriminator-only filter would try to parse as token-accounting
//     effects and crash on.
//
// Withdrawals are parsed from the offchain `WithdrawalEffect` stream (typ 3,
// 6 fields: typ, recipient, amount, processor_tip, prover_tip, randomness)
// into `CollectedTokenEffects.withdrawals` and surfaced on
// `TokenOperation.withdrawals` — the contract-derived per-withdrawal
// `randomness` flows through here so the L1 content hash matches. The extra
// bridge assertions param carries only `deposits`; withdrawals come from the
// collected effects, not from the caller.
//
// `SpendMetadata`, `SpendMetadataResolver`, `NullificationEffectData`, and
// `InsertionEffectData` are NOT vendored — they are re-exported from the
// upstream module so that test code (which constructs resolvers via
// upstream `buildSpendMetadata`) and SDK code reference the same nominal
// type and don't drift apart.
import { CallAuthorizationRequest } from "@aztec/aztec.js/authorization"
import { ARCHIVE_HEIGHT } from "@aztec/constants"
import { Fr } from "@aztec/foundation/curves/bn254"
import { EthAddress } from "@aztec/foundation/eth-address"
import { MembershipWitness } from "@aztec/foundation/trees"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import {
  type BlockHeader,
  OFFCHAIN_MESSAGE_IDENTIFIER,
  type OffchainEffect,
  TxHash,
} from "@aztec/stdlib/tx"

import { extractMetadata } from "@oxide/oxide-lib/da_extractors.js"
import type {
  SpentDeposit,
  NoteData,
  OutboxWithdrawal,
  SpendValidationData,
  TokenOperation,
} from "@oxide/oxide-lib/types.js"

import { produceTxEffectsAtAnchorHints } from "@oxide/oxide-client/produce_tx_effects_hints.js"
import { fetchSignerApprovalWitness } from "@oxide/oxide-client/signer_approval.js"

// Re-export — see file header. The patched collector below imports and
// returns these upstream types so test/SDK code reference the same nominal
// definitions.
export {
  type SpendMetadata,
  type SpendMetadataResolver,
  type DepositSpendMetadata,
  type DepositSpendMetadataResolver,
  type NullificationEffectData,
  type InsertionEffectData,
  type DepositEffectData,
} from "@oxide/oxide-client/token_operations_collector.js"

import type {
  NullificationEffectData,
  InsertionEffectData,
  DepositEffectData,
  SpendMetadata,
} from "@oxide/oxide-client/token_operations_collector.js"

const NULLIFICATION_EFFECT_TYPE = 1
const INSERTION_EFFECT_TYPE = 2
const WITHDRAWAL_EFFECT_TYPE = 3
const DEPOSIT_EFFECT_TYPE = 4

/**
 * Mirror of `NoteStage` from `aztec-nr/aztec/src/note/note_metadata.nr`. A nullification
 * effect carries the stage of the note *relative to the nullification's execution context*:
 *   - `PENDING_SAME_PHASE`: the note was created in this same tx AND in the same execution
 *     phase as the nullification. Such a pair is safe to squash — the kernel makes the note
 *     transient and never inserts it into the tree.
 *   - `PENDING_PREVIOUS_PHASE`: the note was created in this tx in the non-revertible phase
 *     but is being nullified in the revertible phase. Per the upstream docs the note is still
 *     inserted into the tree, so the pair MUST NOT be squashed.
 *   - `SETTLED`: the note was created in a prior tx (lives in the tree). Hydrate normally.
 */
export const NoteStage = {
  PENDING_SAME_PHASE: 1,
  PENDING_PREVIOUS_PHASE: 2,
  SETTLED: 3,
} as const

// NullificationEffect serialization layout (from effects.nr):
//   [0] typ (u8), [1] amount (u128), [2] owner (AztecAddress), [3] randomness (Field),
//   [4] storage_slot (Field), [5] proven_note_hash (Field), [6] metadata.stage (u8),
//   [7] metadata.maybe_note_nonce (Field),
//   [8..12] signature (s_lo, s_hi, e_lo, e_hi),
//   [12] creation_tx_hash (Field)
const NULLIFICATION_EFFECT_LEN = 13

// InsertionEffect serialization layout (from effects.nr):
//   [0] typ (u8), [1] amount (u128), [2] owner (AztecAddress), [3] randomness (Field),
//   [4] storage_slot (Field)
const INSERTION_EFFECT_LEN = 5

// WithdrawalEffect serialization layout (from effects.nr):
//   [0] typ (u8), [1] recipient (EthAddress as Field), [2] amount (u128),
//   [3] processor_tip (u128), [4] prover_tip (u128), [5] randomness (Field)
const WITHDRAWAL_EFFECT_LEN = 6

// DepositEffect serialization layout (from effects.nr):
//   [0] typ (u8), [1] recipient (AztecAddress), [2] amount (u128),
//   [3] shared_secret_salt (Field), [4] inbox_index (Field), [5] message_hash (Field)
const DEPOSIT_EFFECT_LEN = 6

export interface CollectedTokenEffects {
  nullifiedNotes: NullificationEffectData[]
  createdNotes: NoteData[]
  /**
   * L2->L1 withdrawals the burn tx emitted, in contract-walk order. Each carries the
   * contract-derived per-withdrawal `randomness` (and the processor/prover tips) the L1
   * content hash is computed from.
   */
  withdrawals: OutboxWithdrawal[]
  /**
   * L1 deposits the spend consumed lazily, parsed from the contract's `DEPOSIT_EFFECT`
   * stream. `buildTeeOperation` turns each into a `SpentDeposit` (fetching the L1->L2 inbox
   * membership witness) so the TEE operation balances created notes against spent deposits.
   */
  deposits: DepositEffectData[]
  /**
   * Notes whose insertion was squashed against a same-tx, same-phase nullification. The kernel
   * makes these transient (never lands them in the note hash tree), but the contract still
   * executes the insertion path during this tx — which means it still calls `load_signature`.
   * No recipient ever syncs a transient note, so `validate_note` never runs and the signature
   * is never checked. Callers must build a (dummy) capsule for each entry here so the strict-mode
   * `signature.unwrap()` in `AssertedNote::create` finds something.
   */
  squashedTransientNotes: NoteData[]
}

/**
 * Parses offchain effects for the given token contract into nullified and created note data.
 * Pure parsing — no node access, no hints — followed by transient-pair squashing.
 *
 * A create+nullify pair is squashed (dropped from both sides) when:
 *   1. The nullification effect's `creationTxHash` is `TxHash.ZERO` — i.e. the note was
 *      created in this same tx (the recipient's `note_handler` hasn't synced it yet, so
 *      there's no creation tx hash to record).
 *   2. The nullification effect's `metadataStage` is `PENDING_SAME_PHASE` — same execution
 *      phase as the nullification, so the kernel will make the note transient.
 *   3. An insertion effect with matching `(owner, randomness)` exists.
 *
 * The result has matching pairs cancelled out, which makes downstream hydration safe (no
 * attempt to look up creation effects for a `TxHash.ZERO` note that never landed).
 */
export async function collectTokenEffects(
  tokenAddress: AztecAddress,
  offchainEffects: OffchainEffect[],
): Promise<CollectedTokenEffects> {
  const localEffects = offchainEffects.map((e) => ({
    ...e,
    data: e.data.map((f) => Fr.fromString(f.toString())),
  }))

  // Offchain messages (notes delivered via `deliver_offchain_message`), private events
  // (`self.emit(...).deliver_to(_, OFFCHAIN)`, e.g. Transfer receipts), and call-authwit
  // authorization requests (`#[authorize_once]` on delegated transfer/withdraw) go through the
  // same offchain-effects stream as the TEE accounting records. The TEE only signs the
  // accounting records defined in oxide_token_contract/src/effects.nr, so filter by
  // discriminator, authwit selector, and serialized length before parsing.
  const callAuthwitSelector = (await CallAuthorizationRequest.getSelector()).toField()
  const tokenOffchainEffects = localEffects.filter(
    (e) =>
      e.contractAddress.equals(tokenAddress) &&
      isTokenAccountingEffect(e.data, callAuthwitSelector),
  )
  if (tokenOffchainEffects.length === 0) {
    throw new Error(`No offchain effects found for contract ${tokenAddress}`)
  }

  const nullifiedNotes: NullificationEffectData[] = []
  const createdNotes: NoteData[] = []
  const withdrawals: OutboxWithdrawal[] = []
  const deposits: DepositEffectData[] = []

  for (const effect of tokenOffchainEffects) {
    if (effect.data.length === 0) {
      throw new Error("Empty offchain effect data")
    }

    const typ = effect.data[0]!.toNumber()
    switch (typ) {
      case NULLIFICATION_EFFECT_TYPE:
        nullifiedNotes.push(parseNullificationEffect(effect.data))
        break
      case INSERTION_EFFECT_TYPE: {
        const insertion = parseInsertionEffect(effect.data)
        createdNotes.push({
          amount: insertion.amount,
          owner: insertion.owner,
          randomness: insertion.randomness,
        })
        break
      }
      case WITHDRAWAL_EFFECT_TYPE:
        withdrawals.push(parseWithdrawalEffect(effect.data))
        break
      case DEPOSIT_EFFECT_TYPE:
        deposits.push(parseDepositEffect(effect.data))
        break
      default:
        throw new Error(`Unknown effect type ${typ}`)
    }
  }

  return squashTransientPairs(nullifiedNotes, createdNotes, withdrawals, deposits)
}

/**
 * Hydrates collected effects into a full TokenOperation.
 *
 * For each nullified note, this looks up the creation tx's effects, produces ancestry hints against
 * the operation anchor block, extracts the note's anchor-block-hash from the creation metadata, and
 * fetches the archive membership witness needed to prove that anchor-block-hash is an ancestor of
 * the operation anchor block.
 *
 * `spendMetadata` MUST be in the same order and have the same length as `collected.nullifiedNotes`.
 */
export interface BridgeAssertions {
  deposits: SpentDeposit[]
}

export async function buildTokenOperation(
  node: AztecNode,
  tokenAddress: AztecAddress,
  anchorBlockHeader: BlockHeader,
  collected: CollectedTokenEffects,
  spendMetadata: SpendMetadata[],
  bridge?: BridgeAssertions,
): Promise<TokenOperation> {
  if (spendMetadata.length !== collected.nullifiedNotes.length) {
    throw new Error(
      `spendMetadata length ${spendMetadata.length} does not match nullifiedNotes length ${collected.nullifiedNotes.length}`,
    )
  }

  const anchorBlockHash = await anchorBlockHeader.hash()

  const spentNotes: SpendValidationData[] = await Promise.all(
    collected.nullifiedNotes.map(async (nullified, i) => {
      const metadata = spendMetadata[i]!
      const { effects: creationEffects, hints } = await produceTxEffectsAtAnchorHints(
        node,
        metadata.creationTxHash,
        anchorBlockHash,
      )

      const creationMetadata = await extractMetadata(creationEffects, tokenAddress)

      // A block's own hash isn't in its own archive, so when the creation's anchor equals the
      // operation's anchor, no real witness exists. The signer short-circuits on equality and
      // never consults the witness, so we stuff in a zero-filled placeholder in that case.
      const anchorBlockHashMembershipWitness = creationMetadata.anchorBlockHash.equals(
        anchorBlockHash,
      )
        ? MembershipWitness.empty(ARCHIVE_HEIGHT)
        : await node.getBlockHashMembershipWitness(
            anchorBlockHash,
            creationMetadata.anchorBlockHash,
          )
      if (!anchorBlockHashMembershipWitness) {
        throw new Error(
          `Creation anchor block ${creationMetadata.anchorBlockHash} is not an ancestor of operation anchor block ${anchorBlockHash}`,
        )
      }

      const signerApprovalWitness = await fetchSignerApprovalWitness(
        node,
        tokenAddress,
        creationMetadata.publicKey(),
        anchorBlockHash,
      )

      return {
        note: {
          amount: nullified.amount,
          owner: nullified.owner,
          randomness: nullified.randomness,
        },
        ownerAddressPreimage: metadata.ownerAddressPreimage,
        masterNullifierHidingKey: metadata.masterNullifierHidingKey,
        creationEffects,
        hints,
        signature: nullified.signature,
        anchorBlockHashMembershipWitness,
        signerApprovalWitness,
      }
    }),
  )

  return {
    anchorBlockHeader,
    spentNotes,
    createdNotes: collected.createdNotes,
    deposits: bridge?.deposits ?? [],
    withdrawals: collected.withdrawals,
  }
}

// -- Helper functions ------------------------------------------------------------

function isTokenAccountingEffect(data: Fr[], callAuthwitSelector: Fr): boolean {
  if (
    data.length === 0 ||
    data[0]!.equals(OFFCHAIN_MESSAGE_IDENTIFIER) ||
    data[0]!.equals(callAuthwitSelector)
  ) {
    return false
  }

  const typ = data[0]!.toNumber()
  return (
    (typ === NULLIFICATION_EFFECT_TYPE && data.length === NULLIFICATION_EFFECT_LEN) ||
    (typ === INSERTION_EFFECT_TYPE && data.length === INSERTION_EFFECT_LEN) ||
    (typ === WITHDRAWAL_EFFECT_TYPE && data.length === WITHDRAWAL_EFFECT_LEN) ||
    (typ === DEPOSIT_EFFECT_TYPE && data.length === DEPOSIT_EFFECT_LEN)
  )
}

function parseNullificationEffect(data: Fr[]): NullificationEffectData {
  if (data.length !== NULLIFICATION_EFFECT_LEN) {
    throw new Error(
      `Expected ${NULLIFICATION_EFFECT_LEN} fields for NullificationEffect, got ${data.length}`,
    )
  }
  return {
    amount: data[1]!,
    owner: AztecAddress.fromFieldUnsafe(data[2]!),
    randomness: data[3]!,
    storageSlot: data[4]!,
    provenNoteHash: data[5]!,
    metadataStage: Number(data[6]!.toBigInt()),
    metadataMaybeNoteNonce: data[7]!,
    signature: {
      sLo: data[8]!,
      sHi: data[9]!,
      rLo: data[10]!,
      rHi: data[11]!,
    },
    creationTxHash: TxHash.fromField(data[12]!),
  }
}

function parseInsertionEffect(data: Fr[]): InsertionEffectData {
  if (data.length !== INSERTION_EFFECT_LEN) {
    throw new Error(
      `Expected ${INSERTION_EFFECT_LEN} fields for InsertionEffect, got ${data.length}`,
    )
  }
  return {
    amount: data[1]!,
    owner: AztecAddress.fromFieldUnsafe(data[2]!),
    randomness: data[3]!,
    storageSlot: data[4]!,
  }
}

function parseWithdrawalEffect(data: Fr[]): OutboxWithdrawal {
  if (data.length !== WITHDRAWAL_EFFECT_LEN) {
    throw new Error(
      `Expected ${WITHDRAWAL_EFFECT_LEN} fields for WithdrawalEffect, got ${data.length}`,
    )
  }
  return {
    l1Recipient: EthAddress.fromField(data[1]!),
    amount: data[2]!.toBigInt(),
    processorTip: data[3]!.toBigInt(),
    proverTip: data[4]!.toBigInt(),
    randomness: data[5]!,
  }
}

function parseDepositEffect(data: Fr[]): DepositEffectData {
  if (data.length !== DEPOSIT_EFFECT_LEN) {
    throw new Error(`Expected ${DEPOSIT_EFFECT_LEN} fields for DepositEffect, got ${data.length}`)
  }
  return {
    recipient: AztecAddress.fromFieldUnsafe(data[1]!),
    amount: data[2]!.toBigInt(),
    sharedSecretSalt: data[3]!,
    inboxIndex: data[4]!.toBigInt(),
    messageHash: data[5]!,
  }
}

/**
 * Drop create+nullify pairs that target a note created in this same tx in the same execution
 * phase. See `collectTokenEffects` for the predicate.
 *
 * Throws if a nullification with `creationTxHash == ZERO` doesn't have a matching insertion,
 * or if the matched amounts disagree — both indicate the contract emitted inconsistent
 * effects.
 */
function squashTransientPairs(
  nullifiedNotes: NullificationEffectData[],
  createdNotes: NoteData[],
  withdrawals: OutboxWithdrawal[],
  deposits: DepositEffectData[],
): CollectedTokenEffects {
  const insertionsByKey = new Map<string, number[]>()
  createdNotes.forEach((note, i) => {
    const key = noteKey(note)
    const list = insertionsByKey.get(key) ?? []
    list.push(i)
    insertionsByKey.set(key, list)
  })
  const squashedInsertionIndices = new Set<number>()
  const remainingNullified: NullificationEffectData[] = []

  for (const nullified of nullifiedNotes) {
    if (!nullified.creationTxHash.equals(TxHash.zero())) {
      // Settled (prior-tx) note — hydrate normally.
      remainingNullified.push(nullified)
      continue
    }
    if (nullified.metadataStage !== NoteStage.PENDING_SAME_PHASE) {
      // Cross-phase pending: the note is still inserted into the tree even though it's
      // nullified in this tx. Not squashable. The oxide_token_contract doesn't currently
      // produce this combo (all ops run in a single phase), so this is a guardrail.
      throw new Error(
        `Cannot squash nullification with creationTxHash=ZERO and metadataStage=${nullified.metadataStage}: ` +
          `only PENDING_SAME_PHASE (${NoteStage.PENDING_SAME_PHASE}) is supported`,
      )
    }
    const key = noteKey(nullified)
    const candidates = insertionsByKey.get(key) ?? []
    const matchIndex = candidates.find((i) => !squashedInsertionIndices.has(i))
    if (matchIndex === undefined) {
      throw new Error(
        `Nullification with creationTxHash=ZERO has no matching insertion ` +
          `(owner=${nullified.owner}, randomness=${nullified.randomness})`,
      )
    }
    squashedInsertionIndices.add(matchIndex)
  }

  const remainingCreated: NoteData[] = []
  const squashedTransientNotes: NoteData[] = []
  createdNotes.forEach((note, i) => {
    ;(squashedInsertionIndices.has(i) ? squashedTransientNotes : remainingCreated).push(note)
  })
  return {
    nullifiedNotes: remainingNullified,
    createdNotes: remainingCreated,
    withdrawals,
    deposits,
    squashedTransientNotes,
  }
}

function noteKey({
  owner,
  randomness,
  amount,
}: {
  owner: AztecAddress
  randomness: Fr
  amount: Fr
}): string {
  return `${owner.toString()}:${randomness.toString()}${amount}`
}
