import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { useStore } from "@obsidion/front-core"
import { ChecklistRow, SheetCard, SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../../ui/format"
import { lockedUntil } from "../../../migration/residualNotes"
import type { EntryBlock, OpenEntryBlock } from "../../backupPasskeyEntry"
import type { BackupScreenProps } from "../../backupScreen"
import copy from "./BlockedScreen.copy"

/** The first passkey and the network have sheets of their own. */
type Item =
  | Exclude<OpenEntryBlock, { id: "firstPasskey" | "route" }>
  | { id: "registered"; done: true }

/** The finished registration stays ticked; every other row is an open item. */
const shown = (block: EntryBlock): block is Item =>
  block.id === "registered" || (!block.done && block.id !== "firstPasskey" && block.id !== "route")

const CENT = 10n ** BigInt(DEFAULT_DECIMALS - 2)
/** Rounded up to the cent, so depositing the figure shown is always enough. */
const usdUp = (atomic: bigint) => usdAtomicFloor(atomic + CENT - 1n)

function words(item: Item, hidden: boolean): { label: string; detail: string; action?: string } {
  if (item.done) return { label: copy.registered.done, detail: copy.registered.doneDetail }
  switch (item.id) {
    case "registered":
      return {
        label: copy.registered.label,
        detail: item.finishing ? copy.registered.finishing : copy.registered.pending,
      }
    case "link": {
      const { hold } = item
      if (hold.kind === "expiry")
        return {
          label: copy.link.expiry.label,
          detail: fmt(copy.link.expiry.detail, { date: lockedUntil(hold.until) }),
        }
      return { ...copy.link[hold.kind], action: copy.link.action }
    }
    case "balance":
      return {
        label: fmt(copy.balance.label, { need: usdUp(item.need) }),
        detail: fmt(copy.balance.detail, {
          have: hidden ? HIDDEN_BALANCE : usdAtomicFloor(item.have),
        }),
        action: copy.balance.action,
      }
    case "pieces":
      return {
        label: copy.pieces.label,
        detail: fmt(copy.pieces.detail, { send: usdAtomicFloor(item.send) }),
      }
    default:
      return copy[item.id]
  }
}

/** B1: every condition that holds the add, each with what clears it. */
export function BlockedScreen({ screen, actions }: BackupScreenProps<"blocked">) {
  const hidden = useStore(useSession().device, (s) => s.hideBalances)
  return (
    <SheetShell
      hero="key"
      title={copy.title}
      lead={copy.lead}
      // Never pressable here: the add's first screen replaces this sheet once nothing holds it.
      primary={{ label: copy.add, onClick: () => undefined, disabled: true }}
    >
      <SheetCard>
        {screen.blocks.filter(shown).map((item) => {
          const { label, detail, action } = words(item, hidden)
          const to = item.done ? undefined : item.action
          return (
            <ChecklistRow
              key={item.id}
              done={item.done}
              muted={item.done}
              label={label}
              detail={detail}
              {...(action &&
                to &&
                actions.act && { action: { label: action, onClick: () => actions.act?.(to) } })}
            />
          )
        })}
      </SheetCard>
    </SheetShell>
  )
}
