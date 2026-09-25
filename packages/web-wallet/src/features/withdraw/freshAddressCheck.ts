/**
 * Whether a pasted L1 address is fresh: nothing on Ethereum and nothing in this wallet ties it
 * back to the user. The verdict is advice on the paste sheet; it never blocks a withdrawal, which
 * stays with the screener.
 *
 * Both sources are read on every check. The L1 client answers nonce, balance and code; the
 * withdrawal store and the L1 contacts answer what this wallet has already done with the address.
 */
import { useEffect, useState } from "react"
import { getAddress, isAddress, type Address, type PublicClient } from "viem"
import { ContactStorage, type Contact, type WithdrawalRecord } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { l1AddressUrl } from "../../ui/detailRows"
import { getWithdrawalStore } from "./withdrawGateway"

export type FreshAddressVerdict =
  | { kind: "idle" } // no parseable address
  | { kind: "checking" }
  | { kind: "fresh" } // zero nonce, zero balance, no code, no local history
  | { kind: "history" } // nonce or balance on L1
  | { kind: "contract" } // code present: the ETH leg pays with a plain call, so a contract that rejects ETH strands the swap
  | { kind: "withdrew-before" } // a withdrawal record already names it, or a saved-recipient L1 contact
  | { kind: "linked-deposit" } // a deposit-attested L1 contact: this address funded the account
  | { kind: "unknown" } // the L1 RPC did not answer

export interface FreshAddressCheckDeps {
  client: Pick<PublicClient, "getTransactionCount" | "getBalance" | "getCode">
  withdrawals: () => Promise<WithdrawalRecord[]>
  contacts: () => Promise<Contact[]>
}

const IDLE: FreshAddressVerdict = { kind: "idle" }
const CHECKING: FreshAddressVerdict = { kind: "checking" }
const FRESH: FreshAddressVerdict = { kind: "fresh" }
const HISTORY: FreshAddressVerdict = { kind: "history" }
const CONTRACT: FreshAddressVerdict = { kind: "contract" }
const WITHDREW_BEFORE: FreshAddressVerdict = { kind: "withdrew-before" }
const LINKED_DEPOSIT: FreshAddressVerdict = { kind: "linked-deposit" }
const UNKNOWN: FreshAddressVerdict = { kind: "unknown" }

const DEBOUNCE_MS = 300

export const FRESH_ADDRESS_VERDICT_COPY: Record<
  Exclude<FreshAddressVerdict["kind"], "idle" | "checking">,
  { title: string; body: string; tone: "success" | "warning" | "error" }
> = {
  "fresh": {
    title: "Fresh address, no transactions found",
    body: "Nothing on Ethereum ties this address back to you.",
    tone: "success",
  },
  "history": {
    title: "This address has onchain history",
    body: "Activity on Ethereum can be linked to this withdrawal.",
    tone: "warning",
  },
  "contract": {
    title: "This address is a contract",
    body:
      "The ETH leg pays it with a plain transfer. A contract that rejects ETH would leave the " +
      "funds stuck at the swap escrow.",
    tone: "error",
  },
  "withdrew-before": {
    title: "You already withdrew to this address",
    body: "A second withdrawal links the two on the public chain.",
    tone: "warning",
  },
  "linked-deposit": {
    title: "Linked to your deposits",
    body:
      "This address funded your zk.money account. Withdrawing to it joins the deposit and the " +
      "withdrawal on the public chain.",
    tone: "error",
  },
  "unknown": {
    title: "Couldn't check this address",
    body: "The Ethereum node did not answer. You can still continue.",
    tone: "warning",
  },
}

/** Etherscan page for the address; undefined on an L1 with no public explorer. */
export function addressExplorerUrl(address: Address): string | undefined {
  return l1AddressUrl(address)
}

const settled = <T>(result: PromiseSettledResult<T>, fallback: T): T =>
  result.status === "fulfilled" ? result.value : fallback

/** A tombstoned contact is revived by activity newer than its removal. */
const isLiveL1Contact = (contact: Contact): boolean => {
  const w = contact.l1Wallet
  return (
    !!w &&
    contact.addressKind === "ethereum-l1" &&
    (!w.deletedAt || (w.lastUsedAt ?? 0) > w.deletedAt)
  )
}

/** What this wallet already did with the address; the deposit link outranks a prior withdrawal. */
function localVerdict(
  target: string,
  withdrawals: WithdrawalRecord[],
  contacts: Contact[],
): FreshAddressVerdict | null {
  const matching = contacts.filter((c) => c.address.toLowerCase() === target && isLiveL1Contact(c))
  if (matching.some((c) => c.l1Wallet!.provenance === "deposit-attested")) return LINKED_DEPOSIT
  if (matching.some((c) => c.l1Wallet!.provenance === "saved-recipient")) return WITHDREW_BEFORE
  // Registration and migration burns pay the wallet's own SIPA, not a destination the user chose.
  const withdrewTo = withdrawals.some(
    (r) => !r.intent && r.phase !== "failed" && r.recipient.toLowerCase() === target,
  )
  return withdrewTo ? WITHDREW_BEFORE : null
}

/**
 * Precedence: contract, linked-deposit, withdrew-before, history, fresh. A read the RPC refused
 * cannot rule anything out, so `fresh` needs all three L1 reads and `unknown` covers a failed read
 * with nothing else to say.
 */
export async function checkFreshAddress(
  address: Address,
  deps: FreshAddressCheckDeps,
): Promise<FreshAddressVerdict> {
  const target = address.toLowerCase()
  const [nonce, balance, code, withdrawals, contacts] = await Promise.allSettled([
    deps.client.getTransactionCount({ address }),
    deps.client.getBalance({ address }),
    deps.client.getCode({ address }),
    deps.withdrawals(),
    deps.contacts(),
  ])
  if (code.status === "fulfilled" && !!code.value && code.value !== "0x") return CONTRACT
  const local = localVerdict(target, settled(withdrawals, []), settled(contacts, []))
  if (local) return local
  const activity =
    (nonce.status === "fulfilled" && nonce.value > 0) ||
    (balance.status === "fulfilled" && balance.value > 0n)
  if (activity) return HISTORY
  const answered = [nonce, balance, code].every((r) => r.status === "fulfilled")
  return answered ? FRESH : UNKNOWN
}

function liveDeps(): FreshAddressCheckDeps {
  return {
    client: l1PublicClient(getConfig()),
    withdrawals: async () => {
      const store = getWithdrawalStore()
      await store.load()
      return store.list()
    },
    contacts: () => ContactStorage.get().getEntries(),
  }
}

/**
 * The verdict for the address in the paste field. `idle` until it parses, `checking` from the
 * first keystroke of a new address through the debounce and the reads, and a result only for the
 * address still in the field.
 */
export function useFreshAddressVerdict(address: string, enabled = true): FreshAddressVerdict {
  const parsed = enabled && isAddress(address) ? getAddress(address) : null
  const [verdict, setVerdict] = useState<FreshAddressVerdict>(IDLE)

  useEffect(() => {
    if (!parsed) {
      setVerdict(IDLE)
      return
    }
    let active = true
    setVerdict(CHECKING)
    const timer = setTimeout(() => {
      checkFreshAddress(parsed, liveDeps())
        .catch(() => UNKNOWN)
        .then((result) => {
          if (active) setVerdict(result)
        })
    }, DEBOUNCE_MS)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [parsed])

  return verdict
}
