import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import type { RememberedAccount, UnlockMethod } from "../engineClient/engineClient.ts"
import type { WayIn } from "../wayIn/wayIn.ts"

/**
 * Why Face ID or a fingerprint didn't open the account the phone kept, by how the phone checks its
 * owner: the person closed the check, which Welcome back offers again, the phone's faces or fingers
 * changed, so the passkey keeps the account once more, or the phone ended the page while the
 * account opened too often in a row (`stoppedAsking`), so the app waits for a tap to try again.
 */
export interface KeptMissed {
  kind: "cancelled" | "invalidated" | "stopped"
  method: UnlockMethod["kind"]
}

/** What Wallet's notice says on the way in, under Receive and Send. */
export type WalletNotice =
  /** The wallet boots. `confirmed` once the passkey has answered and waits for it, never for a kept key. */
  | { kind: "starting"; confirmed: boolean }
  /** The boot could not reach the network, and tries again by itself. */
  | { kind: "offline" }
  /** The boot failed another way, and tries again by itself. */
  | { kind: "retrying"; failure: EngineFailure }
  /** The passkey sheet is up. `starting` while the wallet still boots behind it. */
  | { kind: "passkey"; starting: boolean }
  /** The page looks for the passkey's account. `slow` past the time it should take. */
  | { kind: "finding"; elapsedMs: number; slow: boolean }
  /** The page deletes another account's data from this phone first. `kept` when no passkey answered. */
  | { kind: "clearing"; kept?: true }
  | { kind: "opening"; kept?: true }
  /** The first balance read, with how long it has run once it is a long first sync. */
  | { kind: "syncing"; elapsedMs?: number }

/** The app's own sheet over Wallet, for a way in that waits on the person. */
export type WalletSheet =
  /**
   * Two or more accounts the phone remembers, by @tag, the last used first: open one, remove one,
   * or use another passkey. `unlock` after Face ID or a fingerprint didn't open the first, the
   * account the phone kept.
   */
  | {
      kind: "accounts"
      tags: readonly string[]
      closed: boolean
      failure?: EngineFailure
      unlock?: KeptMissed
    }
  /**
   * The one account the phone offers: log in as it, or use another account. `unlock` after Face
   * ID or a fingerprint didn't open it. `registering` when it is a new account whose @tag still
   * registers, which the sheet offers alone and never forgets: until its @tag registers only this
   * phone's data opens it, and opening another account would delete that data.
   */
  | {
      kind: "welcomeBack"
      tag: string
      registering?: true
      closed: boolean
      failure?: EngineFailure
      unlock?: KeptMissed
    }
  /** The passkey opens no wallet. */
  | { kind: "noWallet"; tag?: string; failure: EngineFailure }
  /**
   * The passkey's account is still on the previous version of zk.money: the person logs in on the
   * web wallet at `webWallet`, which upgrades it, then logs in here again.
   */
  | { kind: "notUpgraded"; webWallet: string }
  /** The phone remembers no account: log in, or create one. */
  | { kind: "firstRun"; closed: boolean; failure?: EngineFailure }
  /** The phone has no zk.money passkey to offer. Only Android says so. */
  | { kind: "noPasskey" }
  /**
   * The passkey carries no @tag, so the person types the account's. `wrongTag` is the last they
   * typed, which is not the account's.
   */
  | { kind: "needsTag"; wrongTag?: string }

/** Wallet as P3 draws it from the first frame of a launch, before and after the account opens. */
export interface WalletFirst {
  /** The account button's face: the last used @tag's avatar, or the brand tile on a first run. */
  mark: { kind: "avatar"; tag: string } | { kind: "tile" }
  notice?: WalletNotice
  sheet?: WalletSheet
  /** Receive opens once the account does. */
  receive: boolean
  /** Send waits for the balance. */
  send: boolean
  /**
   * The person closed the first-run sheet: Wallet shows $0, Receive opens the sign-up, and the
   * account button logs in.
   */
  guest?: true
}

/**
 * Wallet on the way in, from where the way in stands and the accounts the phone remembers. While
 * `askingSoon`, the app is about to ask the remembered account's passkey by itself, to answer the
 * page's ask for the @tag with the remembered one, or waits for the page to name its network or to
 * delete a removed account's data, so no sheet shows. The app's sheet shows only once the way in
 * waits on the person: before anyone asked, after the passkey sheet closed, while the page asks for
 * the @tag, and after a sign-in failed. A boot fault the person can report shows on that sheet too,
 * which covers the notice's Report. `unlock` says why the account the phone kept didn't open, which
 * Welcome back tells. `guest` once the person closed the first-run sheet, which stays down until a
 * sign-in fails or its passkey sheet closes.
 */
export function walletFirst(
  way: WayIn,
  remembered: readonly Pick<RememberedAccount, "tag" | "registering">[],
  askingSoon: boolean,
  unlock?: KeptMissed,
  guest = false,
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
  const trouble: WalletNotice | undefined =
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
      if (askingSoon) return { ...page, notice: { kind: "opening" } }
      return {
        ...page,
        sheet: { kind: "needsTag", ...(way.wrongTag !== undefined && { wrongTag: way.wrongTag }) },
      }
  }
  if (way.passkey === "asking") {
    return { ...page, notice: trouble ?? { kind: "passkey", starting: way.boot !== "done" } }
  }
  if (askingSoon) return { ...page, notice: trouble ?? { kind: "starting", confirmed: false } }
  const sheet = sheetFor(way, remembered, unlock)
  const notice = trouble && { notice: trouble }
  if (guest && sheet.kind === "firstRun" && !sheet.closed && !sheet.failure)
    return { ...page, ...notice, receive: true, guest: true }
  return { ...page, ...notice, sheet }
}

function sheetFor(
  { error, passkey, bootFailure }: WayIn,
  remembered: readonly Pick<RememberedAccount, "tag" | "registering">[],
  unlock: KeptMissed | undefined,
): WalletSheet {
  const last = remembered[0]
  if (error?.kind === "notUpgraded") return { kind: "notUpgraded", webWallet: error.webWallet }
  if (error?.kind === "noWallet") {
    return { kind: "noWallet", ...(last && { tag: last.tag }), failure: error.failure }
  }
  // Asked for a remembered account's passkey, Android's "none" means that passkey alone.
  if (error?.kind === "noPasskey" && !last) return { kind: "noPasskey" }
  const failure = error?.failure ?? (bootFailure?.report ? bootFailure : undefined)
  const said = { closed: passkey === "closed", ...(failure && { failure }) }
  if (!last) return { kind: "firstRun", ...said }
  const missed = unlock && { unlock }
  if (last.registering) {
    return { kind: "welcomeBack", tag: last.tag, registering: true, ...said, ...missed }
  }
  const tags = remembered.filter(({ registering }) => !registering).map(({ tag }) => tag)
  if (tags.length === 1) return { kind: "welcomeBack", tag: last.tag, ...said, ...missed }
  return { kind: "accounts", tags, ...said, ...missed }
}
