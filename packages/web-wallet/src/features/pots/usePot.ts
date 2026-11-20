import { useMemo } from "react"
import {
  NO_SERVICE,
  POT_SETTLED,
  UNREAD,
  listedPots,
  memoryStore,
  potSummary,
  projectPot,
  type PotAction,
  type PotRecord,
  type PotSend,
  type PotSummary,
  type PotUnsettled,
  type QueryState,
  type RecordSet,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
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

const NO_SENDS = memoryStore<readonly PotSend[]>([]).readonly

const sameActions = (a: readonly PotAction[], b: readonly PotAction[]) =>
  a.length === b.length && a.every((action, i) => action === b[i])

/**
 * A pot while the view shows it: its chain read, its `state` once this page's unfinished
 * transactions land, and the account's own view of that.
 */
export function usePot(
  key: (Pick<PotRecord, "secret" | "classId"> & { address?: string }) | undefined,
): {
  read: QueryState<PotState>
  /** Undefined until the pot reads or a transaction of this page opens it. */
  state?: PotState
  /** What `state` shows that no read holds yet. */
  unsettled: PotUnsettled
  summary?: PotSummary
  me?: string
} {
  const session = useSession()
  const read = useStore(
    session.potChain && key ? session.potChain.state(key.secret, key.classId) : UNREAD,
  )
  const address = key?.address?.toLowerCase()
  const actions = useStore(
    session.pots?.sending ?? NO_SENDS,
    (sends) => sends.filter((send) => send.pot === address).flatMap((send) => send.actions),
    sameActions,
  )
  const me = useStore(session.account ?? NO_SERVICE, (s) =>
    s.status === "ready" ? s.value.getAddress().toString() : undefined,
  )
  const projected = useMemo(
    () => projectPot(read.status === "ready" ? read.value : undefined, actions),
    [read, actions],
  )
  const summary = projected && me ? potSummary(projected.state, me) : undefined
  return {
    read,
    unsettled: projected?.unsettled ?? POT_SETTLED,
    ...(projected ? { state: projected.state } : {}),
    ...(summary ? { summary } : {}),
    ...(me ? { me } : {}),
  }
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
