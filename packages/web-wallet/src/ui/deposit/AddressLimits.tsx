import { formatUnits } from "viem"
import { InfoButton } from "../parts/InfoButton/InfoButton"
import { LimitsRows } from "../limits/AboutLimitsContent"
import { LimitLine } from "../limits/publicLimit"
import {
  CHECKING,
  MAX_SEND_ROW,
  swapCreditNote,
  UNAVAILABLE,
} from "@obsidion/wallet-features/limits/limitsCopy"
import copy from "@obsidion/wallet-features/deposit/AddressLimits.copy"

export function tokenAmountLabel(atomic: bigint, decimals: number, symbol: string): string {
  const [whole, fraction] = formatUnits(atomic, decimals).split(".")
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${fraction ? `${grouped}.${fraction}` : grouped} ${symbol}`
}

export function AddressLimits({ onInfo }: { onInfo?: () => void }) {
  return (
    <LimitLine
      kind="address"
      testId="address-limits"
      info={onInfo && <InfoButton label={copy.about} outline onClick={onInfo} />}
    />
  )
}

export function AddressLimitsDetail({
  symbol,
  decimals,
  maxSendAtomic,
  maxCreditAtomic,
  checking = false,
  swapInto,
}: {
  symbol: string
  decimals: number
  maxSendAtomic?: bigint
  maxCreditAtomic?: bigint
  checking?: boolean
  swapInto?: string
}) {
  const label = (atomic: bigint | undefined) =>
    checking
      ? CHECKING
      : atomic === undefined
      ? UNAVAILABLE
      : tokenAmountLabel(atomic, decimals, symbol)
  return (
    <>
      <LimitsRows
        rows={[
          {
            label: MAX_SEND_ROW.send,
            value: label(maxSendAtomic),
            testId: "address-limits-max-send",
          },
          {
            label: MAX_SEND_ROW.received,
            value: label(maxCreditAtomic),
            testId: "address-limits-max-credit",
          },
        ]}
      />
      {swapInto && <p className="ww-about-limits__note">{swapCreditNote(symbol, swapInto)}</p>}
    </>
  )
}
