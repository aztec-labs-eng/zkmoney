import type { EngineFailure, EngineReply, EngineState } from "@obsidion/mobile-engine/protocol"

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

/**
 * The launch's one ask for the remembered account's passkey without a tap. It waits for the page's
 * first state, which names the network, and asks only if no account is open then. A sign-in or that
 * first state spends it, so a later sign-out, or a page iOS ended, never asks by itself.
 */
export function earlyAsk({
  spent,
  remembered,
  prompt,
  state,
}: {
  spent: boolean
  /** The phone remembers an account. */
  remembered: boolean
  /** The build asks for a passkey, rather than signing in with a recorded answer. */
  prompt: boolean
  state: EngineState | undefined
}): "wait" | "ask" | "no" {
  if (spent || !remembered || !prompt) return "no"
  if (!state) return "wait"
  return state.account ? "no" : "ask"
}

/** Where a sign-in's reply leaves the screen. No reply: the user closed the passkey sheet. */
export function afterSignIn(reply: EngineReply<"signIn"> | undefined): SignIn {
  if (!reply) return { busy: false, closed: true }
  return reply.ok ? IDLE : { busy: false, failure: reply.failure }
}
