/** A saving pot's figures, ticking between reads the way Home's Savings figure does. */
import type { SavingsPosition, SavingsPrice } from "@obsidion/front-core"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { ESTIMATE_TITLE, splitTicking, useSavingsEstimate } from "../savings/savingsEstimate"

/** The pot's sUSDS `shares`, worth `value` DAI at `price`, as a position; null for a DAI or closed pot. */
export function potSavingsPosition(
  shares: bigint,
  value: bigint,
  price: SavingsPrice | undefined,
  open = true,
): SavingsPosition | null {
  if (!price || !open) return null
  return { shares, value, ...price }
}

/** `plain`, or while `position` earns, its value carried to now with the digits ticking under the cents. */
export function PotTickingFigure({
  position,
  plain,
  decimals,
  at = (value) => value,
}: {
  position: SavingsPosition | null
  plain: string
  decimals: number
  /** Maps the carried value to the figure shown. */
  at?: (value: bigint) => bigint
}) {
  const estimate = useSavingsEstimate(position, true)
  if (!estimate.ticking || estimate.value === undefined) return <>{plain}</>
  const { whole, ticking } = splitTicking(
    at(estimate.value) * 10n ** BigInt(DEFAULT_DECIMALS - decimals),
  )
  return (
    <>
      {whole}
      <small aria-hidden title={ESTIMATE_TITLE}>
        {ticking}
      </small>
    </>
  )
}
