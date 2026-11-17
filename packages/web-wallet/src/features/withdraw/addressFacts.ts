/**
 * The facts a view reads about one L1 address, and who funded the session's deposits. The facts
 * themselves are front-core's `addressFacts`.
 */
import type { Address } from "viem"
import { useMemo } from "react"
import {
  addressFacts,
  derived,
  memoryStore,
  sameFunders,
  selectDepositFunders,
  useLookup,
  useStore,
  type AddressFacts,
  type Contact,
  type DepositFunders,
  type QueryState,
  type ReadonlyStore,
  type RecordSet,
} from "@obsidion/front-core"
import { useSession } from "../../session/session"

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
