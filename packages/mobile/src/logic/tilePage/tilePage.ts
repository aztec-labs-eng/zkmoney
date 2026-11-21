import type { EngineAccount, EngineState } from "@obsidion/mobile-engine/protocol"
import type { RememberedAccount } from "../engineClient/engineClient.ts"
import type { SignInRoute } from "../passkey/passkey.ts"
import type { WayIn, WayInError } from "../wayIn/wayIn.ts"

/** A quarter of the track around the tile: the boot, the passkey, the account, then the balance. */
export type Segment = "next" | "now" | "done" | "warn" | "bad"

/** What the words under the tile say. */
export type Words =
  /** A first run's landing: the app's title and its lead. */
  | "landing"
  /** The boot runs, and nothing is asked yet. */
  | "starting"
  /** The boot can't reach the network, or failed another way, and tries again by itself. */
  | "offline"
  | "retrying"
  /** The remembered account, before and while its passkey is asked. */
  | "welcomeBack"
  /** The passkey answered while the boot still runs. */
  | "confirmed"
  | "finding"
  /** Finding the account has run long. */
  | "slowFinding"
  | "clearing"
  | "opening"
  /** The first balance read, which is a whole sync on a phone that holds no data for the account. */
  | "reading"
  /** Why the last sign-in ended without an account. */
  | "noWallet"
  | "noPasskey"
  | "unreachable"
  | "failed"
  /** The app can't run the wallet: a build without the page, or a page of another protocol. */
  | "problem"

/** What a button does. */
export type Action =
  /** Any passkey, from a first run's landing. */
  | "logIn"
  /** The remembered account's passkey alone. */
  | "logInAs"
  /** Any passkey, beside the remembered account's. */
  | "another"
  /** Any passkey again, after one that failed. */
  | "tryAgain"
  /** Any passkey, another device's included, on a phone with none. */
  | "otherDevice"
  /** The web wallet's sign-up. */
  | "create"
  /** The sheet for someone who isn't the remembered account: create an account, or forget the tag. */
  | "notYou"

export interface TilePage {
  /** The phone remembers no account: the landing grows around the tile. */
  firstRun: boolean
  /** The remembered @tag, in the chip under the tile. */
  tag?: string
  /** The track around the tile. Absent while a first run waits for a tap: the bare tile. */
  track?: readonly [Segment, Segment, Segment, Segment]
  words: Words
  /** The main button, or the passkey sheet that is up. */
  primary?: Action | "waiting"
  /** A first run's second capsule, under the main one. */
  secondary?: Action
  /** A returning page's small buttons, in a row under the main one. */
  links: readonly Action[]
  /** A capsule at the top: the passkey sheet closed, or the boot tries again under the landing. */
  pill?: "closed" | "offline" | "retrying"
  /** How long a long first sync has run, for the notice that says so. */
  syncingMs?: number
}

const ERROR_WORDS = {
  noWallet: "noWallet",
  noPasskey: "noPasskey",
  offline: "unreachable",
  failed: "failed",
} as const satisfies Record<WayInError["kind"], Words>

/** The words of the step that holds the way in, while a sign-in runs or after it failed. */
function wordsFor(way: WayIn, firstRun: boolean): Words {
  if (way.balance !== "idle") return "reading"
  switch (way.account) {
    case "finding":
      return way.slow ? "slowFinding" : "finding"
    case "clearing":
    case "opening":
      return way.account
    case "waiting":
      return way.boot === "offline" || way.boot === "retrying" ? way.boot : "confirmed"
  }
  if (way.error) return ERROR_WORDS[way.error.kind]
  if (firstRun) return "landing"
  if (way.boot === "offline" || way.boot === "retrying") return way.boot
  return way.passkey === "idle" && way.boot !== "done" ? "starting" : "welcomeBack"
}

/** The buttons: none while a sign-in runs, or while the boot runs with nothing asked. */
function actionsFor(
  way: WayIn,
  firstRun: boolean,
  signUp: boolean,
): Pick<TilePage, "primary" | "secondary" | "links"> {
  const none = { links: [] }
  const create = signUp ? ({ secondary: "create" } as const) : {}
  if (way.passkey === "asking") {
    return firstRun
      ? { primary: "waiting", ...create, links: [] }
      : { primary: "waiting", links: ["another", "notYou"] }
  }
  if (way.passkey === "answered") return none
  if (firstRun) {
    if (way.error?.kind === "noPasskey") {
      return signUp
        ? { primary: "create", secondary: "otherDevice", links: [] }
        : { primary: "otherDevice", links: [] }
    }
    return { primary: way.error ? "tryAgain" : "logIn", ...create, links: [] }
  }
  if (way.error?.kind === "noWallet") return { primary: "tryAgain", links: ["logInAs", "notYou"] }
  if (way.passkey === "idle" && way.boot !== "done" && !way.error) return none
  return { primary: "logInAs", links: ["another", "notYou"] }
}

/**
 * P1, "Tile in place": what the page around the launch tile shows, from the way in and the account
 * the phone remembers. The tile never moves. A remembered @tag sits under it from the first frame,
 * and one four-quarter track around it covers the boot, the passkey, the account and the balance. A
 * phone that remembers none gets the landing grown around the tile, with Log in and Create an
 * account. `signUp` says this build has a sign-up to open, and `problem` that the app can't run
 * the wallet at all.
 */
export function tilePage(
  way: WayIn,
  { tag, signUp, problem }: { tag?: string; signUp: boolean; problem?: boolean },
): TilePage {
  const firstRun = !tag
  if (problem) return { firstRun, ...(tag && { tag }), words: "problem", links: [] }
  const running = way.passkey === "asking" || way.passkey === "answered"
  const track = [
    way.boot === "done" ? "done" : way.boot === "running" ? "now" : "warn",
    way.passkey === "answered"
      ? "done"
      : way.passkey === "asking"
        ? "now"
        : way.error
          ? way.error.kind === "offline"
            ? "warn"
            : "bad"
          : "next",
    way.account === "done"
      ? "done"
      : way.account === "idle" || way.account === "waiting"
        ? "next"
        : way.account === "finding" && way.slow
          ? "warn"
          : "now",
    way.balance === "done" ? "done" : way.balance === "reading" ? "now" : "next",
  ] as const
  const words = wordsFor(way, firstRun)
  const boot = way.boot === "offline" || way.boot === "retrying" ? way.boot : undefined
  const pill =
    way.passkey === "closed" ? "closed" : firstRun && words === "landing" ? boot : undefined
  const syncing = way.balance === "reading" && way.slow ? way.elapsedMs : undefined
  return {
    firstRun,
    ...(tag && { tag }),
    ...((!firstRun || running) && { track }),
    words,
    ...actionsFor(way, firstRun, signUp),
    ...(pill && { pill }),
    ...(syncing !== undefined && { syncingMs: syncing }),
  }
}

/**
 * The passkey a launch asks for before any tap: the remembered account's, once the page's first
 * state shows a build that asks iOS or Android for passkeys on its network. None when the page
 * already holds an account or runs a sign-in, as after the app's JavaScript reloads.
 */
export function earlyAsk(
  state: EngineState | undefined,
  remembered: RememberedAccount | undefined,
  route: SignInRoute["kind"] | undefined,
): string | undefined {
  if (!state || !remembered || route !== "prompt" || state.account || state.signIn) return undefined
  return remembered.credentialId
}

/**
 * Wallet shows once the account's first balance is read, and stays for that account from then on,
 * so a later state without a balance never brings the tile back. `shown` is the address of the
 * account Wallet last showed.
 */
export const walletShows = (account: EngineAccount, shown: string | undefined) =>
  !!account.balance || account.address === shown
