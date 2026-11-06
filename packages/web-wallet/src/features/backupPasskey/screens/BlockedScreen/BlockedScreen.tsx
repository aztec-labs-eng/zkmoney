import { ChecklistRow, SheetCard, SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { lockedUntil } from "../../../migration/residualNotes"
import { formatDai } from "../../backupPasskeyCopy"
import type { EntryBlock } from "../../backupPasskeyEntry"
import type { BackupScreenProps } from "../../backupScreen"
import copy from "./BlockedScreen.copy"

/** The first passkey and the network have sheets of their own. */
type Item = Exclude<EntryBlock, { id: "firstPasskey" | "route" }>

/** The finished registration stays ticked; every other row is an open item. */
const shown = (block: EntryBlock): block is Item =>
  block.id === "registered" || (!block.done && block.id !== "firstPasskey" && block.id !== "route")

function words(item: Item): { label: string; detail: string; action?: string } {
  switch (item.id) {
    case "registered":
      if (item.done) return { label: copy.registered.done, detail: copy.registered.doneDetail }
      return {
        label: copy.registered.label,
        detail: item.finishing ? copy.registered.finishing : copy.registered.pending,
      }
    case "link": {
      const hold = item.hold
      if (hold?.kind === "expiry")
        return {
          label: copy.link.expiry.label,
          detail: fmt(copy.link.expiry.detail, { date: lockedUntil(hold.until) }),
        }
      return { ...copy.link[hold?.kind ?? "cancel"], action: copy.link.action }
    }
    case "balance":
      return {
        label: fmt(copy.balance.label, { need: formatDai(item.need) }),
        detail: fmt(copy.balance.detail, { have: formatDai(item.have) }),
        action: copy.balance.action,
      }
    case "pieces":
      return {
        label: copy.pieces.label,
        detail: fmt(copy.pieces.detail, { send: formatDai(item.send ?? 0n) }),
      }
    default:
      return copy[item.id]
  }
}

/** B1: every condition that holds the add, each with what clears it. */
export function BlockedScreen({ screen, actions }: BackupScreenProps<"blocked">) {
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
          const { label, detail, action } = words(item)
          const to = item.action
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
