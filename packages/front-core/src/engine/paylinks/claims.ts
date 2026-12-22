import type { ErrorCode } from "@obsidion/core/errors"
import {
  isPaylinkWindowNotOpenRevert,
  isPaylinkWindowRevert,
} from "../../core/services/paylink/refundRevert"
import { memoryStore } from "../store/store"

export interface LinkFunding {
  fragment: string
  state: "checking" | "review"
  amount?: bigint
}

export interface ClaimsState {
  running: ReadonlySet<string>
  reasons: ReadonlyMap<string, ErrorCode>
  declined: ReadonlySet<string>
  requested: string | null
  funding: LinkFunding | null
}

export function createClaims() {
  const state = memoryStore<ClaimsState>({
    running: new Set(),
    reasons: new Map(),
    declined: new Set(),
    requested: null,
    funding: null,
  })
  const set = (patch: Partial<ClaimsState>) => state.set({ ...state.get(), ...patch })
  return {
    state: state.readonly,
    start(fragment: string) {
      const reasons = new Map(state.get().reasons)
      reasons.delete(fragment)
      const declined = new Set(state.get().declined)
      declined.delete(fragment)
      set({ running: new Set(state.get().running).add(fragment), reasons, declined })
    },
    end(fragment: string) {
      const running = new Set(state.get().running)
      running.delete(fragment)
      set({ running })
    },
    failed(fragment: string, reason: ErrorCode) {
      set({ reasons: new Map(state.get().reasons).set(fragment, reason) })
    },
    decline(fragment: string) {
      set({ declined: new Set(state.get().declined).add(fragment) })
    },
    request(fragment: string | null) {
      if (state.get().requested !== fragment) set({ requested: fragment })
    },
    fund(next: LinkFunding | null) {
      const { funding } = state.get()
      if (
        funding?.fragment === next?.fragment &&
        funding?.state === next?.state &&
        funding?.amount === next?.amount
      )
        return
      set({ funding: next })
    },
  }
}

export type Claims = ReturnType<typeof createClaims>

export type PaylinkWindowRevert = "notOpen" | "closed"

export function paylinkWindowRevert(error: unknown): PaylinkWindowRevert | undefined {
  if (isPaylinkWindowNotOpenRevert(error)) return "notOpen"
  if (isPaylinkWindowRevert(error)) return "closed"
}
