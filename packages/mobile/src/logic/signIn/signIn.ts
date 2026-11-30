import type { EngineFailure, EngineReply, EngineSignIn } from "@obsidion/mobile-engine/protocol"
import type { RememberedAccount, WalletState } from "../engineClient/engineClient.ts"

/** Where the app's last sign-in stands, from the tap or the early ask on. */
export interface SignIn {
  /** It runs: the passkey sheet is up, or the page opens the account the passkey answered for. */
  busy: boolean
  /** When the running one was asked, in ms since the epoch. */
  since?: number
  /** The passkey the running one asked for, by its id: the remembered account's. Absent for any. */
  credentialId?: string
  /** The last one ended with the passkey sheet closed. */
  closed?: true
  /** The last one failed. */
  failure?: EngineFailure
}

export const IDLE: SignIn = { busy: false }

/** A sign-in asked at `now`, for the passkey `credentialId` names, else for any. */
export const asking = (now: number, credentialId?: string): SignIn => ({
  busy: true,
  since: now,
  ...(credentialId && { credentialId }),
})

/**
 * Where a sign-in's reply leaves the screen. No reply: the user closed the passkey sheet. One the
 * person cancelled at its @tag leaves nothing to say.
 */
export function afterSignIn(reply: EngineReply<"signIn"> | undefined): SignIn {
  if (!reply) return { busy: false, closed: true }
  if (reply.ok || reply.failure.code === "aborted") return IDLE
  return { busy: false, failure: reply.failure }
}

/**
 * Where a sign-in's reply leaves the screen once it lands: only the sign-in it answers moves, since
 * a cancel at the @tag or a later sign-in may own the screen by then.
 */
export const settle = (
  current: SignIn,
  asked: SignIn,
  reply: EngineReply<"signIn"> | undefined,
): SignIn => (current.since === asked.since ? afterSignIn(reply) : current)

/**
 * The tag the app answers the page's `needsTag` with by itself: the remembered one, when the
 * sign-in asked for the remembered account's passkey and the page has not refused it. So a person
 * whose passkey carries no @tag types it once, and the phone remembers it from then on.
 */
export function rememberedTag(
  entering: EngineSignIn | undefined,
  signIn: SignIn,
  remembered: RememberedAccount | undefined,
): string | undefined {
  if (entering?.step !== "needsTag" || entering.wrongTag !== undefined || !remembered)
    return undefined
  return signIn.busy && signIn.credentialId === remembered.credentialId ? remembered.tag : undefined
}

/** The app asked for a passkey since the last sign-out, so the sign-in page stays. */
export const asked = ({ busy, closed, failure }: SignIn) => busy || !!closed || !!failure

/**
 * The kept account's turn on a page: `due` until the page can take it, `opening` while the phone
 * hands its key to the page, then `over`. A page iOS or Android replaced makes it `due` again.
 */
export type KeptTurn = "due" | "opening" | "over"

/**
 * Whether the app hands the account the phone kept to the page now: its turn is due, and the page
 * has posted a state that holds no account and runs no sign-in, with no passkey sheet up.
 */
export const keptDue = (turn: KeptTurn, state: WalletState | undefined, signIn: SignIn) =>
  turn === "due" && !!state && !state.account && !state.signIn && !signIn.busy
