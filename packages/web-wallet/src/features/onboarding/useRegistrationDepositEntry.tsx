import { useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { ActivityListRow } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { rowTimestamp } from "../../ui/format"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useRegistrationTerms } from "./registrationTerms"
import { formatTokenAmount } from "./steps/DepositTermsRows"
import { useDepositWatch } from "./useDepositWatch"
import { getPendingStore } from "./webRegistration"

/** The active wallet's open registration, if any. */
function openRegistration(): PendingRegistrationRecord | null {
  const identity = loadWalletIdentity()
  const record = getPendingStore().current()
  if (!identity || !record) return null
  return record.l2Address.toLowerCase() === identity.address.toLowerCase() ? record : null
}

export interface RegistrationDepositEntry {
  ts: number
  node: React.ReactNode
}

/**
 * The registration deposit as a pending row in the activity feed. The registration record is not
 * a SIPA deposit record (the sweep registers the name and bridges the remainder in one go), so
 * the feed reads it here: once a deposit has been seen at the address, a "Registration deposit"
 * row leads back to the registration screen until the record closes.
 */
export function useRegistrationDepositEntry(): RegistrationDepositEntry | null {
  const navigate = useNavigate()
  const config = getConfig()
  const account = useSyncExternalStore(
    (onChange) => getPendingStore().onListChanged(onChange),
    () => openRegistration()?.account ?? null,
  )
  const record = account === null ? null : openRegistration()
  const terms = useRegistrationTerms(record?.account)
  // Before the sweep the address still holds the deposit; after it, the stamped terms do.
  const live = useDepositWatch(
    config,
    record && record.phase === "awaiting_deposit"
      ? { token: record.depositToken as never, address: record.sipaAddress as never }
      : null,
  )
  if (!record) return null
  const amount = live > 0n ? live : terms?.depositAmount ? BigInt(terms.depositAmount) : 0n
  const seen = amount > 0n || record.fundedAt !== undefined || record.sweptAt !== undefined
  if (!seen) return null
  const ts = record.fundedAt ?? record.startTime
  const status = record.sweptAt !== undefined ? "Confirming" : "Pending"
  return {
    ts,
    node: (
      <ActivityListRow
        key={`registration:${record.sipaAddress}`}
        counterparty="Registration deposit"
        counterpartyBadge={`@${record.tag}`}
        timestamp={rowTimestamp(ts)}
        amount={
          amount > 0n
            ? `+${formatTokenAmount(
                amount,
                tokenDecimalsForNetwork(config.network),
                WALLET_TOKEN_SYMBOL,
              )}`
            : ""
        }
        statusLabel={status}
        avatarIcon="arrow-down-circle"
        onClick={() => navigate(`/claim/${record.tag}`)}
        ariaLabel="Open registration"
      />
    ),
  }
}
