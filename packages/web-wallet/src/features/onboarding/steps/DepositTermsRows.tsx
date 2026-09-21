import type { ReactNode } from "react"
import { formatUnits } from "viem"
import type { RegistrationKind } from "@obsidion/core/types"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"

/** Amount in the token's display units, trimmed. */
export function formatTokenAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`
}

/** Stands in for a figure whose inputs are still being read. */
export const DEPOSIT_TERMS_PENDING = "Checking…"

export interface DepositTerms {
  /** The deposit to send. Unknown while the schedule it is quoted on is still being settled. */
  total?: bigint
  /** The schedule fee owed out of the total: the tag price on a standard schedule, the network fee
   *  on a free one. Unknown until the schedule is read. */
  fee?: bigint
  /** Portal funding deduction, unknown until the deployed contract is read. */
  fpcCut?: bigint
  tokenSymbol: string
  tokenDecimals: number
  /** The schedule this registration is quoted on. */
  kind: RegistrationKind
  /** No schedule is being read for this registration: the rows it prices are left out rather than
   *  held open for a figure that is not coming. The total and the waiver stand on their own. */
  scheduleUnavailable?: boolean
}

/** Every figure carries its own test id, so a check reads the figure, not the sentence around it. */
function TermsRow({ id, label, value }: { id: string; label: string; value: ReactNode }) {
  return (
    <ConfirmationSheetDetailRow
      label={label}
      value={<span data-testid={`deposit-terms-${id}`}>{value}</span>}
    />
  )
}

/**
 * What the deposit buys: the total, ruled off from the split it covers. Every derived row waits for
 * its own input rather than showing a figure that would move once a read lands, and the split
 * drops out altogether when no schedule is being read for it.
 */
export function DepositTermsRows({
  networkLabel,
  ...terms
}: DepositTerms & {
  /** The chain the deposit is sent on, e.g. "Ethereum (ERC20)". */
  networkLabel?: string
}) {
  const { total, fee, tokenSymbol, tokenDecimals, kind, fpcCut, scheduleUnavailable } = terms
  const amount = (v: bigint) => formatTokenAmount(v, tokenDecimals, tokenSymbol)
  const spent = fee === undefined || fpcCut === undefined ? undefined : fee + fpcCut
  const opening =
    spent === undefined || total === undefined ? undefined : total > spent ? total - spent : 0n
  const priced = !scheduleUnavailable
  const free = kind === "earned_tag"
  return (
    <div className="ww-deposit-terms">
      <TermsRow
        id="total"
        label="Total to send"
        value={total === undefined ? DEPOSIT_TERMS_PENDING : <strong>{amount(total)}</strong>}
      />
      {(free || priced) && (
        <TermsRow
          id="tag-price"
          label="Tag price"
          value={
            free ? (
              <span style={{ color: "var(--accent-green)" }}>Waived</span>
            ) : fee === undefined ? (
              DEPOSIT_TERMS_PENDING
            ) : (
              amount(fee)
            )
          }
        />
      )}
      {priced && free && fee !== 0n && (
        <TermsRow
          id="network-fee"
          label="Network fee"
          value={fee === undefined ? DEPOSIT_TERMS_PENDING : amount(fee)}
        />
      )}
      {priced && (
        <TermsRow
          id="network-funding"
          label="Network funding"
          value={fpcCut === undefined ? DEPOSIT_TERMS_PENDING : amount(fpcCut)}
        />
      )}
      {priced && (
        <TermsRow
          id="opening-balance"
          label="Opening balance"
          value={opening === undefined ? DEPOSIT_TERMS_PENDING : amount(opening)}
        />
      )}
      {networkLabel && <TermsRow id="network" label="Network" value={networkLabel} />}
    </div>
  )
}
