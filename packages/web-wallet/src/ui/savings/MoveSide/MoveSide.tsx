import { useRef, useState, type ReactNode } from "react"
import { HoldingSelect, RatePill } from "@obsidion/web-ds"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import type { PickerItem } from "../../parts/PickerList/PickerList"
import { PickerMenu } from "../../parts/PickerMenu/PickerMenu"
import { COIN, holdingFace } from "../HoldingLineRow/HoldingLineRow"
import type { HoldingRowView } from "@obsidion/front-core"
import type { HoldingWords } from "../../../config/env"
import copy from "@obsidion/wallet-features/savings/MoveSide/MoveSide.copy"
import styles from "./MoveSide.module.css"

/** A vault as a row of a picker: its coin, name and rate. */
export function vaultPickerItem(row: HoldingRowView<HoldingWords>): PickerItem {
  const face = holdingFace(row)
  return {
    id: row.id,
    icon: <CoinIcon token={{ icon: face.icon }} size={COIN} />,
    title: face.title,
    ...(face.subtitle === undefined ? {} : { detail: face.subtitle }),
    trailing: face.rate && <RatePill size="sm" label={face.rate} />,
  }
}

/**
 * One side of a Savings move, as a card: the account the money leaves or lands in. With more than
 * one choice in `items`, "Change" opens them in a list under the card, and the one picked goes to
 * `onPick`. `side` names the card and its chip for tests; `label` names the list.
 */
export function MoveSide({
  side,
  label,
  icon,
  title,
  rate,
  subtitle,
  ring,
  items,
  selected,
  onPick,
}: {
  side: "from" | "to"
  label: string
  icon: ReactNode
  title: ReactNode
  rate?: string
  subtitle?: ReactNode
  ring: boolean
  items: readonly PickerItem[]
  selected: string | undefined
  onPick: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const change = useRef<HTMLButtonElement>(null)
  const changeable = items.length > 1
  if (open && !changeable) setOpen(false)
  return (
    <div className={styles.card} ref={card} data-testid={`move-${side}`}>
      <HoldingSelect
        icon={icon}
        title={title}
        rate={rate && <RatePill size="xs" label={rate} />}
        subtitle={subtitle}
        ring={ring}
        changeLabel={copy.change}
        onChange={changeable ? () => setOpen((was) => !was) : undefined}
        expanded={changeable ? open : undefined}
        changeRef={change}
        changeTestId={`move-change-${side}`}
      />
      {open && (
        <PickerMenu
          anchor={card}
          trigger={change}
          onDismiss={() => setOpen(false)}
          label={label}
          items={items}
          selected={selected}
          onPick={(id) => {
            setOpen(false)
            onPick(id)
          }}
        />
      )}
    </div>
  )
}
