import {
  NO_SERVICE,
  UNREAD,
  listedPots,
  memoryStore,
  potSummary,
  useStore,
  type PotRecord,
  type PotSummary,
  type QueryState,
  type RecordSet,
} from "@obsidion/front-core"
import type { PotState } from "@obsidion/sdk"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { useSession } from "../../session/session"

const NO_POTS = memoryStore<RecordSet<PotRecord>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

const sameList = (a: readonly PotRecord[], b: readonly PotRecord[]) =>
  a.length === b.length && a.every((r, i) => r === b[i])

/** The pots this device lists, newest first, and whether their read landed. */
export function usePotList(): { pots: PotRecord[]; loaded: boolean } {
  const view = useSession().pots?.view ?? NO_POTS
  const pots = useStore(view, listedPots, sameList)
  const loaded = useStore(view, (set) => set.loaded)
  return { pots, loaded }
}

/** The saved pot at `address`; undefined until it reads, or when there is none. */
export function usePotRecord(address: string | undefined): PotRecord | undefined {
  const view = useSession().pots?.view ?? NO_POTS
  return useStore(view, (set) =>
    set.records.find((r) => r.address.toLowerCase() === address?.toLowerCase()),
  )
}

/** A pot's chain state while the view shows it, and the account's own view of it. */
export function usePot(key: Pick<PotRecord, "secret" | "classId"> | undefined): {
  read: QueryState<PotState>
  summary?: PotSummary
  me?: string
} {
  const session = useSession()
  const read = useStore(
    session.potChain && key ? session.potChain.state(key.secret, key.classId) : UNREAD,
  )
  const me = useStore(session.account ?? NO_SERVICE, (s) =>
    s.status === "ready" ? s.value.getAddress().toString() : undefined,
  )
  const summary = read.status === "ready" && me ? potSummary(read.value, me) : undefined
  return { read, ...(summary ? { summary } : {}), ...(me ? { me } : {}) }
}

/** The most one transfer of the wallet token moves, which caps each member's shares. */
export function useTransferCap(): bigint | undefined {
  const session = useSession()
  const token = useStore(session.mainToken)
  return useStore(token ? session.page.chain.tokenImmutablesOf(token.address) : UNREAD, (read) =>
    read.status === "ready" ? read.value.maxNoteAmount : undefined,
  )
}

/** The wallet token's decimals, which every pot amount is in. */
export const useDecimals = (): number =>
  useStore(useSession().mainToken, (token) => token?.decimals ?? DEFAULT_DECIMALS)
