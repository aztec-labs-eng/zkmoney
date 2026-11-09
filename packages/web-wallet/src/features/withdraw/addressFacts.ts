/**
 * What the chain and this wallet know about one L1 address, read once. The fresh verdict and the
 * privacy rating both derive from it.
 */
import { useState } from "react"
import type { Address, PublicClient } from "viem"
import { useLookup } from "@obsidion/front-core"
import type { Contact, WithdrawalRecord } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import { useSession, type Session } from "../../session/session"

/** Each chain fact is undefined when its read did not answer. */
export interface AddressFacts {
  code?: boolean
  nonce?: number
  balance?: bigint
  /** Undefined when not read or the read did not answer; null when there is no name. */
  ensName?: string | null
  /** What this wallet already did with the address. */
  local: { kind: "linked-deposit" | "withdrew-before" } | null
  /** Withdrawals this wallet sent to it. */
  withdrawals: number
  /** Both local reads answered. */
  localRead: boolean
}

export interface AddressFactsDeps {
  client: Pick<PublicClient, "getTransactionCount" | "getBalance" | "getCode">
  withdrawals: () => Promise<readonly WithdrawalRecord[]>
  contacts: () => Promise<readonly Contact[]>
  /** The reverse ENS lookup; without it the name is not read. */
  ens?: (address: Address) => Promise<string | null>
}

export type AddressFactsRead =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "timeout" }
  | { kind: "read"; facts: AddressFacts }

const DEBOUNCE_MS = 300

const settled = <T>(result: PromiseSettledResult<T>): T | undefined =>
  result.status === "fulfilled" ? result.value : undefined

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

/** What this wallet already did with the address; the deposit link outranks a prior withdrawal. */
export function localVerdict(
  target: string,
  withdrawals: readonly WithdrawalRecord[],
  contacts: readonly Contact[],
): AddressFacts["local"] {
  const provenance = contacts
    .filter((c) => c.address.toLowerCase() === target && isLiveL1Contact(c))
    .map((c) => c.l1Wallet!.provenance)
  if (provenance.includes("deposit-attested")) return { kind: "linked-deposit" }
  if (provenance.includes("saved-recipient")) return { kind: "withdrew-before" }
  return withdrawalsTo(target, withdrawals) > 0 ? { kind: "withdrew-before" } : null
}

/** Reads every fact at once; a failed read leaves its fact unset. */
export async function readAddressFacts(
  address: Address,
  deps: AddressFactsDeps,
): Promise<AddressFacts> {
  const target = address.toLowerCase()
  const [nonce, balance, code, withdrawals, contacts, ens] = await Promise.allSettled([
    deps.client.getTransactionCount({ address }),
    deps.client.getBalance({ address }),
    deps.client.getCode({ address }),
    deps.withdrawals(),
    deps.contacts(),
    deps.ens ? deps.ens(address) : Promise.resolve(undefined),
  ])
  const records = settled(withdrawals) ?? []
  const codeRead = settled(code)
  return {
    code: code.status === "fulfilled" ? !!codeRead && codeRead !== "0x" : undefined,
    nonce: settled(nonce),
    balance: settled(balance),
    ensName: settled(ens),
    local: localVerdict(target, records, settled(contacts) ?? []),
    withdrawals: withdrawalsTo(target, records),
    localRead: withdrawals.status === "fulfilled" && contacts.status === "fulfilled",
  }
}

/** Whether the address reads as fresh, or what speaks against it. */
export type FreshAddressVerdict =
  | "fresh" // zero nonce, zero balance, no code, no local history
  | "history" // nonce or balance on L1
  | "contract" // the escrow pays ETH with a plain call, so a contract that rejects ETH strands it
  | "withdrew-before" // a withdrawal record or a saved-recipient L1 contact names it
  | "linked-deposit" // a deposit-attested L1 contact: this address funded the account
  | "unknown" // a read did not answer

/**
 * Precedence: contract, linked-deposit, withdrew-before, history, fresh. A read that failed cannot
 * rule anything out, so `fresh` needs all five reads, the wallet's own two included, and `unknown`
 * covers a failed read with nothing else to say. What the other reads found still counts.
 */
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

const liveDeps = (open: Pick<Session, "withdrawals" | "contacts" | "page">): AddressFactsDeps => ({
  client: l1PublicClient(open.page.config),
  withdrawals: () => open.withdrawals.all(),
  contacts: async () => (open.contacts ? open.contacts.all() : []),
  ens: (address) => open.page.chain.ensName(address).read(),
})

/**
 * The facts for the address passed: `idle` while there is none, `checking` through the debounce
 * and the reads, and `timeout` once `waitMs` passes without an answer, until a late one lands.
 * `retry` reads again.
 */
export function useAddressFacts(
  address: Address | null,
  waitMs: number,
): AddressFactsRead & { retry(): void } {
  const session = useSession()
  const [facts] = useState(() =>
    session.page.query<[Address], AddressFacts>("addressFacts", {
      load: (a) => readAddressFacts(a, liveDeps(session)),
      stale: 0,
    }),
  )
  const lookup = useLookup(address ?? undefined, facts, { delayMs: DEBOUNCE_MS, lateMs: waitMs })
  const { retry } = lookup
  if (lookup.status === "idle") return { kind: "idle", retry }
  if (lookup.status === "answered") return { kind: "read", facts: lookup.value, retry }
  if (lookup.status === "failed" || lookup.late) return { kind: "timeout", retry }
  return { kind: "checking", retry }
}
