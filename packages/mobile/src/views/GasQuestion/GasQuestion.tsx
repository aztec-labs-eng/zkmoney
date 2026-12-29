import { useEffect, type ReactNode } from "react"
import { AccessibilityInfo } from "react-native"
import { Announced, SegmentedControl, SheetHead, Text } from "@obsidion/mobile-ds"
import { GAS_UNIT } from "@obsidion/wallet-features/withdraw/gasShare"
import { fill, sentences } from "../../logic/fill/fill"
import type { GasChoice } from "../../logic/withdraw/gasChoice"
import { SheetSubmit, type SheetSubmitProps } from "../SheetSubmit/SheetSubmit"
import { copy } from "./GasQuestion.copy"

/** A share of ETH for gas as the amounts and the line over Send show it: `$5`. */
export const shownGas = (gas: bigint) => `$${gas / GAS_UNIT}`

interface Props extends SheetSubmitProps {
  /** The amounts that fit, and the one picked. */
  choice: GasChoice
  /** The coin that lands at the address, which needs the ETH to move. */
  coin: string
  onPick(gas: bigint): void
  onBack(): void
  onClose(): void
  /** Why the withdrawal can't go, such as a balance that fell. */
  limit?: string
  /** What went wrong, over the button. */
  children?: ReactNode
}

/**
 * The pay sheet's second step, for a withdrawal to an Ethereum address with no ETH: whether to add a
 * few dollars of it on top, so the address can move what lands. It goes inside the sheet's `Sheet`,
 * as `AmountForm` does.
 */
export function GasQuestion({
  choice: { choices, gas },
  coin,
  onPick,
  onBack,
  onClose,
  limit,
  children,
  ...step
}: Props) {
  const body = fill(copy.body, { coin })
  // VoiceOver's focus was on Continue, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(sentences(copy.title, body))
  }, [body])
  return (
    <>
      <SheetHead title={copy.title} subtitle={body} onBack={onBack} onClose={onClose} />
      {choices.length > 1 && (
        <SegmentedControl
          label={copy.amounts}
          items={choices.map((value) => ({
            key: String(value),
            label: value === 0n ? copy.none : shownGas(value),
          }))}
          value={String(gas)}
          onChange={(value) => onPick(BigInt(value))}
        />
      )}
      {limit ? (
        <Announced variant="caption" tone="bad" align="center">
          {limit}
        </Announced>
      ) : (
        choices.length === 1 && (
          <Text variant="caption" tone="secondary" align="center">
            {copy.noRoom}
          </Text>
        )
      )}
      {children}
      <SheetSubmit {...step} footnoteFirst />
    </>
  )
}
