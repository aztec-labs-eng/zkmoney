/** One L1 address's facts, and who funded the session's deposits, read for a render. */
import type { Address } from "viem"
import { useMemo } from "react"
import {
  derived,
  memoryStore,
  type Contact,
  type QueryState,
  type ReadonlyStore,
  type RecordSet,
} from "@obsidion/front-core"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import {
  addressFacts,
  sameFunders,
  selectDepositFunders,
  type AddressFacts,
  type DepositFunders,
} from "@obsidion/wallet-features/withdraw/addressFacts"

export type AddressFactsRead =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "timeout" }
  | { kind: "read"; facts: AddressFacts }

const DEBOUNCE_MS = 300

/** Who funded the session's deposits, from its deposits and bridge-ins. */
export function useDepositFunders(): DepositFunders {
  const { sipaDeposits, bridgeIns } = useSession()
  const funders = useMemo(
    () => derived([sipaDeposits.view, bridgeIns.list], selectDepositFunders),
    [sipaDeposits, bridgeIns],
  )
  return useStore(funders, (value) => value, sameFunders)
}

const NO_CONTACTS: ReadonlyStore<RecordSet<Contact>> = memoryStore({
  records: [],
  loaded: true,
  failed: false,
}).readonly
const NO_NAME: ReadonlyStore<QueryState<string | null>> = memoryStore<QueryState<string | null>>({
  status: "pending",
  refreshing: false,
}).readonly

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
  const { page } = session
  const lookup = useLookup(address ?? undefined, page.l1AddressActivity, {
    delayMs: DEBOUNCE_MS,
    lateMs: waitMs,
  })
  const name = useStore(address ? page.chain.ensName(address) : NO_NAME)
  const withdrawals = useStore(session.withdrawals.list)
  const contacts = useStore(session.contacts?.view ?? NO_CONTACTS)
  const funders = useDepositFunders()
  const { retry } = lookup
  if (lookup.status === "idle" || !address) return { kind: "idle", retry }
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
    return { kind: "read", facts, retry }
  }
  if (lookup.status === "failed" || (lookup.status === "waiting" && lookup.late)) {
    return { kind: "timeout", retry }
  }
  return { kind: "checking", retry }
}
