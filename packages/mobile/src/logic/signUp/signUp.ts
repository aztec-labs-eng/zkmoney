import type { EngineFailure, LinkSplit, SignUpStep } from "@obsidion/mobile-engine/protocol"

/**
 * Where the app's sign-up stands, from Create an account on, until its account opens or the person
 * leaves it for another way in.
 */
export interface SignUp {
  /** A try runs: the page draws the @tag, the passkey sheet is up, or the page opens the account. */
  busy: boolean
  /**
   * The furthest step the page posted, over every try: the page goes on from a failed try's last
   * step, so from `opening` on the passkey exists and the next try reuses it.
   */
  reached?: SignUpStep
  /** The last try ended with the passkey sheet closed. */
  closed?: true
  /** The last try failed. */
  failure?: EngineFailure
  /** The id of the shown paylink the sign-up started from. */
  link?: string
  /** How that paylink pays for the @tag, as its claim sheet offered the sign-up. */
  linkOffer?: LinkSignUpOffer
  /** The split the paylink's claim commits to, as its claim sheet priced it. */
  split?: LinkSplit
  /** The split for a @tag the person picks instead, priced as a chosen name. */
  chosenSplit?: LinkSplit
}

/**
 * Step three of a sign-up from the paylink `id`: the new account's @tag, which the sheet claims the
 * paylink to on its own, and the split that claim commits to when the paylink pays for the account.
 */
export interface LinkReview {
  id: string
  tag: string
  split?: LinkSplit
  /** The claim runs on its own once the link opens, until it has run once. */
  autoClaim: boolean
}

/**
 * How a paylink pays for a sign-up's @tag: its golden ticket, which pays for any free tag the
 * person picks, the drawn tag's own price, or nothing, when the link is claimed after.
 */
export type LinkSignUpOffer = "ticket" | "paid" | "none"

/** Create an account was tapped, and nothing has run. */
export const OFFERED: SignUp = { busy: false }

const ORDER: readonly SignUpStep[] = [
  "waiting",
  "drawing",
  "creating",
  "opening",
  "proving",
  "claiming",
]

/** From `opening` on, the page holds the account until its tag is claimed. */
const opened = (step: SignUpStep | undefined) =>
  step !== undefined && ORDER.indexOf(step) >= ORDER.indexOf("opening")

/** The sign-up once the page posts `step`. The same object when nothing moved, so a screen can set it as it draws. */
export function reach(current: SignUp, step: SignUpStep | undefined): SignUp {
  if (!current.busy || !step) return current
  if (current.reached && ORDER.indexOf(current.reached) >= ORDER.indexOf(step)) return current
  return { ...current, reached: step }
}

/**
 * Whether the person may leave the sign-up for another way in. Not while a try runs, and not once
 * the page opened the account: the page holds that account until its tag is claimed, so it can't
 * log in to another one before then.
 */
export const closable = ({ busy, reached }: SignUp): boolean =>
  !busy && reached !== "proving" && reached !== "claiming"

/** A try asked: the last try's words go, and the step it reached and the paylink stay. */
export const trying = ({ reached, link, linkOffer, split, chosenSplit }: SignUp): SignUp => ({
  busy: true,
  ...(reached && { reached }),
  ...(link && { link }),
  ...(linkOffer && { linkOffer }),
  ...(split && { split }),
  ...(chosenSplit && { chosenSplit }),
})

/** Where a failed try leaves the sign-up. The page fails a closed passkey sheet as `aborted`. */
export function afterSignUp(
  { reached, link, linkOffer, split, chosenSplit }: SignUp,
  failure: EngineFailure,
): SignUp {
  const kept = {
    busy: false,
    ...(reached && { reached }),
    ...(link && { link }),
    ...(linkOffer && { linkOffer }),
    ...(split && { split }),
    ...(chosenSplit && { chosenSplit }),
  }
  return failure.code === "aborted" ? { ...kept, closed: true } : { ...kept, failure }
}

/** The sign-up's @tag can no longer change: a try runs, or the passkey exists, named for its tag. */
export const tagLocked = ({ busy, reached }: SignUp): boolean => busy || opened(reached)

/** The phone has saved the new account's passkey: the page opens the account, or claims its tag. */
export const passkeySaved = ({ reached }: SignUp): boolean => opened(reached)

/** What the welcome says once a try ended without an account. */
export type SignUpTrouble =
  | { kind: "closed" }
  /** The phone has no screen lock, so no passkey sheet came up. Nothing to report. */
  | { kind: "noScreenLock"; failure: EngineFailure }
  /** passkey-web refused the new passkey, in its own words. */
  | { kind: "refused"; failure: EngineFailure }
  /** The account wasn't created, and no passkey was saved for it. */
  | { kind: "failed"; failure: EngineFailure }
  /** The passkey is saved, but the account didn't finish. */
  | { kind: "saved"; failure: EngineFailure }

export function troubleOf(signUp: SignUp): SignUpTrouble | undefined {
  if (signUp.busy) return undefined
  if (signUp.closed) return { kind: "closed" }
  const { failure } = signUp
  if (!failure) return undefined
  if (failure.code === "passkey.noScreenLock") return { kind: "noScreenLock", failure }
  if (failure.refusal) return { kind: "refused", failure }
  return { kind: passkeySaved(signUp) ? "saved" : "failed", failure }
}
