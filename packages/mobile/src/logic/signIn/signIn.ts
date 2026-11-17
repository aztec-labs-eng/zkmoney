import type { EngineFailure, EngineReply } from "@obsidion/mobile-engine/protocol"

export interface SignIn {
  busy: boolean
  failure?: EngineFailure
  /** The account is on a retired rollup: the web wallet upgrades it, and the app opened none. */
  retired?: true
}

export const IDLE: SignIn = { busy: false }

/** Where a sign-in's reply leaves the screen. No reply: the user dismissed the passkey sheet. */
export function afterSignIn(reply: EngineReply<"signIn"> | undefined): SignIn {
  if (!reply) return IDLE
  if (!reply.ok) return { busy: false, failure: reply.failure }
  return "retired" in reply.value ? { busy: false, retired: true } : IDLE
}
