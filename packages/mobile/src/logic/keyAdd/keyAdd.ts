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
