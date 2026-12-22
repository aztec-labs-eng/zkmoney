import type { ReactNode } from "react"
import { formatUnits } from "viem"
import type { RegistrationKind } from "@obsidion/core/types"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import { usdBalance } from "../../parts/format"
import { LimitLine } from "../../limits/publicLimit"
import { formatDepositDue } from "@obsidion/wallet-features/registration/depositAmounts"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/deposit/DepositTermsRows/DepositTermsRows.copy"
import type { DepositTokens } from "@obsidion/front-core"

export function formatTokenAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`
}

export function formatDepositAmount(amount: bigint, decimals: number): string {
  return usdBalance(formatUnits(amount, decimals))
}

export function fundingAssetsLabel(tokens: DepositTokens | undefined): string {
  return listLabel(tokens?.offered.map((token) => token.symbol) ?? []) ?? ""
}

export function swapAssetsLabel(tokens: DepositTokens | undefined): string | undefined {
  return listLabel(tokens?.offered.filter((t) => t.swapped).map((token) => token.symbol) ?? [])
}

function listLabel(symbols: string[]): string | undefined {
  if (symbols.length < 2) return symbols[0]
  return fmt(copy.or, { list: symbols.slice(0, -1).join(", "), last: symbols[symbols.length - 1]! })
}

export const DEPOSIT_TERMS_PENDING = copy.pending

export interface DepositTerms {
  total?: bigint
  fee?: bigint
  sweepFee?: bigint
  tokenSymbol: string
  tokenDecimals: number
  kind: RegistrationKind
  scheduleUnavailable?: boolean
  swapAssets?: string
}

export function depositTermsSplit({ total, fee, sweepFee }: DepositTerms): {
  price?: bigint
  funding?: bigint
  opening?: bigint
} {
  return {
    price:
      fee === undefined || sweepFee === undefined
        ? undefined
        : fee > sweepFee
        ? fee - sweepFee
        : 0n,
    funding: sweepFee,
    opening: fee === undefined || total === undefined ? undefined : total > fee ? total - fee : 0n,
  }
}

function TermsRow({ id, label, value }: { id: string; label: string; value: ReactNode }) {
  return (
    <ConfirmationSheetDetailRow
      label={label}
      value={<span data-testid={`deposit-terms-${id}`}>{value}</span>}
    />
  )
}

export function DepositLimitRows({ info }: { info?: ReactNode }) {
  return <LimitLine kind="address" testId="deposit-terms-maximum" info={info} />
}

export function DepositTermsRows({
  networkLabel,
  limitInfo,
  ...terms
}: DepositTerms & {
  networkLabel?: string
  limitInfo?: ReactNode
}) {
  const { total, tokenDecimals, kind, scheduleUnavailable, tokenSymbol, swapAssets } = terms
  const amount = (v: bigint) => formatDepositAmount(v, tokenDecimals)
  const { price, funding, opening } = depositTermsSplit(terms)
  const priced = !scheduleUnavailable
  const free = kind === "earned_tag"
  return (
    <div className="ww-deposit-terms">
      <TermsRow
        id="total"
        label={copy.total}
        value={
          total === undefined ? (
            DEPOSIT_TERMS_PENDING
          ) : (
            <strong>{formatDepositDue(total, tokenDecimals)}</strong>
          )
        }
      />
      {(free || priced) && (
        <TermsRow
          id="tag-price"
          label={copy.tagPrice}
          value={
            free ? (
              <span style={{ color: "var(--accent-green)" }}>{copy.waived}</span>
            ) : price === undefined ? (
              DEPOSIT_TERMS_PENDING
            ) : (
              amount(price)
            )
          }
        />
      )}
      {priced && (
        <TermsRow
          id="network-funding"
          label={copy.networkFunding}
          value={funding === undefined ? DEPOSIT_TERMS_PENDING : amount(funding)}
        />
      )}
      {priced && (
        <TermsRow
          id="opening-balance"
          label={copy.openingBalance}
          value={opening === undefined ? DEPOSIT_TERMS_PENDING : amount(opening)}
        />
      )}
      {priced && swapAssets && (
        <p className="ww-limits__note" data-testid="deposit-terms-swap-note">
          {fmt(copy.swapNote, { token: tokenSymbol, swapped: swapAssets })}
        </p>
      )}
      {networkLabel && <TermsRow id="network" label={copy.network} value={networkLabel} />}
      <DepositLimitRows info={limitInfo} />
    </div>
  )
}
