import { useState, useSyncExternalStore, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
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
 * confirmed one whose deposit the SIPA rail has not taken over yet (its record is absent or still at
 * `broadcast`; from `sweeping` on, the rail's own deposit row shows instead).
 */
function registrationForFeed(): PendingRegistrationRecord | null {
  const identity = loadWalletIdentity()
  if (!identity) return null
  const mine = (r: PendingRegistrationRecord) =>
    r.l2Address.toLowerCase() === identity.address.toLowerCase()
  const store = getPendingStore()
  const open = store.current(identity.address)
  if (open) return open
  const confirmed = store.list().find((r) => r.phase === "confirmed" && mine(r))
  if (!confirmed) return null
  const deposit = SIPADepositStore.get(webStorage).get(confirmed.sipaAddress as never)
  return !deposit || deposit.phase === "broadcast" ? confirmed : null
}

export interface RegistrationDepositEntry {
  ts: number
  node: ReactNode
  /** The detail the row opens; hosted with the feed's other modals. */
  modal: ReactNode
}

/**
 * The registration deposit as a pending row in the activity feed. The registration SIPA is not
 * something the SIPA rail discovers (its broadcast carries no recipient note), so the feed reads the
 * registration record here: once a deposit has been seen at the address, a "Registration deposit"
 * row opens its detail, and stays after the name confirms until the rail's own row takes over.
 */
export function useRegistrationDepositEntry(): RegistrationDepositEntry | null {
  const navigate = useNavigate()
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
  // Only a deposit the machine has not credited yet has a screen worth returning to; a funded
  // record bounces the registration screen straight back into the wallet.
  const canShowAddress = record.phase === "awaiting_deposit" && record.fundedAt === undefined
  return {
    ts,
    node: (
      <ActivityListRow
        key={`registration:${record.sipaAddress}`}
        counterparty="Registration deposit"
        counterpartyBadge={`@${record.tag}`}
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
        onOpenRegistration={
          canShowAddress
            ? () => {
                setOpen(false)
                navigate(`/claim/${record.tag}`)
              }
            : undefined
        }
        onClose={() => setOpen(false)}
      />
    ) : null,
  }
}
