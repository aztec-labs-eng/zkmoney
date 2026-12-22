import {
  memoryStore,
  type BalanceEntry,
  type Balances,
  type BalanceView,
  type RecordSet,
} from "@obsidion/front-core"

const NO_RECORDS = memoryStore<RecordSet<BalanceEntry>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

const UNKNOWN: BalanceView = {
  main: null,
  readThisSession: false,
  readTokens: new Set(),
  known: false,
  syncing: false,
  progress: null,
  readAt: undefined,
  token: null,
  anchor: undefined,
}

export function balancesOf(
  view: Partial<Omit<BalanceView, "main">> & { main?: bigint | null } = {},
): Pick<Balances, "view" | "records"> {
  const { main, ...rest } = view
  const full = {
    ...UNKNOWN,
    ...rest,
    main: main === undefined || main === null ? null : { atomic: main },
  }
  return {
    view: memoryStore(full).readonly,
    records: NO_RECORDS,
  }
}

type ViewInput = Parameters<typeof balancesOf>[0]

export function liveBalances(view: () => ViewInput): Pick<Balances, "view" | "records"> {
  let key: string | undefined
  let shown: BalanceView | undefined
  const get = (): BalanceView => {
    const next = view()
    const nextKey = JSON.stringify(next, (_, v: unknown) => (typeof v === "bigint" ? `${v}n` : v))
    if (nextKey !== key || !shown) {
      key = nextKey
      shown = balancesOf(next).view.get()
    }
    return shown
  }
  return {
    view: { get, subscribe: () => () => {} },
    records: NO_RECORDS,
  }
}
