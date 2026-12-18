import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import type { RememberedAccount, UnlockMethod } from "../engineClient/engineClient.ts"
import type { SignIn } from "../signIn/signIn.ts"
import {
  closable,
  passkeySaved,
  troubleOf,
  type SignUp,
  type SignUpTrouble,
} from "../signUp/signUp.ts"
import type { WayIn } from "../wayIn/wayIn.ts"

/**
 * Why Face ID or a fingerprint didn't open the account the phone kept, by how the phone checks its
 * owner: the check ended with no answer, as when the person closed it, which Welcome back offers
 * again, the phone's faces or fingers changed, so the passkey keeps the account once more, or the
 * phone ended the page while the account opened too often in a row (`stoppedAsking`), so the
 * account opens by its passkey next.
 */
export interface KeptMissed {
  kind: "cancelled" | "invalidated" | "stopped"
  method: UnlockMethod["kind"]
}

/** What the way in's notice says on Accounts and Wallet, under Receive and Send. */
export type WalletNotice =
  /** The wallet boots. `confirmed` once the passkey has answered and waits for it, never for a kept key. */
  | { kind: "starting"; confirmed: boolean }
  /** The boot could not reach the network, and tries again by itself. */
  | { kind: "offline" }
  /** The boot failed another way, and tries again by itself. */
  | { kind: "retrying"; failure: EngineFailure }
  /** The phone saved a new account's passkey, and the page opens the account. */
  | { kind: "creating" }
  /** The page looks for the passkey's account. `slow` past the time it should take. */
  | { kind: "finding"; elapsedMs: number; slow: boolean }
  /** The page deletes another account's data from this phone first. `kept` when no passkey answered. */
  | { kind: "clearing"; kept?: true }
  | { kind: "opening"; kept?: true }
  /** The first balance read, with how long it has run once it is a long first sync. */
  | { kind: "syncing"; elapsedMs?: number }

/** A boot in trouble, which the welcome tells under its buttons as Wallet's notice does. */
export type BootTrouble = Extract<WalletNotice, { kind: "offline" | "retrying" }>

/** The app's own sheet over the welcome, for a way in that waits on the person. */
export type WalletSheet =
  /** The passkey opens no wallet. */
  | { kind: "noWallet"; tag?: string; failure: EngineFailure }
  /**
   * The passkey's account is still on the previous version of zk.money: the person logs in on the
   * web wallet at `webWallet`, which upgrades it, then logs in here again.
   */
  | { kind: "notUpgraded"; webWallet: string }
  /** The phone has no zk.money passkey to offer. Only Android says so. */
  | { kind: "noPasskey" }
  /**
   * The passkey carries no @tag, so the person types the account's. `wrongTag` is the last they
   * typed, which is not the account's.
   */
  | { kind: "needsTag"; wrongTag?: string }

/** What the welcome has asked the phone for, or is about to ask by itself: its button spins. */
export type Asking =
  /** Face ID, Touch ID or a fingerprint, for the account the phone kept. */
  | { kind: "unlock"; method: UnlockMethod["kind"] }
  /** A remembered account's passkey. */
  | { kind: "account"; tag: string }
  /** A remembered account's phone key, behind Face ID or a fingerprint. */
  | { kind: "phoneKey"; tag: string }
  /** Any passkey of the domain, on this phone or another device. */
  | { kind: "anyPasskey" }
  /** A new account's, until the phone has saved its passkey. */
  | { kind: "signUp" }

/** Which welcome the accounts the phone remembers get. */
export type WelcomeView =
  /**
   * The phone remembers no account, or the person chose another one on Welcome back, which `back`
   * leads to again: create an account, or log in with any passkey. `held` once a sign-up failed
   * after the page opened its account, which the page holds until its @tag is claimed: only Create
   * an account goes on, from there.
   */
  | { kind: "firstRun"; back?: true; held?: true }
  /**
   * The one account the phone offers: log in as it, or use another account. `unlock` after Face
   * ID or a fingerprint didn't open it. `registering` when it is a new account whose @tag still
   * registers, which the welcome offers alone and never forgets: until its @tag registers only this
   * phone's data opens it, and opening another account would delete that data.
   */
  | { kind: "welcomeBack"; tag: string; registering?: true; unlock?: KeptMissed }
  /**
   * Two or more accounts the phone remembers, by @tag, the last used first: open one, remove one,
   * use another passkey, or create an account. `unlock` after Face ID or a fingerprint didn't open
   * the first, the account the phone kept.
   */
  | { kind: "accounts"; tags: readonly string[]; unlock?: KeptMissed }

/**
 * The welcome screen, which stands in for the shell while nobody is signed in, until the passkey or
 * Face ID answers.
 */
export type Welcome = WelcomeView & {
  /**
   * The welcome takes taps: the page has named its network, or the app asks the phone already.
   * Until then, as while a sign-out deletes an account's data, it says nothing under its buttons and
   * takes no tap, and at launch it shows the launch screen's brand tile alone.
   */
  ready: boolean
  asking?: Asking
  /** The last try ended with the passkey sheet closed. */
  closed: boolean
  /** Why the last sign-in failed, when no sheet over the welcome says it. */
  failure?: EngineFailure
  /** Why the last sign-up failed. */
  signUp?: Exclude<SignUpTrouble, { kind: "closed" }>
  trouble?: BootTrouble
}

/** Wallet as P3 draws it once the passkey or Face ID answered, or the welcome before then. */
export interface WalletFirst {
  /** The account button's face: the last used @tag's avatar, or the brand tile on a first run. */
  mark: { kind: "avatar"; tag: string } | { kind: "tile" }
  notice?: WalletNotice
  sheet?: WalletSheet
  /** Receive opens once the account does. */
  receive: boolean
  /** Send waits for the balance. */
  send: boolean
  /** The welcome, in the shell's place. */
  welcome?: Welcome
}

/** What the app holds the way in on, beside the way in itself. */
export interface Hold {
  /** The page has posted its first state, which names its network, and no sign-out deletes data. */
  posted: boolean
  asking?: Asking
  /** The app answers the page's ask for the @tag with the remembered account's. */
  answering?: boolean
  unlock?: KeptMissed
  signUp?: SignUp
  /** The person chose another account on a one-account Welcome back. */
  elsewhere?: boolean
}

/**
 * What the welcome asks the phone for: the sign-up until the phone saved its passkey, the passkey
 * the running sign-in asked for, the account the phone kept, which Face ID or a fingerprint opens
 * (`unlocking`), or the last account's passkey, which the launch is about to ask by itself
 * (`askingSoon`).
 */
export function askingOf(
  signIn: SignIn,
  signUp: SignUp | undefined,
  remembered: readonly Pick<RememberedAccount, "tag" | "credentialId">[],
  unlocking: UnlockMethod["kind"] | undefined,
  askingSoon: boolean,
): Asking | undefined {
  if (signUp?.busy) return { kind: "signUp" }
  if (signIn.busy) {
    const asked = remembered.find(({ credentialId }) => credentialId === signIn.credentialId)
    if (!signIn.credentialId || !asked) return { kind: "anyPasskey" }
    return { kind: signIn.phoneKey ? "phoneKey" : "account", tag: asked.tag }
  }
  if (unlocking) return { kind: "unlock", method: unlocking }
  const last = remembered[0]
  return askingSoon && last ? { kind: "account", tag: last.tag } : undefined
}

/**
 * What the app shows on the way in, from where the way in stands and the accounts the phone
 * remembers. Until the passkey or Face ID answers, the welcome stands in for the shell, and its
 * button spins while the app asks the phone. Once the passkey has answered, the shell draws on
 * Accounts, whose notice says where the way in stands. A passkey that opens no wallet, an account
 * still on the previous version, Android's missing passkey and a passkey that carries no @tag rise
 * as sheets over the welcome, which holds until the account is known. The app answers the @tag
 * itself with the remembered account's, and then the shell draws.
 */
export function walletFirst(
  way: WayIn,
  remembered: readonly Pick<RememberedAccount, "tag" | "registering">[],
  { posted, asking, answering, unlock, signUp, elsewhere = false }: Hold,
): WalletFirst {
  const last = remembered[0]?.tag
  const page = {
    mark: last ? ({ kind: "avatar", tag: last } as const) : ({ kind: "tile" } as const),
    receive: way.account === "done",
    send: way.stage === "done",
  }
  if (way.stage === "done") return page
  if (way.stage === "balance") {
    return { ...page, notice: { kind: "syncing", ...(way.slow && { elapsedMs: way.elapsedMs }) } }
  }
  const trouble: BootTrouble | undefined =
    way.boot === "offline"
      ? { kind: "offline" }
      : way.boot === "retrying" && way.bootFailure
      ? { kind: "retrying", failure: way.bootFailure }
      : undefined
  switch (way.account) {
    case "finding":
      return { ...page, notice: { kind: "finding", elapsedMs: way.elapsedMs ?? 0, slow: way.slow } }
    case "clearing":
    case "opening":
      return { ...page, notice: { kind: way.account, ...(way.kept && { kept: true }) } }
    case "waiting":
      return { ...page, notice: trouble ?? { kind: "starting", confirmed: !way.kept } }
    case "needsTag":
      if (answering) return { ...page, notice: { kind: "opening" } }
  }
  if (signUp?.busy && passkeySaved(signUp)) return { ...page, notice: { kind: "creating" } }
  const sheet: WalletSheet | undefined =
    way.account === "needsTag"
      ? { kind: "needsTag", ...(way.wrongTag !== undefined && { wrongTag: way.wrongTag }) }
      : sheetFor(way, last)
  const tried = signUp && troubleOf(signUp)
  const failure = !sheet && way.error?.failure
  const held = !!signUp && !signUp.busy && !closable(signUp)
  const welcome: Welcome = {
    ...(held ? ({ kind: "firstRun", held } as const) : viewOf(remembered, unlock, elsewhere)),
    ready: posted || !!asking,
    ...(asking && { asking }),
    closed: way.passkey === "closed" || tried?.kind === "closed",
    ...(failure && { failure }),
    ...(tried && tried.kind !== "closed" && { signUp: tried }),
    ...(trouble && { trouble }),
  }
  return { ...page, welcome, ...(sheet && { sheet }) }
}

/** The sheet that rises over the welcome after a sign-in failed, when its failure has one. */
function sheetFor({ error }: WayIn, last: string | undefined): WalletSheet | undefined {
  if (error?.kind === "notUpgraded") return { kind: "notUpgraded", webWallet: error.webWallet }
  if (error?.kind === "noWallet") {
    return { kind: "noWallet", ...(last && { tag: last }), failure: error.failure }
  }
  // Asked for a remembered account's passkey, Android's "none" means that passkey alone.
  if (error?.kind === "noPasskey" && !last) return { kind: "noPasskey" }
  return undefined
}

function viewOf(
  remembered: readonly Pick<RememberedAccount, "tag" | "registering">[],
  unlock: KeptMissed | undefined,
  elsewhere: boolean,
): WelcomeView {
  const last = remembered[0]
  if (!last) return { kind: "firstRun" }
  const missed = unlock && { unlock }
  if (last.registering) return { kind: "welcomeBack", tag: last.tag, registering: true, ...missed }
  const tags = remembered.filter(({ registering }) => !registering).map(({ tag }) => tag)
  if (tags.length > 1) return { kind: "accounts", tags, ...missed }
  if (elsewhere) return { kind: "firstRun", back: true }
  return { kind: "welcomeBack", tag: last.tag, ...missed }
}
