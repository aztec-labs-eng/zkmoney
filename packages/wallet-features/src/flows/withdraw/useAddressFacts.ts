/** One L1 address's facts, and who funded the session's deposits, read for a render. */
import type { Address } from "viem"
import { useMemo, useState } from "react"
import {
  derived,
  memoryStore,
  type ChainReads,
  type L1AddressActivity,
  type QueryEntry,
  type QueryState,
  type RecordSet,
  type Session,
  type StoredContact,
} from "@obsidion/front-core/headless"
import { useLookup, useStore } from "@obsidion/front-core/react"
import {
  sameFunders,
  selectAddressFactsRead,
  selectDepositFunders,
  type AddressFactsRead,
  type DepositFunders,
} from "../../withdraw/addressFacts"

const DEBOUNCE_MS = 300

/** What the address reads take from the front's page: an address's L1 activity and ENS name. */
export type AddressReadsPage = {
  l1AddressActivity(address: Address): QueryEntry<L1AddressActivity>
  chain: Pick<ChainReads, "ensName">
}

/** Who funded the session's deposits, from its deposits and bridge-ins. */
export function useDepositFunders(
  session: Pick<Session, "sipaDeposits" | "bridgeIns">,
): DepositFunders {
  const { sipaDeposits, bridgeIns } = session
  const funders = useMemo(
    () => derived([sipaDeposits.view, bridgeIns.list], selectDepositFunders),
    [sipaDeposits, bridgeIns],
  )
  return useStore(funders, (value) => value, sameFunders)
}

/** A visitor's contact book, empty, built per mount. */
const noContacts = () =>
  memoryStore<RecordSet<StoredContact>>({ records: [], loaded: true, failed: false }).readonly

/** A name read that stays pending while there is no address, built per mount. */
const noName = () =>
  memoryStore<QueryState<string | null>>({ status: "pending", refreshing: false }).readonly

/**
 * The facts for the address passed: `idle` while there is none, `checking` through the debounce
 * and the reads, and `timeout` once `waitMs` passes without an answer, until a late one lands.
 * `retry` reads again.
 */
export function useAddressFacts(
  session: Pick<Session, "page" | "withdrawals" | "contacts" | "sipaDeposits" | "bridgeIns"> & {
    page: AddressReadsPage
  },
  address: Address | null,
  waitMs: number,
): AddressFactsRead & { retry(): void } {
  const { page } = session
  const [unnamed] = useState(noName)
  const [uncontacted] = useState(noContacts)
  const lookup = useLookup(address ?? undefined, page.l1AddressActivity, {
    delayMs: DEBOUNCE_MS,
    lateMs: waitMs,
  })
  const name = useStore(address ? page.chain.ensName(address) : unnamed)
  const withdrawals = useStore(session.withdrawals.list)
  const contacts = useStore(session.contacts?.view ?? uncontacted)
  const funders = useDepositFunders(session)
  const read = selectAddressFactsRead(address, lookup, name, withdrawals, contacts, funders)
  return { ...read, retry: lookup.retry }
}
