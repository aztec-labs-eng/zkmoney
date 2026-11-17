import type { EngineFailure, EngineReply } from "@obsidion/mobile-engine/protocol"

export interface SignIn {
  busy: boolean
  failure?: EngineFailure
}

export const IDLE: SignIn = { busy: false }

/** Where a sign-in's reply leaves the screen. No reply: the user dismissed the passkey sheet. */
export function afterSignIn(reply: EngineReply<"signIn"> | undefined): SignIn {
  return !reply || reply.ok ? IDLE : { busy: false, failure: reply.failure }
}
