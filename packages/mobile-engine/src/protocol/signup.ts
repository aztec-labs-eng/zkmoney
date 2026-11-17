/**
 * The sign-up: the tag the claim server draws or one the person picks, then the passkey's account,
 * which claims the tag.
 */

import type { EngineFailure } from "../protocol"
import type { EngineAmount } from "./activity"

/**
 * Where the sign-up stands. "landing": no tag drawn yet. "drawn": a drawn tag waits to be kept,
 * swapped for another draw, or replaced by one the person picks. "created": the account of the
 * sign-up's passkey is open on the page, and has not claimed the chosen tag yet. "claimed": the
 * claim server reserved the tag for the account, whose deposit registers it. "registered": the tag
 * is the account's on Ethereum.
 */
export type SignupStep = "landing" | "drawn" | "created" | "claimed" | "registered"

/** What the sign-up waits on while its spinner shows. */
export type SignupStage =
  /** iOS's sheet creates the passkey. */
  | "passkey"
  /** iOS's sheet reads the new passkey's PRF, which its creation gave none of. */
  | "confirming"
  /** The page builds the passkey's account. */
  | "account"
  /** The claim server reserves the tag for the account. */
  | "reserving"
  /** The page sets up the registration: the address its deposit goes to. */
  | "settingUp"

/**
 * Why the account could not open or claim the tag, which says what the person can do next.
 * "tagTaken": someone else holds the tag, so the person signs out and starts over with another tag
 * and a passkey named after it. "alreadyClaimed": the passkey's account owns a tag already, so the
 * person signs out and signs in with the passkey. "passkeyMismatch": the passkey names another tag
 * than the chosen one, so the person creates one for it. "claimFailed": any other failure of the
 * claim, which the "claim" action tries again.
 */
export type SignupRefusal = "tagTaken" | "alreadyClaimed" | "passkeyMismatch" | "claimFailed"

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
  /** Why the last draw, account or claim failed. The next action clears it. */
  failure?: EngineFailure
  /** What the last account or claim failure leaves the person to do. The next action clears it. */
  refusal?: SignupRefusal
  /**
   * The sign-up an earlier launch left may have made a passkey, and filed no claim with it. Another
   * passkey opens another account, and the earlier one may stay in the person's passwords.
   */
  unsaved?: true
}

/** One step of the sign-up. Each one but "claim" refuses once an account is open on the page. */
export type SignupAction =
  /** Create Account: the claim server draws a tag. It waits for the wallet to start. */
  | { action: "start" }
  /** Draws another tag in place of the drawn one, and drops the one chosen. */
  | { action: "shuffle" }
  /** Chooses the drawn tag. */
  | { action: "keep" }
  /** Drops the drawn and the chosen tag, and what the page kept of them, and stops a draw. */
  | { action: "startOver" }
  /** Sets the own tag's text, which the page checks with the claim server. */
  | { action: "checkTag"; tag: string }
  /** Chooses the own tag, once its check reads it available. */
  | { action: "chooseTag"; tag: string }
  /**
   * Opens the account of the passkey `createPasskey` made for the chosen tag, which then claims the
   * tag. A failure to open keeps the passkey, for another try.
   */
  | { action: "create" }
  /** Claims the chosen tag again for the account "create" opened, after its claim failed. */
  | { action: "claim" }

export interface SignupRequests {
  /** Its reply is null once the action is done: `EngineState.signup` shows where it ended. */
  signupAction: { params: SignupAction; result: null }
}
