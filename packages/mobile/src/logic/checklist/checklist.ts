import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import type { WayIn, WayInError } from "../wayIn/wayIn.ts"

/**
 * A step of the way in, in the order it runs: the wallet starting, the passkey, finding the account,
 * clearing another account's data from the phone when it holds one, opening the account, and its
 * first balance read.
 */
export type StepName = "start" | "passkey" | "find" | "clear" | "open" | "read"

export interface ChecklistStep {
  name: StepName
  state: "done" | "now" | "next" | "warn"
  /**
   * Why the step needs a line: the boot can't reach the network, or tries again after another
   * failure; finding the account is slow; the first sync runs long.
   */
  note?: "offline" | "retrying" | "slow" | "longSync"
  /** How long the step has run, once it runs long. */
  elapsedMs?: number
}

/** The line under who signs in. */
export type Lead = "starting" | "confirm" | "confirmWhileStarting" | "offline" | "slow" | "almost"

/** A way in the page offers, as an option row. */
export type WayInOption =
  /** The remembered account's passkey alone. */
  | "remembered"
  /** Any passkey, beside the remembered account's. */
  | "another"
  /** Any passkey, on a phone that remembers no account. */
  | "logIn"
  /** Any passkey, when the phone has none of zk.money's: another device's. */
  | "otherDevice"
  | "create"

/** What the page says above its options: why the last sign-in failed, or what the sign-out left. */
export type WayInNotice = WayInError | { kind: "dataStayed"; failure: EngineFailure }

export type ChecklistPage =
  /** The way in runs: one list of its steps, more than one of them running at once. */
  | {
      kind: "steps"
      /** Who signs in, once the page knows. */
      tag?: string
      lead: Lead
      steps: ChecklistStep[]
      /** Why the boot tries again, for its row's line. */
      bootFailure?: EngineFailure
      /** The first sync runs long, so the app asks to stay open. */
      keepOpen: boolean
    }
  /** Nothing runs: the ways in to pick from. */
  | {
      kind: "options"
      /** The remembered account. Absent on a first run. */
      tag?: string
      notice?: WayInNotice
      options: WayInOption[]
      /** The last sign-in ended with the passkey sheet closed: the remembered account's ask, or any passkey's. */
      closed?: "remembered" | "any"
      /** The wallet's boot can't reach the network, or tries again after another failure. */
      boot?: "offline" | "retrying"
    }

export interface ChecklistInput {
  way: WayIn
  /** The @tag the phone remembers. */
  remembered?: string
  /** The app asks for the remembered account's passkey as soon as it can, and has not yet. */
  early: boolean
  /** The @tag the running sign-in asked for: the remembered account's, none for any passkey. */
  signingInAs?: string
  /** The @tag of the account that opened. */
  opened?: string
  /** This sign-in cleared another account's data from the phone. */
  cleared: boolean
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
}

const accountSteps = ["idle", "waiting", "finding", "clearing", "opening", "done"] as const

/**
 * What the checklist page shows, from where the way in stands. While a sign-in runs, or before the
 * early ask on a returning launch, it lists every step, and the boot and the passkey can run at once.
 * Otherwise it offers the ways in: the remembered account's first, or a first run's, or another
 * device's once the phone has no zk.money passkey.
 */
export function checklist({
  way,
  remembered,
  early,
  signingInAs,
  opened,
  cleared,
  dataStayed,
}: ChecklistInput): ChecklistPage {
  const running = way.passkey === "asking" || way.passkey === "answered"
  if (!running && !(early && way.passkey === "idle" && !way.error)) {
    const notice = way.error ?? (dataStayed && { kind: "dataStayed" as const, failure: dataStayed })
    const options: WayInOption[] =
      way.error?.kind === "noPasskey"
        ? ["otherDevice", "create"]
        : remembered
        ? ["remembered", "another", "create"]
        : ["logIn", "create"]
    return {
      kind: "options",
      ...(remembered && { tag: remembered }),
      ...(notice && { notice }),
      options,
      ...(way.passkey === "closed" && {
        closed: signingInAs ? ("remembered" as const) : ("any" as const),
      }),
      ...((way.boot === "offline" || way.boot === "retrying") && { boot: way.boot }),
    }
  }
  const at = accountSteps.indexOf(way.account)
  const past = (step: (typeof accountSteps)[number]) => at > accountSteps.indexOf(step)
  const steps: ChecklistStep[] = [
    way.boot === "done"
      ? { name: "start", state: "done" }
      : way.boot === "running"
      ? { name: "start", state: "now" }
      : { name: "start", state: "warn", note: way.boot },
    {
      name: "passkey",
      state: way.passkey === "answered" ? "done" : way.passkey === "asking" ? "now" : "next",
    },
    way.account === "finding"
      ? way.slow
        ? { name: "find", state: "warn", note: "slow", elapsedMs: way.elapsedMs }
        : { name: "find", state: "now" }
      : { name: "find", state: past("finding") ? "done" : "next" },
    ...(way.account === "clearing"
      ? [{ name: "clear", state: "now" } as const]
      : cleared && past("clearing")
      ? [{ name: "clear", state: "done" } as const]
      : []),
    {
      name: "open",
      state: way.account === "opening" ? "now" : way.account === "done" ? "done" : "next",
    },
    way.balance === "reading"
      ? way.slow
        ? { name: "read", state: "now", note: "longSync", elapsedMs: way.elapsedMs }
        : { name: "read", state: "now" }
      : { name: "read", state: way.balance === "done" ? "done" : "next" },
  ]
  const longSync = way.balance === "reading" && way.slow
  const lead: Lead =
    way.boot === "offline"
      ? "offline"
      : way.boot === "retrying" || (way.account === "finding" && way.slow)
      ? "slow"
      : longSync
      ? "almost"
      : way.passkey === "asking"
      ? way.boot === "done"
        ? "confirm"
        : "confirmWhileStarting"
      : "starting"
  const tag = opened ?? signingInAs ?? (way.passkey === "idle" ? remembered : undefined)
  return {
    kind: "steps",
    ...(tag && { tag }),
    lead,
    steps,
    ...(way.bootFailure && { bootFailure: way.bootFailure }),
    keepOpen: longSync,
  }
}
