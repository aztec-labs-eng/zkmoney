import type { EngineFailure, EngineReply, EngineSignIn } from "@obsidion/mobile-engine/protocol"
import type {
  RememberedAccount,
  RememberedPasskey,
  UnlockMethod,
  WalletAccount,
  WalletState,
} from "../engineClient/engineClient.ts"

/** Where the app's last sign-in stands, from the tap or the early ask on. */
export interface SignIn {
  /** It runs: the passkey sheet is up, or the page opens the account the passkey answered for. */
  busy: boolean
  /** When the running one was asked, in ms since the epoch. */
  since?: number
  /** The passkey the running one asked for, by its id: a remembered account's. Absent for any. */
  credentialId?: string
  /** The running one asked for the phone key of the account whose passkey `credentialId` names. */
  phoneKey?: true
  /** The last one ended with the passkey sheet closed. */
  closed?: true
  /** The last one failed. */
  failure?: EngineFailure
}

export const IDLE: SignIn = { busy: false }

/**
 * The passkeys a remembered account's log-in can ask for, the one that last logged in first. An
 * account whose passkeys the page has not named yet has that one alone.
 */
export function accountPasskeys(
  account: Pick<RememberedAccount, "credentialId" | "passkeys">,
): readonly RememberedPasskey[] {
  const { credentialId, passkeys = [] } = account
  const last = passkeys.find((one) => one.credentialId === credentialId) ?? { credentialId }
  return [last, ...passkeys.filter((one) => one.credentialId !== credentialId)]
}

/**
 * Where the phone knows `passkey` lives: its manager, and whether it is on a security key, as the
 * account's record says or the phone saw (`onSecurityKey`).
 */
export const passkeyHome = (
  { credentialId, manager, securityKey }: RememberedPasskey,
  onSecurityKey: readonly string[],
): Pick<RememberedPasskey, "manager" | "securityKey"> => ({
  ...(manager && { manager }),
  ...((securityKey || onSecurityKey.includes(credentialId)) && { securityKey: true as const }),
})

/** The remembered account whose passkey `credentialId` names. */
export const rememberedWith = <A extends Pick<RememberedAccount, "credentialId" | "passkeys">>(
  remembered: readonly A[],
  credentialId: string | undefined,
): A | undefined =>
  credentialId === undefined
    ? undefined
    : remembered.find((one) =>
        accountPasskeys(one).some((passkey) => passkey.credentialId === credentialId),
      )

/**
 * A sign-in asked at `now`, for the passkey `credentialId` names, else for any. With `phoneKey`, for
 * the phone key of that passkey's account.
 */
export const asking = (now: number, credentialId?: string, phoneKey?: true): SignIn => ({
  busy: true,
  since: now,
  ...(credentialId && { credentialId }),
  ...(credentialId && phoneKey && { phoneKey }),
})

/**
 * Where a sign-in's reply leaves the screen. No reply: the user closed the passkey sheet, or Face ID
 * for a phone key, which the person knows they closed. One the person cancelled at its @tag leaves
 * nothing to say.
 */
export function afterSignIn(
  reply: EngineReply<"signIn" | "phoneKeySignIn"> | undefined,
  phoneKey?: true,
): SignIn {
  if (!reply) return phoneKey ? IDLE : { busy: false, closed: true }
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
  reply: EngineReply<"signIn" | "phoneKeySignIn"> | undefined,
): SignIn => (current.since === asked.since ? afterSignIn(reply, asked.phoneKey) : current)

/** What decides whether Log in offers a remembered account's phone key. */
export interface PhoneKeys {
  /** How the phone checks its owner, when one is set up. */
  method: UnlockMethod | undefined
  /** Unlock with Face ID is on. */
  unlockOn: boolean
  /** The passkey ids of the accounts whose phone key the phone listed as ready. */
  ready: readonly string[]
  /** The passkey ids of the accounts whose phone key opened nothing since the last sign-in. */
  gone: readonly string[]
}

/**
 * How the phone checks its owner when Log in offers `account`'s phone key beside its passkeys, else
 * undefined: the sensor is ready, Unlock with Face ID is on, and the phone listed the account's key
 * as ready and it hasn't opened nothing since. Not for the account the phone kept while its Face ID
 * missed (`missed`): the welcome then points to Face ID or the passkey.
 */
export const phoneKeyOf = (
  { credentialId }: Pick<RememberedAccount, "credentialId">,
  { method, unlockOn, ready, gone }: PhoneKeys,
  missed: boolean,
): UnlockMethod["kind"] | undefined =>
  method?.ready &&
  unlockOn &&
  !missed &&
  ready.includes(credentialId) &&
  !gone.includes(credentialId)
    ? method.kind
    : undefined

/** The phone key's log-ins that end this way leave Log in to the account's passkeys. */
const PHONE_KEY_GONE: ReadonlySet<string> = new Set([
  "phoneKey.refused",
  "phoneKey.invalidated",
  "phoneKey.missing",
])

/**
 * Whether a phone key's log-in that ended with `reply` drops the key from Log in: the page
 * refused it, or the phone holds no key that opens. A closed check, a network out of reach or a
 * lockout leaves it to try again.
 */
export const phoneKeyGone = (reply: EngineReply<"phoneKeySignIn"> | undefined) =>
  !!reply && !reply.ok && PHONE_KEY_GONE.has(reply.failure.code)

/**
 * The tag the app answers the page's `needsTag` with by itself: a remembered account's, when the
 * sign-in asked for that account's passkey and the page has not refused the tag. So a person whose
 * passkey carries no @tag types it once, and the phone remembers it from then on.
 */
export function rememberedTag(
  entering: EngineSignIn | undefined,
  signIn: SignIn,
  remembered: readonly RememberedAccount[],
): string | undefined {
  if (entering?.step !== "needsTag" || entering.wrongTag !== undefined || !signIn.busy)
    return undefined
  return rememberedWith(remembered, signIn.credentialId)?.tag
}

/**
 * The @tag the app tells the phone has registered: the open account's, once the page has read its
 * balance and says it neither registers nor stopped registering, while the phone still marks it as
 * registering. Until then the way in offers that account alone, since only this phone's data opens
 * it. A registration that stopped never registers, so its account keeps the mark.
 */
export function registeredTag(
  account: WalletAccount | undefined,
  remembered: readonly RememberedAccount[],
): string | undefined {
  if (!account?.tag || account.registering || account.unregistered || !account.balance)
    return undefined
  const { tag } = account
  return remembered.some((one) => one.tag === tag && one.registering) ? tag : undefined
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

/** How long after Face ID or a fingerprint opened the kept account a lost page counts against it. */
export const OPENING_MS = 120_000

/** Pages lost in a row while the kept account opened, after which the app stops asking by itself. */
export const LOSSES_TO_STOP = 2

/**
 * The pages iOS or Android ended while the kept account opened: within `OPENING_MS` of the last
 * time Face ID or a fingerprint opened it. A page that runs out of memory on the account's first
 * sync ends the same way each time, so asking again by itself would only loop.
 */
export interface PageLosses {
  /** When Face ID or a fingerprint last opened the kept account, in ms since the epoch. */
  unlockedAt?: number
  count: number
}

export const NO_LOSSES: PageLosses = { count: 0 }

/** Face ID or a fingerprint let the app open the kept account at `now`. */
export const unlocked = (losses: PageLosses, now: number): PageLosses => ({
  ...losses,
  unlockedAt: now,
})

/**
 * The losses once the page posted `after` over `before`. A page that went within `OPENING_MS` of
 * the unlock counts, and one that lived past it clears the count. Any other post changes nothing.
 */
export function afterPost(
  losses: PageLosses,
  before: WalletState | undefined,
  after: WalletState | undefined,
  now: number,
): PageLosses {
  if (!before || after) return losses
  const { unlockedAt } = losses
  if (unlockedAt === undefined || now - unlockedAt >= OPENING_MS) {
    return losses.count === 0 ? losses : NO_LOSSES
  }
  return { count: losses.count + 1 }
}

/** The page went while the account opened too often in a row: the app asks only on a tap. */
export const stoppedAsking = ({ count }: PageLosses) => count >= LOSSES_TO_STOP
