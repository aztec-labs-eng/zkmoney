import type { Address } from "viem"
import type {
  BridgeInRecord,
  Contact,
  L1AddressActivity,
  Loaded,
  Lookup,
  QueryState,
  RecordSet,
  SipaDeposit,
  WithdrawalRecord,
} from "@obsidion/front-core/headless"

export interface AddressFacts {
  code?: boolean
  nonce?: number
  balance?: bigint
  ensName?: string | null
  local: { kind: "linked-deposit" | "withdrew-before" } | null
  withdrawals: number
  localRead: boolean
}

const isLiveL1Contact = (contact: Contact): boolean => {
  const w = contact.l1Wallet
  return (
    !!w &&
    contact.addressKind === "ethereum-l1" &&
    (!w.deletedAt || (w.lastUsedAt ?? 0) > w.deletedAt)
  )
}

export const withdrawalsTo = (target: string, withdrawals: readonly WithdrawalRecord[]) =>
  withdrawals.filter(
    (r) => !r.intent && r.phase !== "failed" && r.recipient.toLowerCase() === target,
  ).length

export interface DepositFunders {
  read: boolean
  addresses: readonly string[]
}

export const selectDepositFunders = (
  { records, loaded, failed }: RecordSet<SipaDeposit>,
  bridgeIns: Loaded<BridgeInRecord>,
): DepositFunders => ({
  read: loaded && !failed && bridgeIns.hydrated,
  addresses: [
    ...new Set(
      [
        ...records.flatMap((d) =>
          d.funding !== "bridge" && d.fundingFromAddress ? [d.fundingFromAddress] : [],
        ),
        ...bridgeIns.records.flatMap((r) =>
          !r.pays && (r.status === "pending" || r.status === "filled") ? [r.depositor] : [],
        ),
      ].map((address) => address.toLowerCase()),
    ),
  ].sort(),
})

export const sameFunders = (a: DepositFunders, b: DepositFunders): boolean =>
  a.read === b.read &&
  a.addresses.length === b.addresses.length &&
  a.addresses.every((address, i) => address === b.addresses[i])

export function localVerdict(
  target: string,
  withdrawals: readonly WithdrawalRecord[],
  contacts: readonly Contact[],
  funders: readonly string[],
): AddressFacts["local"] {
  const provenance = contacts
    .filter((c) => c.address.toLowerCase() === target && isLiveL1Contact(c))
    .map((c) => c.l1Wallet!.provenance)
  if (provenance.includes("deposit-attested") || funders.includes(target))
    return { kind: "linked-deposit" }
  if (provenance.includes("saved-recipient")) return { kind: "withdrew-before" }
  return withdrawalsTo(target, withdrawals) > 0 ? { kind: "withdrew-before" } : null
}

export function addressFacts(
  address: Address,
  activity: L1AddressActivity,
  ensName: string | null | undefined,
  withdrawals: { records: readonly WithdrawalRecord[]; read: boolean },
  contacts: { records: readonly Contact[]; read: boolean },
  funders: DepositFunders,
): AddressFacts {
  const target = address.toLowerCase()
  return {
    ...activity,
    ensName,
    local: localVerdict(target, withdrawals.records, contacts.records, funders.addresses),
    withdrawals: withdrawalsTo(target, withdrawals.records),
    localRead: withdrawals.read && contacts.read && funders.read,
  }
}

export type AddressFactsRead =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "timeout" }
  | { kind: "read"; facts: AddressFacts }

export function selectAddressFactsRead(
  address: Address | null,
  lookup: Lookup<L1AddressActivity>,
  name: QueryState<string | null>,
  withdrawals: Loaded<WithdrawalRecord>,
  contacts: RecordSet<Contact>,
  funders: DepositFunders,
): AddressFactsRead {
  if (lookup.status === "idle" || !address) return { kind: "idle" }
  const named = name.status !== "pending"
  if (lookup.status === "answered" && named) {
    const facts = addressFacts(
      address,
      lookup.value,
      name.status === "ready" ? name.value : undefined,
      { records: withdrawals.records, read: withdrawals.hydrated },
      { records: contacts.records, read: contacts.loaded && !contacts.failed },
      funders,
    )
    return { kind: "read", facts }
  }
  if (lookup.status === "failed" || (lookup.status === "waiting" && lookup.late)) {
    return { kind: "timeout" }
  }
  return { kind: "checking" }
}

export type FreshAddressVerdict =
  | "fresh"
  | "history"
  | "contract"
  | "withdrew-before"
  | "linked-deposit"
  | "unknown"

export function verdictFromFacts(facts: AddressFacts): FreshAddressVerdict {
  if (facts.code) return "contract"
  if (facts.local) return facts.local.kind
  if ((facts.nonce ?? 0) > 0 || (facts.balance ?? 0n) > 0n) return "history"
  const answered =
    facts.code !== undefined &&
    facts.nonce !== undefined &&
    facts.balance !== undefined &&
    facts.localRead
  return answered ? "fresh" : "unknown"
}
