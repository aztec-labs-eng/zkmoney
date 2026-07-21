// GenerationStack — the version-agnostic contract between the app and any
// rollup generation's Aztec stack. One adapter per generation implements it;
// getGenerationStack(version) is the app's only version branch. Everything
// crosses this boundary as DTOs/hex strings — no @aztec/* types — because the
// adapters are built against different, mutually-incompatible Aztec versions.
//
// Migration ops are required; live-send is optional and canonical-only —
// frozen generations never serve live transactions.

import type { ExitBundleRequest, ExitBundleResult } from "./exitBundle.js"

/** Live send input — pure data. */
export interface LiveSendRequest {
  /** Recipient L2 address, hex string. */
  recipient: string
  /** Human-readable amount; the adapter's token layer parses it. */
  amount: string
  operationId?: string
}

/** Live send output — all the app boundary consumes post-dispatch. */
export interface LiveSendResult {
  /** Transaction hash, hex string. Lifecycle tracking is store-driven. */
  txHash: string
}

/** Cross-boundary control surface — plain callbacks only. */
export interface LiveSendControl {
  /** Pre-dispatch cancel gate. */
  isCancelled?: () => boolean
}

/**
 * What a frozen generation still holds for the acting account. Mirrors the
 * exit-runner NotesEnumerated wire shape (count + total), not per-note detail —
 * the host only ever acts on the aggregate.
 */
export interface FrozenNotesEnumeration {
  noteCount: number
  /** Total exitable amount, decimal string. */
  totalAmount: string
}

/**
 * One rollup generation's stack, driven through DTOs only.
 *
 * The frozen-generation adapter is old, pinned code: the host validates every
 * result fail-closed (front-core exitBundleCodec) and never takes recipient or
 * portal addresses from adapter output — those come from host-held state.
 */
export interface GenerationStack {
  /** On-chain rollup version this stack is pinned to. */
  readonly rollupVersion: number

  /**
   * Sync this generation's PXE to its freeze point and keep it queryable.
   * The adapter discovers the anchor itself — a frozen chain's tip IS its
   * freeze block (no new blocks after demotion), so the adapter reads its own
   * node's latest block rather than taking one from the host. Returns the
   * block it landed on. Idempotent.
   */
  syncToFreeze(): Promise<number>

  /** Enumerate the frozen notes this generation still holds for the account. */
  enumerateFrozenNotes(): Promise<FrozenNotesEnumeration>

  /**
   * Build the escape-door exit proof + TEE co-signature for the frozen notes.
   * Read-only against L1; returns calldata material only — submission is the
   * host's job (MigrationService.emitExitL1Operation, then a relayer).
   */
  buildExitProof(request: ExitBundleRequest): Promise<ExitBundleResult>

  /**
   * Live token send — canonical generation only; frozen adapters omit it. The
   * adapter owns hex→address conversion, fee wiring, and the account-derived
   * spend-metadata resolver internally.
   */
  liveSend?(request: LiveSendRequest, control?: LiveSendControl): Promise<LiveSendResult>
}
