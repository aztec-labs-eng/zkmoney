import type {
  BackupPlace,
  EngineFailure,
  EngineSignUp,
  SecondKeyOffer,
  SignUpPasskey,
} from "@obsidion/mobile-engine/protocol"
import { fill } from "../fill/fill.ts"

/** The second key the person picked at sign-up: being added, then on the account until Done. */
export interface PickedKey {
  /** The sign-up's passkey beside it, as the page rated it while it offered a second key. */
  passkey?: SignUpPasskey
  /** Where the picked backup passkey goes. None for the phone key. */
  where?: BackupPlace
  /** The backup passkey, as the page rated it once it went on. */
  backup?: SignUpPasskey
  /** The second key went on the account. */
  added: boolean
}

/** The second keys the sheet offers beside the passkey. */
export interface SecondKeyOptions {
  phoneKey: boolean
  /** Where this phone can create a backup passkey. Empty offers none. */
  places: readonly BackupPlace[]
}

/** What the sheet over the account being created shows. */
export type SecondKeyView =
  /**
   * The page waits for the person's second key, or adds the one they picked (`adding`, at
   * `where` for a backup passkey). `failure` says why the last one didn't go on.
   */
  | ({
      kind: "choosing"
      adding: boolean
      where?: BackupPlace
      passkey?: SignUpPasskey
      failure?: EngineFailure
    } & SecondKeyOptions)
  /** The second key went on beside the passkey: `backup` when it is a backup passkey. */
  | { kind: "added"; passkey?: SignUpPasskey; backup?: SignUpPasskey }

/** What `signUp` offers: the phone key when the phone can make one, and a backup passkey's places. */
export function secondKeyOffer(
  phoneKey: boolean,
  places: readonly BackupPlace[],
): { secondKey: SecondKeyOffer } | null {
  const offer: SecondKeyOffer = {
    ...(phoneKey && { phoneKey: true }),
    ...(places.length > 0 && { backupPasskey: true }),
  }
  return offer.phoneKey || offer.backupPasskey ? { secondKey: offer } : null
}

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
  /** Where this phone can create a backup passkey. */
  places: readonly BackupPlace[] = [],
): SecondKeyView | undefined {
  const passkey = picked ? picked.passkey : signUp?.passkey
  const rated = passkey && { passkey }
  // The ready card waits until the account opened, so only the tag's claim can still fail under it.
  const open = signUp ? signUp.step === "claiming" || signUp.step === "proving" : opened
  if (picked?.added && open)
    return { kind: "added", ...rated, ...(picked.backup && { backup: picked.backup }) }
  // The page may post its next step before its answer to the pick, so a picked phone key stays.
  const options = { phoneKey: (!!picked && !picked.where) || signUp?.phoneKey === true, places }
  if (picked)
    return {
      kind: "choosing",
      adding: true,
      ...options,
      ...(picked.where && { where: picked.where }),
      ...rated,
    }
  if (signUp?.step !== "choosing" && signUp?.step !== "adding") return undefined
  const adding = signUp.step === "adding"
  return { kind: "choosing", adding, ...options, ...rated, ...(failure && !adding && { failure }) }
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
