import type {
  EngineKeyAdd,
  KeyAddAction,
  KeyAddFailure,
  KeyAddHold,
  KeyAddKey,
} from "@obsidion/mobile-engine/protocol"
import { dollars, feeDollars, signed } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"

/** The key a later add makes. */
export type AddedKey = KeyAddKey["key"]

type Tracker = Extract<EngineKeyAdd, { screen: "tracker" }>

/** A tracker row done, under way, or still to come. */
type StepState = "done" | "now" | "next"

/**
 * The account whose add's sheet opens by itself, once: a key's add moves its balance, as when the
 * page opened again on the key set's account after the switch, where the move waits for the person.
 */
export const resumedAdd = (
  account: { address: string; moving?: true } | undefined,
  resumed: string | undefined,
): string | undefined =>
  account?.moving && account.address !== resumed ? account.address : undefined

/**
 * The @tag of the account whose key's add holds the way in to `tag`, or to any account when none is
 * named: Remove, a sign-up and another account's log-in would delete the records the add goes on
 * from. Undefined when nothing holds it.
 */
export const addHolds = (addRunsOn: string | undefined, tag?: string): string | undefined =>
  addRunsOn !== undefined && addRunsOn !== tag ? addRunsOn : undefined

/** An add with a saved attempt: its tracker, the failure that stopped it, or its end. */
export const attempting = (add: EngineKeyAdd | undefined): boolean =>
  add?.screen === "tracker" ||
  add?.screen === "recovery" ||
  add?.screen === "done" ||
  (add?.screen === "failed" && add.failure.step !== "add")

/** The key the add makes: the one a saved attempt names, else the one the person picked here. */
export const addedKey = (picked: AddedKey | undefined, add: EngineKeyAdd | undefined) =>
  (add && "key" in add && add.key) || picked

/** A charge as the add shows it: a fee, so it carries its minus. */
export const charge = ({ atomic, decimals }: { atomic: string; decimals: number }) =>
  signed(feeDollars(atomic, decimals), "out")

/**
 * What closing the add's sheet tells the engine: an add that ended is put away, a failure over a
 * saved attempt is put down, as closing the web's sheet does, and an add that never saved an attempt
 * goes back to the keys. A screen that could sit over a saved attempt, while it loads or can't be
 * read, leaves it alone once the sheet showed one.
 */
export function closeAction(
  add: EngineKeyAdd | undefined,
  attempted: boolean,
): Extract<KeyAddAction, { action: "finish" | "leave" | "dismiss" }>["action"] | undefined {
  switch (add?.screen) {
    case "done":
      return "finish"
    case "recovery":
      return add.state === "recovered" ? "finish" : undefined
    case "tracker":
      return undefined
    case "failed":
      return add.failure.step === "add" ? "leave" : "dismiss"
    case "loading":
    case "unreadable":
      return attempted ? undefined : "leave"
    default:
      return "leave"
  }
}

/** Whether a failure moved money, said only where it could have. */
export interface ChargedCopy {
  yes: string
  no: string
  /** The move's part failed, so the balance stayed where it was. */
  unmoved: string
}

/** What a failure did to the person's money, or nothing for a step that moves none. */
export function chargedLine(failure: KeyAddFailure, copy: ChargedCopy): string | undefined {
  if (failure.step === "move") return copy.unmoved
  if (failure.charged) return copy.yes
  return failure.step === "fund" ? copy.no : undefined
}

/** What one of the tracker's rows says. */
export interface TrackerRow {
  state: StepState
  title: string
  line?: string
}

/** The tracker's words: the first row's, by the key the add makes, then the shared rows'. */
export interface TrackerCopy {
  saved: string
  savedLine?: string
  /** The rows after the first: each row's words before its step, during it and once it's done. */
  rows: {
    approve: { next: string; done: string }
    wait: { next: string; now: string; done: string }
    move: { next: string; now: string }
  }
  /** Takes `{minutes}`. */
  left: string
  delayed: string
  automatic: string
}

/**
 * P1.8's four rows at the attempt's step: the key saved, the approval and pay, the wait, the move.
 * The pay's row shows what it costs while it asks, then what it charged.
 */
export function trackerRows(add: Tracker, copy: TrackerCopy): TrackerRow[] {
  const at = (row: number): StepState =>
    row < add.step ? "done" : row === add.step ? "now" : "next"
  const { approve, wait, move } = copy.rows
  const minutes = add.left === undefined ? undefined : Math.max(1, Math.ceil(add.left / 60))
  const fee = add.paid ?? add.due
  return [
    { state: "done", title: copy.saved, ...(copy.savedLine && { line: copy.savedLine }) },
    {
      state: at(2),
      title: add.step > 2 ? approve.done : approve.next,
      ...(fee && { line: charge(fee) }),
    },
    {
      state: at(3),
      title: wait[at(3)],
      ...(add.step === 3 &&
        (add.delay
          ? { line: copy.delayed }
          : minutes !== undefined && { line: fill(copy.left, { minutes: String(minutes) }) })),
    },
    {
      state: at(4),
      title: add.step === 4 ? move.now : move.next,
      ...(add.automatic && { line: copy.automatic }),
    },
  ]
}

/** The tracker's line for a step that failed, by what failed. */
export interface InlineCopy {
  "declined": string
  "savings-moving": string
  "savings-unread": string
  "funding-open": string
  "not-cancellable": string
  "other": string
}

/** What the tracker says of a step that failed under it, then what it did to the money. */
export function inlineLine(
  failure: KeyAddFailure,
  copy: InlineCopy & { charged: ChargedCopy },
): string {
  const line = copy[failure.kind as keyof InlineCopy] ?? copy.other
  const charged = chargedLine(failure, copy.charged)
  return charged ? `${line} ${charged}` : line
}

/** What holds the add, as a label and a line. The balance's take `{need}` and `{have}`. */
export function holdLines(
  holds: readonly KeyAddHold[],
  copy: Record<KeyAddHold["kind"], { label: string; detail: string }>,
): { label: string; detail: string }[] {
  return holds.map((hold) => {
    const { label, detail } = copy[hold.kind]
    if (hold.kind !== "balance") return { label, detail }
    const amounts = {
      need: feeDollars(hold.need.atomic, hold.need.decimals),
      have: dollars(hold.have.atomic, hold.have.decimals),
    }
    return { label: fill(label, amounts), detail: fill(detail, amounts) }
  })
}
