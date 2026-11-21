import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import type { WayIn } from "../wayIn/wayIn.ts"

/** The line over the sign-in: how the boot goes, or that the passkey sheet closed. */
export type LandingStatus =
  | { kind: "booting" }
  /** The boot could not reach the network, and tries again by itself. */
  | { kind: "offline" }
  /** The boot failed another way, and tries again by itself. */
  | { kind: "retrying"; failure: EngineFailure }
  | { kind: "closed" }
  /** The app can't run the wallet at all, for the reason `detail` gives a developer. */
  | { kind: "broken"; detail: string }

/** Why a wait the dialog shows has stalled, if it has. */
type Stall = "slow" | "offline" | "retrying"

/** The dialog over the landing: where a sign-in stands once the passkey answered, or why it ended. */
export type LandingDialog =
  /** The passkey answered: the page waits for the boot, then finds its account. */
  | { kind: "checking"; progress: number; stall?: Stall; elapsedMs?: number }
  /** The page found the account, and opens it or reads its first balance. */
  | {
      kind: "found"
      /** The account's @tag, once the app knows it. */
      tag?: string
      step: "clearing" | "opening" | "reading"
      progress: number
      /** A first sync that runs long: the dialog shows how long, and what to read meanwhile. */
      long: boolean
      elapsedMs?: number
    }
  | { kind: "noWallet"; failure: EngineFailure }
  | { kind: "noPasskey" }
  | { kind: "offline" }
  | { kind: "failed"; failure: EngineFailure }

/** What the landing shows. */
export interface Landing {
  /** The @tag the phone remembers, which the welcome card greets. Absent on a first run. */
  tag?: string
  status?: LandingStatus
  /** The passkey sheet is up, and the sign-in button waits for it. */
  asking: boolean
  dialog?: LandingDialog
}

/** Where each step of a sign-in stands on the dialog's bar: the design's guesses, not measures. */
const PROGRESS = {
  waiting: 0.15,
  finding: 0.3,
  clearing: 0.4,
  opening: 0.5,
  reading: 0.75,
} as const

export interface LandingContext {
  /** The @tag the phone remembers. */
  remembered?: string
  /** The @tag of the account the sign-in opens, once known. */
  found?: string
  /** Why the app can't run the wallet, when it can't. */
  broken?: string
  /**
   * The page took up the running sign-in's passkey answer. It clears its sign-in a moment before
   * it replies, and the dialog holds through that moment instead of blinking out.
   */
  answered?: boolean
}

function statusOf(way: WayIn): LandingStatus | undefined {
  if (way.boot === "offline") return { kind: "offline" }
  if (way.boot === "retrying" && way.bootFailure)
    return { kind: "retrying", failure: way.bootFailure }
  if (way.passkey === "closed") return { kind: "closed" }
  if (way.boot === "running") return { kind: "booting" }
  return undefined
}

function dialogOf(way: WayIn, found: string | undefined): LandingDialog | undefined {
  const { account, elapsedMs } = way
  if (account === "waiting" || account === "finding") {
    const stall: Stall | undefined =
      account === "waiting" && (way.boot === "offline" || way.boot === "retrying")
        ? way.boot
        : way.slow
        ? "slow"
        : undefined
    return {
      kind: "checking",
      progress: PROGRESS[account],
      ...(stall && { stall }),
      ...(stall && elapsedMs !== undefined && { elapsedMs }),
    }
  }
  const step =
    account === "clearing" || account === "opening"
      ? account
      : way.balance === "reading"
      ? "reading"
      : undefined
  if (step) {
    const long = step === "reading" && way.slow
    return {
      kind: "found",
      ...(found && { tag: found }),
      step,
      progress: PROGRESS[step],
      long,
      ...(long && elapsedMs !== undefined && { elapsedMs }),
    }
  }
  switch (way.error?.kind) {
    case "noWallet":
      return { kind: "noWallet", failure: way.error.failure }
    case "noPasskey":
      return { kind: "noPasskey" }
    case "offline":
      return { kind: "offline" }
    case "failed":
      return { kind: "failed", failure: way.error.failure }
    default:
      return undefined
  }
}

/**
 * What the landing shows on the way in: the boot as a status line, the remembered account's welcome
 * card or a first run's buttons, and a dialog once the passkey answered or the sign-in failed.
 */
export function landing(
  way: WayIn,
  { remembered, found, broken, answered }: LandingContext = {},
): Landing {
  const tag = remembered ? { tag: remembered } : {}
  if (broken) return { ...tag, status: { kind: "broken", detail: broken }, asking: false }
  const replying = !!answered && way.passkey === "asking"
  const status = statusOf(way)
  const dialog: LandingDialog | undefined = replying
    ? { kind: "checking", progress: PROGRESS.finding }
    : dialogOf(way, found)
  return {
    ...tag,
    ...(status && { status }),
    asking: way.passkey === "asking" && !replying,
    ...(dialog && { dialog }),
  }
}

/** The web wallet of the network a build's passkeys belong to, where an account is created for now. */
const WEB_WALLETS: Readonly<Record<string, string>> = {
  "auth.zk.money": "https://wallet.zk.money",
  "staging.zk.money": "https://wallet.staging.zk.money",
}

/** Where "Create an account" leads: undefined for a build whose network has no web wallet. */
export const signUpUrl = (passkeyDomain: string | undefined) =>
  passkeyDomain === undefined ? undefined : WEB_WALLETS[passkeyDomain]
