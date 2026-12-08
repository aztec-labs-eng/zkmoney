import { useRef, useState } from "react"
import { HoldingSelect, RatePill } from "@zkmoney/design-system"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import type { PickerItem } from "../../parts/PickerList/PickerList"
import { PickerMenu } from "../../parts/PickerMenu/PickerMenu"
import type { TransferAsset } from "../../parts/TransferWidget/TransferWidget"
import { COIN, holdingFace } from "../HoldingLineRow/HoldingLineRow"
import type { HoldingRowView } from "@zkmoney/front-core"
import type { HoldingWords } from "../../../config/env"
import copy from "@zkmoney/wallet-features/savings/MoveVault/MoveVault.copy"
import styles from "./MoveVault.module.css"

/** The coin size of a transfer widget's chip. */
const TRANSFER_COIN = 32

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

/** A vault as a side of the transfer widget: its asset, and its rate under it. */
export function vaultTransferAsset(row: HoldingRowView<HoldingWords>): TransferAsset {
  const face = holdingFace(row)
  return {
    icon: <CoinIcon token={{ icon: face.icon }} size={TRANSFER_COIN} />,
    symbol: face.title,
    detail: face.rate ?? "",
  }
}

/**
 * The vault a move goes through, as a card. `choices` are the vaults that can take the move: with
 * more than one, "Change" opens them in a list under the card, and the one picked goes to `onPick`.
 */
export function MoveVault({
  row,
  choices,
  onPick,
}: {
  row: HoldingRowView<HoldingWords> | undefined
  choices: readonly HoldingRowView<HoldingWords>[]
  onPick: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const change = useRef<HTMLButtonElement>(null)
  const changeable = choices.length > 1
  if (open && (!row || !changeable)) setOpen(false)
  if (!row) return null
  const face = holdingFace(row)
  return (
    <div className={styles.card} ref={card}>
      <HoldingSelect
        icon={<CoinIcon token={{ icon: face.icon }} size={COIN} />}
        title={face.title}
        rate={face.rate && <RatePill size="xs" label={face.rate} />}
        subtitle={face.subtitle}
        changeLabel={copy.change}
        onChange={changeable ? () => setOpen((was) => !was) : undefined}
        expanded={changeable ? open : undefined}
        changeRef={change}
      />
      {open && (
        <PickerMenu
          anchor={card}
          trigger={change}
          onDismiss={() => setOpen(false)}
          label={copy.list}
          items={choices.map(vaultPickerItem)}
          selected={row.id}
          onPick={(id) => {
            setOpen(false)
            onPick(id)
          }}
        />
      )}
    </div>
  )
}
