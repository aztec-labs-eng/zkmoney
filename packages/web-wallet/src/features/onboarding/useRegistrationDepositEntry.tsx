import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import type { Address } from "viem"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { SIPADepositStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import { ActivityListRow } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { RegistrationSheet } from "./RegistrationSheet"
import { useFundingTransfer } from "./registrationFunding"
import { depositChainLabel } from "./registrationTerms"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { rowTimestamp } from "../../ui/format"
import { loadWalletIdentity } from "../identity/walletIdentity"
import {
  registrationDepositGross,
  useDepositSkim,
  useRegistrationAmounts,
  useRegistrationTerms,
} from "./registrationTerms"
import { registrationRecordForSipa } from "./registrationSweep"
import {
  reportRegistrationDepositFunded,
  reportRegistrationDepositSwept,
} from "./registrationFunnel"
import { formatTokenAmount } from "./steps/DepositTermsRows"
import { useDepositWatch } from "./useDepositWatch"
import { getPendingStore } from "./webRegistration"

/**
 * The tag a SIPA deposit registered, when the address is one of this wallet's registration SIPAs —
 * the rail's own row and detail then keep the registration identity instead of morphing into an
 * anonymous deposit once they take over.
 */
export function registrationTagForSipa(sipaAddress: string): string | undefined {
  return registrationRecordForSipa(sipaAddress)?.tag
}

/**
 * The active wallet's registration the feed should still speak for: the open one, else the latest
 * confirmed one — unless the SIPA rail has taken the deposit over (its record has advanced past
 * `broadcast`; from `sweeping` on, the rail's own deposit row shows instead of a duplicate).
 */
function registrationForFeed(): PendingRegistrationRecord | null {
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
      ? { token: record.depositToken as never, address: record.sipaAddress as never }
      : null,
  )
  const funding = useFundingTransfer(record)
  const skim = useDepositSkim(config, record?.depositToken)
  const [open, setOpen] = useState(false)
  if (!record) return null
  const gross = registrationDepositGross(
    live,
    funding?.amount ?? 0n,
    terms?.depositAmount ? BigInt(terms.depositAmount) : 0n,
  )
  const seen =
    record.phase === "confirmed" ||
    gross > 0n ||
    record.fundedAt !== undefined ||
    record.sweptAt !== undefined
  if (!seen) return null
  const decimals = tokenDecimalsForNetwork(config.network)
  const feeOwed = terms?.feeWaived ? 0n : amounts.fee
  const quotedTotal = amounts.minimum + feeOwed
  // The row is money coming in, so it carries what the sweep will credit — gross minus the
  // registration fee and the bridge skim — never the gross that morphs smaller later. A deposit
  // still short of the floor shows as-is; its credit is unknowable until it covers the total.
  const covered = quotedTotal > 0n && gross >= quotedTotal
  const deductions = feeOwed + skim
  const amount = covered && gross > deductions ? gross - deductions : gross
  const amountLabel = amount > 0n ? formatTokenAmount(amount, decimals, WALLET_TOKEN_SYMBOL) : ""
  const ts = record.fundedAt ?? record.startTime
  // Only a deposit the machine has not credited yet still needs the pay QR + address; once funded
  // the modal's facts take over.
  const pay =
    record.phase === "awaiting_deposit" && record.fundedAt === undefined
      ? {
          token: record.depositToken as Address,
          chainId: record.l1ChainId,
          total: amounts.minimum + (terms?.feeWaived ? 0n : amounts.fee),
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
        amount={amountLabel ? `+${amountLabel}` : ""}
        statusLabel="Pending"
        avatarIcon="arrow-down-circle"
        onClick={() => setOpen(true)}
        ariaLabel="Open registration deposit details"
      />
    ),
    modal: open ? (
      <RegistrationSheet
        tag={record.tag}
        title={terms?.feeWaived ? "Activate account" : "Get instant access"}
        deadline={terms?.deadline}
        note={
          pay
            ? undefined
            : `${amountLabel || "Your deposit"} is on its way into your wallet.${
                covered && skim > 0n
                  ? ` A ${formatTokenAmount(
                      skim,
                      decimals,
                      WALLET_TOKEN_SYMBOL,
                    )} bridge fee comes out of it.`
                  : ""
              }`
        }
        payment={
          pay
            ? {
                address: record.sipaAddress as Address,
                token: pay.token,
                chainId: pay.chainId,
                chainLabel: depositChainLabel(config),
                minimum: amounts.minimum,
                fee: amounts.fee,
                free: terms?.feeWaived === true,
                tokenSymbol: WALLET_TOKEN_SYMBOL,
                tokenDecimals: decimals,
                received: gross > 0n ? gross : undefined,
              }
            : undefined
        }
        onClose={() => setOpen(false)}
      />
    ) : null,
  }
}
