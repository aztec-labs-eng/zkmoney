import type { EngineFailure, SignUpStep } from "@obsidion/mobile-engine/protocol"

/**
 * Where the app's sign-up stands, from Create an account on, until its account opens or the person
 * leaves it for another way in.
 */
export interface SignUp {
  /** A try runs: the page draws the @tag, the passkey sheet is up, or the page opens the account. */
  busy: boolean
  /**
   * The furthest step the page posted, over every try: the page goes on from a failed try's last
   * step, so from `choosing` on the passkey exists and the next try reuses it.
   */
  reached?: SignUpStep
  /** The last try ended with the passkey sheet closed. */
  closed?: true
  /** The last try failed. */
  failure?: EngineFailure
}

/** Create an account was tapped, and nothing has run. */
export const OFFERED: SignUp = { busy: false }

const ORDER: readonly SignUpStep[] = [
  "waiting",
  "drawing",
  "creating",
  "choosing",
  "adding",
  "opening",
  "claiming",
]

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
export const closable = ({ busy, reached }: SignUp): boolean => !busy && reached !== "claiming"

/**
 * The phone has saved the new account's passkey: the page offers a second key beside it, opens the
 * account, or claims its tag.
 */
export const passkeySaved = ({ reached }: SignUp): boolean =>
  !!reached && ORDER.indexOf(reached) > ORDER.indexOf("creating")

/** A try asked: the last try's words go, and the step it reached stays. */
export const trying = ({ reached }: SignUp): SignUp => ({ busy: true, ...(reached && { reached }) })

/** Where a failed try leaves the sign-up. The page fails a closed passkey sheet as `aborted`. */
export function afterSignUp({ reached }: SignUp, failure: EngineFailure): SignUp {
  const kept = { busy: false, ...(reached && { reached }) }
  return failure.code === "aborted" ? { ...kept, closed: true } : { ...kept, failure }
}

/** What the welcome says once a try ended without an account. */
export type SignUpTrouble =
  | { kind: "closed" }
  /** The phone has no screen lock, so no passkey sheet came up. Nothing to report. */
  | { kind: "noScreenLock"; failure: EngineFailure }
  /** iOS has not verified the passkey domain for the app, so no passkey sheet came up. */
  | { kind: "unverified"; failure: EngineFailure }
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
  if (failure.code === "passkey.unverified") return { kind: "unverified", failure }
  if (failure.refusal) return { kind: "refused", failure }
  return { kind: passkeySaved(signUp) ? "saved" : "failed", failure }
}
