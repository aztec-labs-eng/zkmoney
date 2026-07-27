// The frozen (v4) generation's GenerationStack adapter — the only implementation
// of the seam. It answers the migration ops: sync to the freeze block, enumerate
// the locked notes, build the escape-door exit proof.
//
// Deps are injected as structural contracts so this file stays version-agnostic
// and free of @aztec/* types — the real deps are built mobile-side from the v4
// snapshot (sdk-mobile-v4) and the exit proof is mapped to the ExitBundleResult
// DTO there. The factory's fail-closed wrap validates buildExitProof output, so
// the adapter returns it raw.

import type {
  ExitBundleRequest,
  ExitBundleResult,
  FrozenNotesEnumeration,
  GenerationStack,
} from "@obsidion/core/types"

/** Structural contracts of the v4-snapshot services the adapter delegates to. */
export interface V4StackDeps {
  /** Frozen chain tip = freeze block (no new blocks after demotion). */
  getBlockNumber(): Promise<number>
  /** Sync the frozen PXE up to `block`; optional (some stores self-sync). */
  syncToBlock?(block: number): Promise<void>
  /** Frozen notes the acting account still holds, as the aggregate DTO. */
  enumerateFrozenNotes(): Promise<FrozenNotesEnumeration>
  /** Exit proof + TEE co-signature, already mapped to the wire DTO. */
  buildExitProof(request: ExitBundleRequest): Promise<ExitBundleResult>
  /** Rollup version override; defaults to 4. */
  rollupVersion?: number
}

export function makeV4GenerationStack(deps: V4StackDeps): GenerationStack {
  return {
    rollupVersion: deps.rollupVersion ?? 4,

    async syncToFreeze(): Promise<number> {
      const tip = await deps.getBlockNumber()
      await deps.syncToBlock?.(tip)
      return tip
    },

    enumerateFrozenNotes(): Promise<FrozenNotesEnumeration> {
      return deps.enumerateFrozenNotes()
    },

    buildExitProof(request: ExitBundleRequest): Promise<ExitBundleResult> {
      return deps.buildExitProof(request)
    },
  }
}
