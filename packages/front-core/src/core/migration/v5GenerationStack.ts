// The canonical (v5) generation's GenerationStack adapter. Live send delegates
// to the sdk token layer over DTOs; migration ops answer honestly for a live
// generation (nothing frozen to enumerate or exit). Constructed at app wiring
// with the live service instances and registered via registerGenerationStack.

import type {
  ExitBundleResult,
  FrozenNotesEnumeration,
  GenerationStack,
  LiveSendControl,
  LiveSendRequest,
  LiveSendResult,
} from "@obsidion/core/types"

/** Structural contracts of the sdk services the adapter delegates to. */
export interface V5SendDeps {
  /** TokenService.sendToken-shaped: adapter converts hex→address inside. */
  sendToken(
    recipientHex: string,
    amount: string,
    options: { operationId?: string; isCancelled?: () => boolean },
  ): Promise<{ txHash: { toString(): string } }>
  /** Current L2 block (node RPC) — the live chain's tip. */
  getBlockNumber(): Promise<number>
}

export function makeV5GenerationStack(deps: V5SendDeps): GenerationStack {
  return {
    rollupVersion: 5,

    // A live generation's "freeze point" is just its tip; nothing idles.
    async syncToFreeze(): Promise<number> {
      return deps.getBlockNumber()
    },

    // Canonical generation: nothing is frozen.
    async enumerateFrozenNotes(): Promise<FrozenNotesEnumeration> {
      return { noteCount: 0, totalAmount: "0" }
    },

    async buildExitProof(): Promise<ExitBundleResult> {
      throw new Error("v5 is the canonical generation — nothing to exit")
    },

    async liveSend(request: LiveSendRequest, control?: LiveSendControl): Promise<LiveSendResult> {
      const handle = await deps.sendToken(request.recipient, request.amount, {
        ...(request.operationId !== undefined ? { operationId: request.operationId } : {}),
        ...(control?.isCancelled !== undefined ? { isCancelled: control.isCancelled } : {}),
      })
      return { txHash: handle.txHash.toString() }
    },
  }
}
