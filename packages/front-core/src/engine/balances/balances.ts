import { migrateBalances } from "../../storageMigrations/balances"
import { balanceTransition } from "./balanceTransition"
import type { Database } from "../store/database"
import type { BalanceSync } from "../runtime/milestones"
import { isWalletTokenSymbol } from "../../utils/tokenIdentity"
import type { Sourced } from "../store/legacyStore"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import { derived, type ReadonlyStore } from "../store/store"

export interface BalanceEntry {
  scope: string
  token: string
  atomic: bigint
  anchor?: number
  readAt?: number
  updatedAt?: number
  symbol?: string
}

export const balanceScope = (network: string | undefined, accountCompleteAddress: string) =>
  `${network}:${accountCompleteAddress}`

export interface BalanceStore {
  ready: Promise<void>
  view: ReadonlyStore<RecordSet<BalanceEntry>>
  write(
    scope: string,
    token: string,
    atomic: bigint,
    anchor?: number,
    readAt?: number,
    symbol?: string,
  ): Promise<boolean>
}

const BALANCES = "acct/balances"
const balanceId = (entry: BalanceEntry) => `${entry.scope}:${entry.token}`

export function createBalanceStore({ db, now }: { db: Database; now: () => number }): BalanceStore {
  const spec = { prefix: BALANCES, id: balanceId }
  const store = persistentStore<BalanceEntry>(db, {
    ...spec,
    version: 1,
    migrate: (from, w) => migrateBalances(from, w, spec),
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    async write(scope, token, atomic, anchor, readAt, symbol) {
      const at = now()
      const next: BalanceEntry = {
        scope,
        token,
        atomic,
        anchor,
        readAt: readAt ?? at,
        updatedAt: at,
        ...(symbol ? { symbol } : {}),
      }
      const wrote = await store.apply(balanceId(next), (current) =>
        balanceTransition(current, next),
      )
      return wrote !== undefined
    },
  }
}

export interface WalletTokens {
  scope: string
  tokens: readonly string[]
  active: string | null
}

export interface BalanceView {
  main: { atomic: bigint } | null
  readThisSession: boolean
  readTokens: ReadonlySet<string>
  known: boolean
  syncing: boolean
  progress: number | null
  readAt: number | undefined
  token: string | null
  anchor: number | undefined
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

type AccountRow = { completeAddress: string } | undefined

export interface WalletSources {
  network: string | null
  account: ReadonlyStore<Sourced<AccountRow>>
  activeToken: ReadonlyStore<string | null>
}

export interface Balances {
  records: ReadonlyStore<RecordSet<BalanceEntry>>
  view: ReadonlyStore<BalanceView>
}

export function selectEntry(
  records: RecordSet<BalanceEntry>,
  scope: string,
  token: string,
): BalanceEntry | undefined {
  return records.records.find((e) => e.scope === scope && e.token === token)
}

export function selectWallet(
  network: string | null,
  account: Sourced<AccountRow>,
  balances: RecordSet<BalanceEntry>,
  active: string | null,
): WalletTokens | null {
  if (!network || !account.value || (!active && !balances.loaded)) return null
  const scope = balanceScope(network, account.value.completeAddress)
  return {
    scope,
    tokens: active
      ? [active]
      : balances.records
          .filter((e) => e.scope === scope && isWalletTokenSymbol(e.symbol))
          .map((e) => e.token),
    active,
  }
}

export function selectBalanceView(
  records: RecordSet<BalanceEntry>,
  wallet: WalletTokens | null,
  sync: BalanceSync,
  sessionStart: number,
): BalanceView {
  const scoped = wallet ? records.records.filter((e) => e.scope === wallet.scope) : []
  const held = (wallet?.tokens ?? []).flatMap((address) => {
    const atomic = scoped.find((e) => sameAddress(e.token, address))?.atomic ?? 0n
    return atomic > 0n ? [{ address, atomic }] : []
  })
  const active = wallet?.active
  const pick = active
    ? held.find((h) => sameAddress(h.address, active))
    : held.length === 1
    ? held[0]
    : undefined
  const main = pick ? { atomic: pick.atomic } : null
  const fresh = scoped.filter((e) => (e.updatedAt ?? 0) >= sessionStart)
  const live = !!wallet?.tokens.length && fresh.length > 0
  const token = active ?? pick?.address ?? (wallet?.tokens.length === 1 ? wallet.tokens[0]! : null)
  const read = token ? scoped.find((e) => sameAddress(e.token, token)) : undefined
  return {
    main,
    readThisSession: live,
    readTokens: new Set(fresh.map((e) => e.token.toLowerCase())),
    known: live || (!sync.syncing && main !== null),
    syncing: sync.syncing,
    progress: sync.progress,
    readAt: active ? read?.readAt : undefined,
    token,
    anchor: read?.anchor,
  }
}

export function exceedsBalance(view: BalanceView, amount: bigint | undefined): boolean {
  return view.readThisSession && amount !== undefined && amount > (view.main?.atomic ?? 0n)
}

export function selectHomeMain(
  view: BalanceView,
  home: {
    arriving: bigint
    lock: { checked: boolean; held: boolean; main?: bigint }
    upgradesLoaded: boolean
  },
): { shown: bigint | undefined; known: boolean; updating: boolean } {
  const { lock } = home
  const known = lock.checked && (lock.held || (view.known && home.upgradesLoaded))
  return {
    shown: lock.held ? lock.main : (view.main?.atomic ?? 0n) + home.arriving,
    known,
    updating: known && !lock.held && !view.readThisSession,
  }
}

const sameWallet = (a: WalletTokens | null, b: WalletTokens | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.scope === b.scope &&
    a.active === b.active &&
    a.tokens.length === b.tokens.length &&
    a.tokens.every((t, i) => t === b.tokens[i]))

const sameView = (a: BalanceView, b: BalanceView) =>
  a.main?.atomic === b.main?.atomic &&
  a.readThisSession === b.readThisSession &&
  a.readTokens.size === b.readTokens.size &&
  [...a.readTokens].every((token) => b.readTokens.has(token)) &&
  a.known === b.known &&
  a.syncing === b.syncing &&
  a.progress === b.progress &&
  a.readAt === b.readAt &&
  a.token === b.token &&
  a.anchor === b.anchor

export function createBalances(
  records: ReadonlyStore<RecordSet<BalanceEntry>>,
  wallet: WalletSources,
  sync: ReadonlyStore<BalanceSync>,
  now: () => number,
): Balances {
  const sessionStart = now()
  const main = derived(
    [wallet.account, records, wallet.activeToken],
    (account, balances, active) => selectWallet(wallet.network, account, balances, active),
    sameWallet,
  )
  return {
    records,
    view: derived(
      [records, main, sync],
      (r, w, s) => selectBalanceView(r, w, s, sessionStart),
      sameView,
    ),
  }
}
