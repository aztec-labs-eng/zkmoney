import type { EngineFailure, EngineReply } from "@obsidion/mobile-engine/protocol"

/** Where the app's last sign-in stands, from the tap or the early ask on. */
export interface SignIn {
  /** It runs: the passkey sheet is up, or the page opens the account the passkey answered for. */
  busy: boolean
  /** When the running one was asked, in ms since the epoch. */
  since?: number
  /** The last one ended with the passkey sheet closed. */
  closed?: true
  /** The last one failed. */
  failure?: EngineFailure
}

export const IDLE: SignIn = { busy: false }

/** A sign-in asked at `now`. */
export const asking = (now: number): SignIn => ({ busy: true, since: now })

/** Where a sign-in's reply leaves the screen. No reply: the user closed the passkey sheet. */
export function afterSignIn(reply: EngineReply<"signIn"> | undefined): SignIn {
  if (!reply) return { busy: false, closed: true }
  return reply.ok ? IDLE : { busy: false, failure: reply.failure }
}

/** The app asked for a passkey since the last sign-out, so the sign-in page stays. */
export const asked = ({ busy, closed, failure }: SignIn) => busy || !!closed || !!failure
