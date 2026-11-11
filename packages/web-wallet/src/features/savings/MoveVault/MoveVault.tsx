import { HoldingSelect, RatePill } from "@obsidion/web-ds"
import { CoinIcon } from "../../../ui/CoinIcon/CoinIcon"
import { PickerList } from "../../../ui/PickerList/PickerList"
import { COIN, holdingFace } from "../HoldingLineRow/HoldingLineRow"
import type { HoldingRowView } from "../holdingRows"
import copy from "./MoveVault.copy"

/**
 * The vault a move goes through. `choices` are the vaults that can take the move: with more than
 * one, "Change" calls `onChange`. Given `onPick`, it is the list to pick another from instead.
 */
export function MoveVault({
  row,
  choices,
  onChange,
  onPick,
}: {
  row: HoldingRowView | undefined
  choices: readonly HoldingRowView[]
  onChange?: () => void
  onPick?: (id: string) => void
}) {
  if (onPick)
    return (
      <PickerList
        selected={row?.id}
        onPick={onPick}
        items={choices.map((choice) => {
          const face = holdingFace(choice)
          return {
            id: choice.id,
            icon: <CoinIcon token={{ icon: face.icon }} size={COIN} badge={false} />,
            title: face.title,
            ...(face.subtitle === undefined ? {} : { detail: face.subtitle }),
            trailing: face.rate && <RatePill size="sm" label={face.rate} />,
          }
        })}
      />
    )
  if (!row) return null
  const face = holdingFace(row)
  return (
    <HoldingSelect
      icon={<CoinIcon token={{ icon: face.icon }} size={COIN} badge={false} />}
      title={face.title}
      rate={face.rate && <RatePill size="xs" label={face.rate} />}
      subtitle={face.subtitle}
      changeLabel={copy.change}
      onChange={choices.length > 1 ? onChange : undefined}
    />
  )
}
