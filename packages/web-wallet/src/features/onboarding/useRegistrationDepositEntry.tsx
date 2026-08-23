import { useState, useSyncExternalStore, type ReactNode } from "react"
import type { Address } from "viem"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { SIPADepositStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import { ActivityListRow } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { rowTimestamp } from "../../ui/format"
import { loadWalletIdentity } from "../identity/walletIdentity"
import {
  RegistrationDepositDetailModal,
  useFundingTransfer,
} from "./RegistrationDepositDetailModal"
import { useRegistrationAmounts, useRegistrationTerms } from "./registrationTerms"
import { formatTokenAmount } from "./steps/DepositTermsRows"
import { useDepositWatch } from "./useDepositWatch"
import { getPendingStore } from "./webRegistration"

/**
 * The active wallet's registration the feed should still speak for: the open one, else the latest
 * confirmed one — unless the SIPA rail has taken the deposit over (its record has advanced past
 * `broadcast`; from `sweeping` on, the rail's own deposit row shows instead of a duplicate).
 */
/**
 * The tag a SIPA deposit registered, when the address is one of this wallet's registration SIPAs —
 * the rail's own row and detail then keep the registration identity instead of morphing into an
 * anonymous deposit once they take over.
 */
export function registrationTagForSipa(sipaAddress: string): string | undefined {
  const needle = sipaAddress.toLowerCase()
  return getPendingStore()
    .list()
    .find((r) => r.sipaAddress.toLowerCase() === needle)?.tag
}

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
  const terms = useRegistrationTerms(record?.account)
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
  const [open, setOpen] = useState(false)
  if (!record) return null
  const amount =
    live > 0n ? live : terms?.depositAmount ? BigInt(terms.depositAmount) : funding?.amount ?? 0n
  const seen =
    record.phase === "confirmed" ||
    amount > 0n ||
    record.fundedAt !== undefined ||
    record.sweptAt !== undefined
  if (!seen) return null
  const decimals = tokenDecimalsForNetwork(config.network)
  const amountLabel = amount > 0n ? formatTokenAmount(amount, decimals, WALLET_TOKEN_SYMBOL) : ""
  const feeLabel = terms?.feeWaived
    ? "Waived"
    : formatTokenAmount(amounts.fee, decimals, WALLET_TOKEN_SYMBOL)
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
      <RegistrationDepositDetailModal
        record={record}
        terms={terms}
        funding={funding}
        amount={amountLabel ? `+${amountLabel}` : "Deposit"}
        feeLabel={feeLabel}
        pay={pay}
        onClose={() => setOpen(false)}
      />
    ) : null,
  }
}
