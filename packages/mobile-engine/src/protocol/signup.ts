/** The sign-up before its passkey: the tag the claim server draws, or one the person picks. */

import type { EngineFailure } from "../protocol"
import type { EngineAmount } from "./activity"

/**
 * Where the sign-up stands. "landing": no tag drawn yet. "drawn": a drawn tag waits to be kept,
 * swapped for another draw, or replaced by one the person picks.
 */
export type SignupStep = "landing" | "drawn"

/** The first rule a typed tag breaks. */
export type TagRule =
  | "empty"
  | "tooLong"
  | "characters"
  | "edgeHyphen"
  | "innerUnderscore"
  | "doubleHyphen"

/**
 * What the claim server says of a tag. "reserved": someone else holds it or is claiming it.
 * "blocked": a name the wallet keeps back, which only a matching X handle can claim.
 * "blocked-reserved": both. "unknown": the server didn't answer in time.
 */
export type TagAvailability = "available" | "reserved" | "blocked" | "blocked-reserved" | "unknown"

/** The person's own tag, as they type it, and what the claim server says of it. */
export interface TagCheck {
  typed: string
  /** The tag the text names, without the @. Absent while it names none. */
  tag?: string
  /** The first rule the text breaks, while it names no tag. */
  breaks?: TagRule
  /** For `tag`, once `checking` is false. */
  availability: TagAvailability
  /** The page waits for the person to stop typing, then asks the claim server. */
  checking: boolean
}

/** The sign-up, from the landing until the passkey. */
export interface EngineSignup {
  step: SignupStep
  /** The claim server is drawing a tag, for Create Account or a shuffle. */
  drawing: boolean
  /** The tag the claim server drew, which is free. */
  drawnTag?: string
  /** The tag the passkey's account will claim: the drawn one kept, or one the person picked. */
  chosenTag?: { tag: string; paid: boolean }
  tagCheck: TagCheck
  /**
   * What the account is asked to deposit to activate, in the deposit token's base units: with a
   * drawn tag, and with one the person picked.
   */
  price: { drawn: EngineAmount; own: EngineAmount }
  /** Why the last draw failed. The next action clears it. */
  failure?: EngineFailure
}

/** One step of the sign-up. Each one refuses once an account has signed in on the page. */
export type SignupAction =
  /** Create Account: the claim server draws a tag. It waits for the wallet to start. */
  | { action: "start" }
  /** Draws another tag in place of the drawn one, and drops the one chosen. */
  | { action: "shuffle" }
  /** Chooses the drawn tag. */
  | { action: "keep" }
  /** Drops the drawn and the chosen tag, and stops a draw. */
  | { action: "startOver" }
  /** Sets the own tag's text, which the page checks with the claim server. */
  | { action: "checkTag"; tag: string }
  /** Chooses the own tag, once its check reads it available. */
  | { action: "chooseTag"; tag: string }

export interface SignupRequests {
  /** Its reply is null once the action is done: `EngineState.signup` shows where it ended. */
  signupAction: { params: SignupAction; result: null }
}
