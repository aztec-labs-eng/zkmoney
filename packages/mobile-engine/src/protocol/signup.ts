/** The sign-up: the tag the claim server draws or one the person picks, then the passkey's account. */

import type { EngineFailure } from "../protocol"
import type { EngineAmount } from "./activity"

/**
 * Where the sign-up stands. "landing": no tag drawn yet. "drawn": a drawn tag waits to be kept,
 * swapped for another draw, or replaced by one the person picks. "created": the account of the
 * sign-up's passkey is open on the page, and has not claimed the chosen tag yet.
 */
export type SignupStep = "landing" | "drawn" | "created"

/** What the sign-up waits on while its spinner shows. */
export type SignupStage =
  /** iOS's sheet creates the passkey. */
  | "passkey"
  /** iOS's sheet reads the new passkey's PRF, which its creation gave none of. */
  | "confirming"
  /** The page builds the passkey's account. */
  | "account"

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

/** The sign-up, from the landing until its account claims the tag. */
export interface EngineSignup {
  step: SignupStep
  /** Set while the passkey or its account is made. */
  stage?: SignupStage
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

/** One step of the sign-up. Each one refuses once an account is open on the page. */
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
  /**
   * Opens the account of the passkey `createPasskey` made for the chosen tag. A failure keeps the
   * passkey, for another try.
   */
  | { action: "create" }

export interface SignupRequests {
  /** Its reply is null once the action is done: `EngineState.signup` shows where it ended. */
  signupAction: { params: SignupAction; result: null }
}
