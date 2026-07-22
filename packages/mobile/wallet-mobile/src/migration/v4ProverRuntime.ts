/**
 * Frozen v4 prover runtime logic (plan U3/U4/U5) — the version-agnostic
 * orchestration the device adapter (`mobileV4Prover`) composes with the real,
 * device-gated collaborators (the frozen v4 account + auth provider, a
 * RemoteTeeSigner, the @oxide/refund-proof builder). Every collaborator is
 * INJECTED so this logic is unit-testable with mocks and free of the
 * sdk-mobile-v4 snapshot import (whose v4 @aztec types can't cross into this
 * tree). The real injection is the device-gated seam; this logic is not.
 */
import type { MobileV4ProofMaterial } from "./v4StackDeps"

/**
 * U3 — the account signer used to authorize the note-enumeration simulation
 * (`token.withdraw(owner)` goes through the account entrypoint, which needs an
 * auth witness). Production passkey accounts have no exportable key, so they
 * authorize via the on-device WebAuthn signer; a raw ECDSA key exists only for
 * test accounts (`IS_TEST_ACCOUNT`).
 */
export type V4AuthMode = "webauthn" | "ecdsa"

export function selectV4AuthMode(isTestAccount: boolean): V4AuthMode {
  return isTestAccount ? "ecdsa" : "webauthn"
}

/**
 * U4 — connect a `RemoteTeeSigner` for the FROZEN portal. KTD2: one enclave
 * co-signs for whichever portal it is registered against, so bind the shared
 * oxide-manifest `enclaveUrl` (as `teeSignerSource` resolves it) to the frozen
 * `portalAddress`. `connect` is injected (the v4 oxide-client's
 * `RemoteTeeSigner.connect`), gated at the call site.
 */
export async function connectFrozenTeeSigner<TSigner>(args: {
  enclaveUrl: string
  frozenPortalAddress: string
  connect: (enclaveUrl: string, portal: string) => Promise<TSigner>
}): Promise<TSigner> {
  if (!args.enclaveUrl) {
    throw new Error("frozen TEE signer: manifest enclaveUrl is missing/blank")
  }
  if (!args.frozenPortalAddress) {
    throw new Error("frozen TEE signer: frozen portalAddress is missing")
  }
  return args.connect(args.enclaveUrl, args.frozenPortalAddress)
}

/**
 * U5 — assemble the raw proof material from the injected `@oxide/refund-proof`
 * builder and the exitable notes. The amount is the sum of the note amounts; the
 * proof/nullifiers/TEE co-signature come straight from the builder. The
 * DTO-mapping to `ExitBundleResult` happens in `v4StackDeps` (already tested).
 */
export async function buildV4ProofMaterial<TSigner, TNote extends { amount: bigint }>(args: {
  notes: ReadonlyArray<TNote>
  teeSigner: TSigner
  buildRefundProof: (
    teeSigner: TSigner,
    notes: ReadonlyArray<TNote>,
  ) => Promise<{
    proof: Uint8Array
    nullifiers: Array<{ toString(): string }>
    signature: { toString(): string }
  }>
}): Promise<MobileV4ProofMaterial> {
  const { proof, nullifiers, signature } = await args.buildRefundProof(args.teeSigner, args.notes)
  const amount = args.notes.reduce((sum, n) => sum + n.amount, 0n)
  return { amount, proof, nullifiers, signature }
}

/**
 * U3 — the refundable subset of enumerated candidates: drop notes whose nullifier is
 * already spent on L1, then cap to `max` per round. The realm-bound mirror of this lives
 * in `sdk-mobile-v4/src/exitRuntime.js` (`refundableFromCandidates`); this is the tested
 * copy (the shipped one can't cross into vitest's realm — same split as buildV4ProofMaterial).
 */
export function selectRefundableNotes<TNote>(
  candidates: ReadonlyArray<{ note: TNote }>,
  spentFlags: ReadonlyArray<boolean>,
  max: number,
): TNote[] {
  const refundable = candidates.filter((_, i) => !spentFlags[i]).map((c) => c.note)
  return refundable.length > max ? refundable.slice(0, max) : refundable
}

/**
 * U3/KTD3 — pick the exit proof for `l1Recipient`: reuse a warm cache from the same process
 * (exiting → withdrawing share the memoized runtime), else re-prove. A cache keyed to a
 * DIFFERENT recipient is a miss (never submit a proof bound to the wrong recipient). Mirror
 * of `exitRuntime.js`'s `ensureProof`.
 */
export async function resolveExitProof<TMaterial>(args: {
  cache: { l1Recipient: string; material: TMaterial } | null
  l1Recipient: string
  reprove: () => Promise<TMaterial>
}): Promise<TMaterial> {
  if (args.cache && args.cache.l1Recipient === args.l1Recipient) return args.cache.material
  return args.reprove()
}

/**
 * The landed signal: EVERY candidate nullifier is spent on L1. Candidate (pre-spent-filter)
 * evidence survives landing; the refundable set does not. Requiring all — not just the first —
 * is what keeps a unit above the per-round refund cap from reading landed after its first
 * partial round, which would strand the remaining notes and overstate the exited amount. Empty
 * evidence → not landed. Mirror of `exitRuntime.js`'s `unitLanded`.
 */
export async function landedFromCandidates<TNullifier>(args: {
  candidateNullifiers: ReadonlyArray<TNullifier>
  isSpent: (nullifier: TNullifier) => Promise<boolean>
}): Promise<boolean> {
  if (args.candidateNullifiers.length === 0) return false
  const spent = await Promise.all(args.candidateNullifiers.map(args.isSpent))
  return spent.every(Boolean)
}

/**
 * Escrow-unit mirrors — the multi-unit exit shape (account + one unit per eligible
 * paylink escrow). Realm-bound twins live in `sdk-mobile-v4/src/exitRuntime.js`
 * (`discoverEscrowNotes` / `unitLanded` / `withdrawalLanded` /
 * `unitOutcomes`); these are the tested copies. Keep the two in step.
 */

/** A unit's landed evidence and value, realm-free (amounts as raw bigint). */
export interface ExitUnitEvidence {
  /** "account" for the account unit, the paylink row's create txHash for escrows, sipa:leafIndex for deposits. */
  key: string
  kind: "account" | "escrow" | "deposit"
  /**
   * Per-note candidate amounts (pre-spent-filter; survives landing). Empty = nothing found.
   * A deposit unit carries its single escrowed amount.
   */
  candidateAmounts: ReadonlyArray<bigint>
  /** Deposits: the pre-derived claim nullifier is spent on L1. Notes: every candidate nullifier spent. */
  landed: boolean
  /** Deposit units only: already-claimed classification (KTD2) — masks the unit empty everywhere. */
  benign?: boolean
  /** Deposit units only: a non-benign build failure — masked empty like benign; the host terminalizes on the reason. */
  transient?: boolean
}

/**
 * A benign (already-claimed) or transient deposit unit reads exactly like an empty unit:
 * it never lands, submits, aggregates, or flips — but its outcome DTO still carries the reason.
 */
export function unitIsEmpty(
  unit: Pick<ExitUnitEvidence, "candidateAmounts" | "benign" | "transient">,
): boolean {
  return unit.benign === true || unit.transient === true || unit.candidateAmounts.length === 0
}

/**
 * Mirror of `exitRuntime.js`'s `unitOutcomes` reason field: deposit units only,
 * benign (already-claimed) wins over transient.
 */
export function depositOutcomeReason(
  unit: Pick<ExitUnitEvidence, "kind" | "benign" | "transient">,
): "already-claimed" | "transient" | undefined {
  if (unit.kind !== "deposit") return undefined
  if (unit.benign) return "already-claimed"
  if (unit.transient) return "transient"
  return undefined
}

/**
 * Mirror of `exitRuntime.js`'s deposit build-failure routing (KTD2): a missing L1->L2
 * membership witness at the freeze anchor — whether reported by the builder or native oracle —
 * falls back to the unprocessed flavor. Positive claim-nullifier evidence remains authoritative
 * regardless of the builder's wording. Without that evidence the failure is transient (masked
 * empty; the host counts an attempt and
 * terminalizes for retry). Checked in this order so the frozen-history membership miss still
 * selects the unprocessed avenue before the already-claimed classification.
 *
 * Same rule as the sdk's `DepositExitError.classifyConfirmed`: an unconfirmed miss is a pruned or
 * unreachable node as often as a real claim, and a benign write-off is permanent and invisible.
 */
export type DepositBuildFailureClass = "fallback-unprocessed" | "already-claimed" | "transient"

export function classifyDepositBuildFailure(
  rawMessage: string,
  claimNullifierConfirmed = false,
): DepositBuildFailureClass {
  if (/No L1(?:->L2 membership witness| to L2 message found)/.test(rawMessage)) {
    return "fallback-unprocessed"
  }
  if (claimNullifierConfirmed) return "already-claimed"
  return "transient"
}

/**
 * Mirror of `exitRuntime.js`'s `unitLanded` spent-evidence rule: a unit is landed only when EVERY
 * candidate nullifier is spent — never just the first. A unit with more candidates than the
 * per-round refund cap partially lands after round one; requiring all-spent keeps `landed` false
 * until nothing refundable remains, so the amount, migrated-flip, and completion never fire early.
 * Empty units are never landed.
 */
export function landedFromSpentFlags(spentFlags: ReadonlyArray<boolean>): boolean {
  return spentFlags.length > 0 && spentFlags.every(Boolean)
}

/**
 * Mirror of `exitRuntime.js`'s `discoverEscrowNotes` field mapping: packed AssertedNote
 * items [0] amount [1] randomness [2..5] K1 signature {sLo,sHi,rLo,rHi}; zero-amount
 * notes are filtered (a spent escrow cannot be exited). Throws on fewer than 6 items.
 */
export function noteDaoToNullificationEffectFields<TField extends { toBigInt(): bigint }>(
  items: ReadonlyArray<TField>,
): { amount: TField; randomness: TField; signature: { sLo: TField; sHi: TField; rLo: TField; rHi: TField } } | null {
  if (items.length < 6) {
    throw new Error(`escrow note: expected >=6 packed AssertedNote fields, got ${items.length}`)
  }
  if (items[0].toBigInt() === 0n) return null
  return {
    amount: items[0],
    randomness: items[1],
    signature: { sLo: items[2], sHi: items[3], rLo: items[4], rHi: items[5] },
  }
}

/** Mirror of `exitRuntime.js`'s per-unit `unitLanded`: empty (and benign) units are never landed. */
export function unitLanded(unit: ExitUnitEvidence): boolean {
  return !unitIsEmpty(unit) && unit.landed
}

/**
 * Mirror of `exitRuntime.js`'s `withdrawalLanded`: true only when EVERY nonempty unit
 * landed. Zero nonempty units → false (nothing to migrate is not "landed").
 */
export function allUnitsLanded(units: ReadonlyArray<ExitUnitEvidence>): boolean {
  const nonempty = units.filter((u) => !unitIsEmpty(u))
  return nonempty.length > 0 && nonempty.every((u) => u.landed)
}

/**
 * Mirror of `exitRuntime.js`'s `submitWithdrawal` loop (R11): submit only nonempty,
 * un-landed units — a landed unit is skipped before any re-prove.
 */
export function selectUnitsToSubmit(units: ReadonlyArray<ExitUnitEvidence>): ExitUnitEvidence[] {
  return units.filter((u) => !unitIsEmpty(u) && !u.landed)
}

/**
 * Mirror of the record-amount aggregation (R13): the exit total is the sum of every
 * nonempty unit's candidate amounts — raw in-realm results, stable across landings;
 * row-display amounts never feed it. Benign deposits contribute nothing.
 */
export function aggregateExitTotal(units: ReadonlyArray<ExitUnitEvidence>): bigint {
  return units.reduce(
    (sum, u) => (unitIsEmpty(u) ? sum : sum + u.candidateAmounts.reduce((s, a) => s + a, 0n)),
    0n,
  )
}

/**
 * Mirror of `exitRuntime.js`'s batch index: the count of already-spent candidates over the
 * per-round refund cap. Derived from chain rather than counted client-side, so a retry of an
 * unexecuted batch reuses its index (nothing new is spent) while an executed one advances it,
 * with no bookkeeping to lose across a reboot. `batch` names a note-slice, never a retry.
 */
export function batchIndexFromSpent(spentFlags: ReadonlyArray<boolean>, maxPerRefund: number): number {
  if (maxPerRefund <= 0) throw new Error("batchIndexFromSpent: maxPerRefund must be positive")
  return Math.floor(spentFlags.filter(Boolean).length / maxPerRefund)
}

/**
 * Mirror of `exitRuntime.js`'s `selectBatchNotes` rebuild arm: re-select an exact persisted
 * nullifier set rather than re-slicing, so a batch's identity never depends on note-enumeration
 * order being stable across reboots. A set that no longer matches the candidates is an error,
 * not a silent partial rebuild — that would prove a different slice under the original's key.
 */
export function selectNotesByNullifier<TNote>(
  candidates: ReadonlyArray<{ note: TNote; nullifier: string }>,
  nullifiers: ReadonlyArray<string>,
): TNote[] {
  const wanted = new Set(nullifiers)
  const picked = candidates.filter((c) => wanted.has(c.nullifier))
  if (picked.length !== wanted.size) {
    throw new Error(
      `exit rebuild names ${wanted.size} nullifier(s) but ${picked.length} matched the unit's candidates`,
    )
  }
  return picked.map((c) => c.note)
}

/**
 * Mirror of `exitRuntime.js`'s `nextExitPayload` unit selection: the first unit that has
 * candidates and is not gated. Gating is the CALLER's — broadcast state is v5-side record data
 * the v4 realm cannot see, and an in-flight batch's notes are still unspent, so without the gate
 * a fresh selection would re-pick the slice already in flight. The gate is per unit: one unit
 * waiting on an operation does not stop the others.
 */
export function selectNextPayloadUnit<
  TUnit extends {
    key: string
    candidateAmounts: ReadonlyArray<bigint>
    benign?: boolean
    transient?: boolean
  },
>(units: ReadonlyArray<TUnit>, skipUnitKeys: ReadonlyArray<string>): TUnit | null {
  const skip = new Set(skipUnitKeys)
  return units.find((u) => !unitIsEmpty(u) && !skip.has(u.key)) ?? null
}

/**
 * The R15 gate: only escrow units that EXITED (found notes) and LANDED flip their row
 * to migrated. Empty units never flip (a bare zero-note discovery is ambiguous — v5-era
 * paylink, pre-freeze spend, or a false-empty — and the flip is monotonic). Account and
 * deposit units have no row.
 */
export function rowsToFlip(
  units: ReadonlyArray<
    Pick<ExitUnitEvidence, "key" | "kind" | "candidateAmounts" | "landed" | "benign" | "transient">
  >,
): string[] {
  return units
    .filter((u) => u.kind === "escrow" && !unitIsEmpty(u) && u.landed)
    .map((u) => u.key)
}
