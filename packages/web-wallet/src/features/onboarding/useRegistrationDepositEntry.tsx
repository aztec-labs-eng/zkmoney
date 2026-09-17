import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import { formatUnits, type Address } from "viem"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  SIPADepositStore,
  swapDepositTokensFor,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import { ActivityListRow } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { RegistrationDepositDetailModal } from "./RegistrationDepositDetailModal"
import { useFundingTransfer } from "./registrationFunding"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { rowTimestamp, usdFigure } from "../../ui/format"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useDepositAdmission } from "../identity/admission"
import {
  recordRegistrationDeposit,
  registrationDepositCredit,
  registrationDepositGross,
  signedRegistrationAmounts,
  useSweepDeductions,
  useRegistrationAmounts,
  useRegistrationTerms,
} from "./registrationTerms"
import { registrationRecordForSipa } from "./registrationSweep"
import {
  reportRegistrationDepositFunded,
  reportRegistrationDepositSwept,
} from "./registrationFunnel"
import { formatUsdAmount } from "./steps/DepositTermsRows"
import { useDepositWatch } from "./useDepositWatch"
import { getPendingStore } from "./webRegistration"

/**
 * The tag a SIPA deposit registered, when the address is one of this wallet's registration SIPAs —
 * the rail's own row and detail then keep the registration identity instead of morphing into an
 * anonymous deposit once they take over.
 */
export function registrationTagForSipa(sipaAddress: string): string | undefined {
  const pending = registrationRecordForSipa(sipaAddress)
  if (pending) return pending.tag
  // Discovered from the note on another device: no registration record, but the rail's record
  // carries the intent, and the name a registration SIPA registered is this wallet's own.
  const record = SIPADepositStore.get(webStorage).get(sipaAddress as Address)
  return record?.intent === "registration" ? loadWalletIdentity()?.handle : undefined
}

/**
 * The active wallet's registration the feed should still speak for: the open one, else the latest
 * confirmed one — unless the SIPA rail has taken the deposit over (its record has advanced past
 * `broadcast`; from `sweeping` on, the rail's own deposit row shows instead of a duplicate).
 */
export function registrationForFeed(): PendingRegistrationRecord | null {
  const identity = loadWalletIdentity()
  if (!identity) return null
  const mine = (r: PendingRegistrationRecord) =>
    r.l2Address.toLowerCase() === identity.address.toLowerCase()
  const store = getPendingStore()
  const speaking =
    store.current(identity.address) ??
    store.list().find((r) => r.phase === "confirmed" && mine(r)) ??
    null
  if (!speaking) return null
  const deposit = SIPADepositStore.get(webStorage).get(speaking.sipaAddress as never)
  return !deposit || deposit.phase === "broadcast" ? speaking : null
}

export interface RegistrationDepositEntry {
  ts: number
  node: ReactNode
  /** The detail the row opens; hosted with the feed's other modals. */
  modal: ReactNode
}

/**
 * The registration deposit as a pending row in the activity feed, read from the registration
 * record: once a deposit has been seen at the address, a "Registration deposit" row opens its
 * detail (pay QR + address inline while the address still needs funds), and stays after the name
 * confirms until the SIPA rail's own deposit row takes over.
 */
export function useRegistrationDepositEntry(): RegistrationDepositEntry | null {
  const config = getConfig()
  const key = useSyncExternalStore(
    (onChange) => {
      const offRegistration = getPendingStore().onListChanged(onChange)
      const offDeposits = SIPADepositStore.get(webStorage).onListChanged(onChange)
      return () => {
        offRegistration()
        offDeposits()
      }
    },
    () => {
      const r = registrationForFeed()
      return r ? `${r.account}:${r.phase}` : null
    },
  )
  const record = key === null ? null : registrationForFeed()
  const depositAdmitted = useDepositAdmission(record)
  // Cross-session funnel laps observed from the durable record (the onboarding tab may be gone);
  // the reporters latch per address/account, so re-renders and reloads never double-count.
  useEffect(() => {
    if (!record) return
    if (record.fundedAt !== undefined) {
      reportRegistrationDepositFunded(record.sipaAddress, record.fundedAt - record.startTime)
    }
    if (record.sweptAt !== undefined) {
      reportRegistrationDepositSwept(
        record.account,
        record.sweptAt - (record.fundedAt ?? record.startTime),
      )
    }
  }, [record])
  const terms = useRegistrationTerms(record?.account, record?.tag)
  const amounts = useRegistrationAmounts(config, record !== null)
  // Before the sweep the address still holds the deposit; after it, the stamped terms or the
  // funding transfer do.
  const live = useDepositWatch(
    config,
    record && record.phase === "awaiting_deposit"
      ? {
          tokens: [
            { token: record.depositToken as Address, scale: 1n },
            ...swapDepositTokensFor(config.network),
          ],
          address: record.sipaAddress as never,
        }
      : null,
  )
  // Stamp the live gross; the sweep empties the address.
  useEffect(() => {
    if (record && live > 0n) recordRegistrationDeposit(record.account, record.tag, live)
  }, [record, live])
  const funding = useFundingTransfer(record)
  const deductions = useSweepDeductions(config, record?.depositToken)
  const [open, setOpen] = useState(false)
  if (!record) return null
  const gross = registrationDepositGross(
    live,
    funding?.amount ?? 0n,
    terms?.depositAmount ? BigInt(terms.depositAmount) : 0n,
  )
  const seen =
    depositAdmitted ||
    record.phase === "confirmed" ||
    gross > 0n ||
    record.fundedAt !== undefined ||
    record.sweptAt !== undefined
  if (!seen) return null
  const decimals = tokenDecimalsForNetwork(config.network)
  // Committed fee on the record wins; the schedule is only for pre-intent records. A waived tag
  // still owes that fee (the relayer's cut).
  const quoted = signedRegistrationAmounts(terms) ?? amounts
  const feeOwed = record.fee !== undefined ? BigInt(record.fee) : quoted.fee
  const quotedTotal = quoted.minimum + feeOwed
  const covered = quotedTotal > 0n && gross >= quotedTotal
  const credit = registrationDepositCredit({ gross, quotedTotal, feeOwed, deductions })
  const amountLabel =
    credit === undefined
      ? undefined
      : credit > 0n
      ? `+${usdFigure(formatUnits(credit, decimals))}`
      : ""
  const feeLabel = `${formatUsdAmount(feeOwed, decimals)}${
    terms?.feeWaived ? " (tag price waived)" : ""
  }`
  const ts = record.fundedAt ?? record.startTime
  // Only a deposit the machine has not credited yet still needs the pay QR + address; once funded
  // the modal's facts take over.
  const pay =
    record.phase === "awaiting_deposit" && record.fundedAt === undefined && !depositAdmitted
      ? {
          token: record.depositToken as Address,
          chainId: record.l1ChainId,
          total: quotedTotal,
          tokenSymbol: WALLET_TOKEN_SYMBOL,
        }
      : undefined
  return {
    ts,
    node: (
      <ActivityListRow
        key={`registration:${record.sipaAddress}`}
        counterparty={`@${record.tag}`}
        counterpartyBadge="Registration"
        timestamp={rowTimestamp(ts)}
        amount={amountLabel ?? "Detecting amount…"}
        statusLabel="Pending"
        avatarIcon="arrow-down-circle"
        onClick={() => setOpen(true)}
        ariaLabel="Open registration deposit details"
      />
    ),
    modal: open ? (
      <RegistrationDepositDetailModal
        record={record}
        terms={terms}
        funding={funding}
        amount={amountLabel || "Deposit"}
        deposited={gross > 0n ? formatUsdAmount(gross, decimals) : undefined}
        feeLabel={feeLabel}
        skimLabel={
          covered && deductions && deductions.skim > feeOwed
            ? formatUsdAmount(deductions.skim, decimals)
            : undefined
        }
        cutLabel={
          covered && deductions && deductions.fpcCut > 0n
            ? formatUsdAmount(deductions.fpcCut, decimals)
            : undefined
        }
        pay={pay}
        onClose={() => setOpen(false)}
      />
    ) : null,
  }
}
