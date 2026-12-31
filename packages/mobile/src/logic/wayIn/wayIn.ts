import type { EngineFailure, SignInStep } from "@obsidion/mobile-engine/protocol"
import type { SignIn } from "../signIn/signIn.ts"
import type { WalletState } from "../engineClient/engineClient.ts"

/** How long finding the account may run before the way in calls the network slow. */
export const SLOW_FIND_MS = 15_000
/** How long the first balance read may run before the way in calls it a long first sync. */
export const LONG_SYNC_MS = 30_000

/** Why the last sign-in ended without an account. */
export type WayInError =
  /** The passkey opens no wallet: the `passkey.noWallet` refusal. */
  | { kind: "noWallet"; failure: EngineFailure }
  /** The passkey's account is still on the previous version, which `webWallet` upgrades. */
  | { kind: "notUpgraded"; webWallet: string; failure: EngineFailure }
  /** The phone has no zk.money passkey to offer. Only Android says so: iOS offers another device. */
  | { kind: "noPasskey"; failure: EngineFailure }
  /** A request to the network got no answer. */
  | { kind: "offline"; failure: EngineFailure }
  | { kind: "failed"; failure: EngineFailure }

/** Where the way in stands, from the launch to the first balance: one model for every screen. */
export interface WayIn {
  /** The step that holds the way in, for a screen that names one. */
  stage: "boot" | "passkey" | "account" | "balance" | "done"
  /**
   * The wallet's boot: `running` until it is ready, `offline` after a try that could not reach the
   * network and `retrying` after another failure. The page tries again by itself after both.
   */
  boot: "running" | "offline" | "retrying" | "done"
  /** `idle` until the app asks, and again once a sign-in failed. */
  passkey: "idle" | "asking" | "answered" | "closed"
  /**
   * From the passkey's answer: `waiting` for the boot, `finding` the account, `needsTag` while the
   * person gives its @tag, `clearing` another account's data from this phone and `opening` the
   * account, as the page posts them.
   */
  account: "idle" | SignInStep | "done"
  /** At `needsTag`, the last tag the person typed, which is not the account's. */
  wrongTag?: string
  /** The first balance read once the account opened, which is a whole sync on a fresh PXE. */
  balance: "idle" | "reading" | "done"
  /** How long the step that holds the way in has run: the ask, the account's step, the read. */
  elapsedMs?: number
  /** Finding the account, or the first balance read, has run longer than it should. */
  slow: boolean
  /** Why the boot is trying again. */
  bootFailure?: EngineFailure
  /** Why the last sign-in ended without an account. */
  error?: WayInError
  /** The key the phone kept opens the account: no passkey answered. */
  kept?: true
}

/** A network that did not answer says nothing about the passkey, so it wins over a refusal. */
function errorOf(failure: EngineFailure): WayInError {
  if (failure.notUpgraded) {
    return { kind: "notUpgraded", webWallet: failure.notUpgraded.webWallet, failure }
  }
  if (failure.unreachable) return { kind: "offline", failure }
  if (failure.refusal?.name === "passkey.noWallet") return { kind: "noWallet", failure }
  if (failure.code === "passkey.none") return { kind: "noPasskey", failure }
  return { kind: "failed", failure }
}

/**
 * Where the way in stands, from the page's state, the app's last sign-in and the clock. Every step
 * after the boot is the page's own word, so a sign-in asked while the wallet boots reads as the
 * passkey asked and the boot running, then as the answer waiting for the boot.
 */
export function wayIn(state: WalletState | undefined, signIn: SignIn, now: number): WayIn {
  const account = state?.account
  const entering = state?.signIn
  const since = (at: number | undefined) => (at === undefined ? undefined : Math.max(0, now - at))
  const failed = state?.wallet === "failed" ? state.failure : undefined
  const booted =
    !!account || state?.wallet === "ready" || (!!entering && entering.step !== "waiting")
  const failure = !account && !signIn.busy ? signIn.failure : undefined
  const common = {
    boot: booted ? "done" : failed ? (failed.unreachable ? "offline" : "retrying") : "running",
    ...(!booted && failed && { bootFailure: failed }),
    ...(failure && { error: errorOf(failure) }),
  } as const
  if (account) {
    const read = !!account.balance
    const elapsedMs = read ? undefined : since(account.openedAt)
    return {
      ...common,
      stage: read ? "done" : "balance",
      passkey: "answered",
      account: "done",
      balance: read ? "done" : "reading",
      ...(elapsedMs !== undefined && { elapsedMs }),
      slow: elapsedMs !== undefined && elapsedMs >= LONG_SYNC_MS,
    }
  }
  if (entering) {
    const elapsedMs = since(entering.since)!
    return {
      ...common,
      stage: entering.step === "waiting" ? "boot" : "account",
      passkey: "answered",
      account: entering.step,
      ...(entering.wrongTag !== undefined && { wrongTag: entering.wrongTag }),
      ...(entering.kept && { kept: true }),
      balance: "idle",
      elapsedMs,
      slow: entering.step === "finding" && elapsedMs >= SLOW_FIND_MS,
    }
  }
  const elapsedMs = signIn.busy ? since(signIn.since) : undefined
  return {
    ...common,
    stage: signIn.busy || booted ? "passkey" : "boot",
    passkey: signIn.busy ? "asking" : signIn.closed ? "closed" : "idle",
    account: "idle",
    balance: "idle",
    ...(elapsedMs !== undefined && { elapsedMs }),
    slow: false,
  }
}
