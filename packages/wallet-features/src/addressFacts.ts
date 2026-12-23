/**
 * What the chain and this wallet know about one L1 address. The fresh verdict and the privacy
 * rating both derive from it.
 */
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
import type { ChainActivity } from "./flows/pageChain"

/** Each chain fact is undefined when its read did not answer. */
export interface AddressFacts {
  code?: boolean
  nonce?: number
  balance?: bigint
  /** The bridge's chains where the address has activity; a chain that did not answer is left out. */
  elsewhere: readonly number[]
  /** Undefined when not read or the read did not answer; null when there is no name. */
  ensName?: string | null
  /** What this wallet already did with the address. */
  local: { kind: "linked-deposit" | "withdrew-before" } | null
  /** Withdrawals this wallet sent to it. */
  withdrawals: number
  /** Every local read answered. */
  localRead: boolean
}

/** A tombstoned contact is revived by activity newer than its removal. */
const isLiveL1Contact = (contact: Contact): boolean => {
  const w = contact.l1Wallet
  return (
    !!w &&
    contact.addressKind === "ethereum-l1" &&
    (!w.deletedAt || (w.lastUsedAt ?? 0) > w.deletedAt)
  )
}

/**
 * Withdrawals this wallet sent to `target`. Registration and migration burns pay the wallet's own
 * SIPA, not a destination the user chose.
 */
export const withdrawalsTo = (target: string, withdrawals: readonly WithdrawalRecord[]) =>
  withdrawals.filter(
    (r) => !r.intent && r.phase !== "failed" && r.recipient.toLowerCase() === target,
  ).length

/** Who funded this wallet's deposits, lowercase and sorted; `read` once the deposits load. */
export interface DepositFunders {
  read: boolean
  addresses: readonly string[]
}

/**
 * A bridge fill's sender is its relayer, not the user: the bridge-in that paid this wallet names
 * who sent it.
 */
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

/** What this wallet already did with the address; the deposit link outranks a prior withdrawal. */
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

/** The chains among `activity` where the address has activity. */
export const activeChains = (activity: readonly ChainActivity[]): number[] =>
  activity.flatMap((chain) => (chain.active ? [chain.chainId] : []))

/** The facts from the L1 and other chains' activity, the ENS name and the wallet's own records. */
export function addressFacts(
  address: Address,
  activity: L1AddressActivity,
  elsewhere: readonly number[],
  ensName: string | null | undefined,
  withdrawals: { records: readonly WithdrawalRecord[]; read: boolean },
  contacts: { records: readonly Contact[]; read: boolean },
  funders: DepositFunders,
): AddressFacts {
  const target = address.toLowerCase()
  return {
    ...activity,
    elsewhere,
    ensName,
    local: localVerdict(target, withdrawals.records, contacts.records, funders.addresses),
    withdrawals: withdrawalsTo(target, withdrawals.records),
    localRead: withdrawals.read && contacts.read && funders.read,
  }
}

/** Where the facts for an address the view holds stand. */
export type AddressFactsRead =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "timeout" }
  | { kind: "read"; facts: AddressFacts }

/**
 * `idle` while there is no address, `read` once the L1 lookup answers, the name read settles and
 * the other chains' lookup answers, fails or runs late, `timeout` once the L1 lookup fails or runs
 * late, and `checking` until then. Other chains that did not answer count as no activity.
 */
export function selectAddressFactsRead(
  address: Address | null,
  lookup: Lookup<L1AddressActivity>,
  others: Lookup<readonly ChainActivity[]>,
  name: QueryState<string | null>,
  withdrawals: Loaded<WithdrawalRecord>,
  contacts: RecordSet<Contact>,
  funders: DepositFunders,
): AddressFactsRead {
  if (lookup.status === "idle" || !address) return { kind: "idle" }
  const named = name.status !== "pending"
  const othersSettled = others.status !== "waiting" || others.late
  if (lookup.status === "answered" && named && othersSettled) {
    const facts = addressFacts(
      address,
      lookup.value,
      others.status === "answered" ? activeChains(others.value) : [],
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

/** Whether the address reads as fresh, or what speaks against it. */
export type FreshAddressVerdict =
  | "fresh" // zero nonce, zero balance, no code, no local history
  | "history" // nonce or balance on L1, or activity on another listed chain
  | "contract" // the escrow pays ETH with a plain call, so a contract that rejects ETH strands it
  | "withdrew-before" // a withdrawal record or a saved-recipient L1 contact names it
  | "linked-deposit" // a deposit record or deposit-attested L1 contact: it funded the account
  | "unknown" // a read did not answer

/**
 * Precedence: contract, linked-deposit, withdrew-before, history, fresh. A read that failed cannot
 * rule anything out, so `fresh` needs every L1 and local read, and `unknown` covers a failed read
 * with nothing else to say. What the other reads found still counts. Another chain that did not
 * answer never holds back `fresh`: only the L1 reads are required.
 */
export function verdictFromFacts(facts: AddressFacts): FreshAddressVerdict {
  if (facts.code) return "contract"
  if (facts.local) return facts.local.kind
  if ((facts.nonce ?? 0) > 0 || (facts.balance ?? 0n) > 0n || facts.elsewhere.length > 0)
    return "history"
  const answered =
    facts.code !== undefined &&
    facts.nonce !== undefined &&
    facts.balance !== undefined &&
    facts.localRead
  return answered ? "fresh" : "unknown"
}
