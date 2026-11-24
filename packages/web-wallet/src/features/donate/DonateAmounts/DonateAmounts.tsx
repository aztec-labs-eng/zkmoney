/** The presets and Other, with Other's field and its limit. */
import { TextField } from "@obsidion/web-ds"
import { DONATION_PRESETS, dollarsAtomic } from "@obsidion/wallet-features/donate/donationAmounts"
import type { DonateChoice } from "@obsidion/wallet-features/flows/donate/donateTransition"
import { usdWhole } from "@obsidion/wallet-features/format"
import { fmt } from "../../../lib/fmt"
import { AmountChip } from "../../../ui/AmountChip/AmountChip"
import copy from "./DonateAmounts.copy"
import styles from "./DonateAmounts.module.css"

export function DonateAmounts({
  choice,
  decimals,
  maxAtomic,
  over,
  onPreset,
  onOther,
}: {
  choice: DonateChoice
  decimals: number
  maxAtomic: bigint | undefined
  /** The amount is over the limit. */
  over: boolean
  onPreset: (atomic: bigint) => void
  onOther: (typed: string) => void
}) {
  const other = choice.kind === "other"
  const max = maxAtomic === undefined ? undefined : usdWhole(maxAtomic, decimals)
  return (
    <div className={styles.amounts}>
      <div className="zkm-amount-chips" role="group" aria-label={copy.otherLabel}>
        {DONATION_PRESETS.map((dollars) => {
          const atomic = dollarsAtomic(dollars, decimals)
          return (
            <AmountChip
              key={String(dollars)}
              selected={choice.kind === "preset" && choice.atomic === atomic}
              onClick={() => onPreset(atomic)}
            >
              {usdWhole(atomic, decimals)}
            </AmountChip>
          )
        })}
        <AmountChip selected={other} onClick={() => !other && onOther("")}>
          {copy.other}
        </AmountChip>
      </div>
      {other && (
        <TextField
          label={copy.otherLabel}
          value={choice.text}
          onChange={onOther}
          placeholder={copy.otherPlaceholder}
          inputMode="numeric"
          autoFocus
          error={over && max ? fmt(copy.otherOver, { max }) : undefined}
          trailing={
            max ? (
              <span className={styles.helper}>{fmt(copy.otherHelper, { max })}</span>
            ) : undefined
          }
        />
      )}
    </div>
  )
}
