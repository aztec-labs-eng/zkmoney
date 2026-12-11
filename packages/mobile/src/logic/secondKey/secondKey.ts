import type { EngineFailure, EngineSignUp, SignUpPasskey } from "@obsidion/mobile-engine/protocol"
import { fill } from "../fill/fill.ts"

/** The phone key the person picked at sign-up: being made, then on the account until Done. */
export interface PickedKey {
  /** The sign-up's passkey beside it, as the page rated it while it offered the phone key. */
  passkey?: SignUpPasskey
  /** The phone key went on the account. */
  added: boolean
}

/** What the sheet over the account being created shows. */
export type SecondKeyView =
  /**
   * The page waits for the person's second key, or makes the phone key they picked (`adding`).
   * `failure` says why the last phone key didn't go on.
   */
  | { kind: "choosing"; adding: boolean; passkey?: SignUpPasskey; failure?: EngineFailure }
  /** The phone key went on beside the passkey. */
  | { kind: "added"; passkey?: SignUpPasskey }

/**
 * The second key's sheet: the choice while the page waits at `choosing`, the phone key being made
 * from the person's pick until the account it went on opens, then the ready card, until Done.
 * None once the person went on without one.
 */
export function secondKeyView(
  signUp: EngineSignUp | undefined,
  picked: PickedKey | undefined,
  failure: EngineFailure | undefined,
  /** The page holds the signed-up account, once the sign-up ended. */
  opened = false,
): SecondKeyView | undefined {
  const passkey = picked ? picked.passkey : signUp?.passkey
  const rated = passkey && { passkey }
  // The ready card waits until the account opened, so only the tag's claim can still fail under it.
  const open = signUp ? signUp.step === "claiming" : opened
  if (picked?.added && open) return { kind: "added", ...rated }
  // The page may post its next step before its answer to the pick.
  if (picked) return { kind: "choosing", adding: true, ...rated }
  if (signUp?.step !== "choosing" && signUp?.step !== "adding") return undefined
  const adding = signUp.step === "adding"
  return { kind: "choosing", adding, ...rated, ...(failure && !adding && { failure }) }
}

/** The words for where a passkey lives. `manager` takes `{manager}`. */
export interface PlaceCopy {
  securityKey: string
  thisDevice: string
  manager: string
  synced: string
}

/** Where the sign-up's passkey lives, under its name on the ready card. */
export function passkeyPlace(passkey: SignUpPasskey | undefined, copy: PlaceCopy): string {
  if (passkey?.securityKey) return copy.securityKey
  if (passkey?.deviceBound) return copy.thisDevice
  return passkey?.manager ? fill(copy.manager, { manager: passkey.manager }) : copy.synced
}

/** The ready card's sentences. `named` takes `{manager}`. */
export interface ReadyCopy {
  named: string
  unnamed: string
  /** For a passkey that doesn't sync: on a security key, or on one device. */
  unsynced: string
}

/** The ready card's sentence, which says what opens the account once the person loses a key. */
export function readySentence(passkey: SignUpPasskey | undefined, copy: ReadyCopy): string {
  if (passkey?.securityKey || passkey?.deviceBound) return copy.unsynced
  return passkey?.manager ? fill(copy.named, { manager: passkey.manager }) : copy.unnamed
}
