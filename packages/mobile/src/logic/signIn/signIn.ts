import type { EngineFailure, EngineReply, EngineSignIn } from "@obsidion/mobile-engine/protocol"
import type {
  RememberedAccount,
  RememberedPasskey,
  WalletAccount,
  WalletState,
} from "../engineClient/engineClient.ts"

/** Where the app's last sign-in stands, from the tap or the early ask on. */
export interface SignIn {
  /** It runs: the passkey sheet is up, or the page opens the account the passkey answered for. */
  busy: boolean
  /** When the running one was asked, in ms since the epoch. */
  since?: number
  /**
   * The last used passkey of the remembered account whose passkeys the running one asked for, by
   * its id. Absent for any.
   */
  credentialId?: string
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
 * A sign-in asked at `now`, for the passkeys of the remembered account whose last used one
 * `credentialId` names, else for any.
 */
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
