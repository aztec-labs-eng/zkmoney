import type { EngineFailure, EngineReply } from "@obsidion/mobile-engine/protocol"

/** Where a sign-out stands. */
export interface SignOut {
  /**
   * The account is on its way out. The page reloads after it answers, and its last state shows
   * the account until the new page posts one.
   */
  leaving: boolean
  /** The page could not be asked, so the account stays signed in. */
  failure?: EngineFailure
  /** The page signed the account out and could not delete its data. */
  dataStayed?: EngineFailure
}

export const SIGNED_IN: SignOut = { leaving: false }

export function afterSignOut(reply: EngineReply<"signOut">): SignOut {
  if (reply.ok) return { leaving: true }
  // The app's own answer for a page it could not reach. The page never gives this code here.
  if (reply.failure.code === "wallet.notReady") return { leaving: false, failure: reply.failure }
  return { leaving: true, dataStayed: reply.failure }
}
