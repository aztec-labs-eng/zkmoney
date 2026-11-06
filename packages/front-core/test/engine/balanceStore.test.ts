// @vitest-environment node
import { describe, expect, it } from "vitest"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  createBalanceStore,
  createBalances,
  selectEntry,
  type BalanceEntry,
} from "../../src/engine/balances"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { encodeRecord, loadRecords } from "../../src/engine/persistentStore"
import { memoryStore } from "../../src/engine/store"
import { BALANCE_RECORDS_KEY } from "../../src/storageMigrations/balances"
import { TOKENS_STORAGE_KEY } from "../../src/storageMigrations/tokens"

const NS = "obsidion.acct."
const SCOPE = "sandbox:0xacct"
const OTHER = "0xportal/old/0xsource:0xacct"
const TOKEN = "0xtok"
const ROW = { address: TOKEN, name: "Main", symbol: WALLET_TOKEN_SYMBOL, decimals: 18 }

const db = (entries: Map<string, string>) => openDatabase(memoryBackend(entries)).scoped(NS)
const balancesOver = (entries = new Map<string, string>()) => ({
  entries,
  store: createBalanceStore({ db: db(entries), now: () => 50 }),
})

describe("the balance anchor fence", () => {
  it.each([
    { name: "an older anchor loses", first: 10, second: 9, wrote: false, held: 1n },
    { name: "an equal anchor replaces", first: 10, second: 10, wrote: true, held: 2n },
    { name: "a newer anchor wins", first: 10, second: 11, wrote: true, held: 2n },
    { name: "a read with no anchor replaces", first: 10, second: undefined, wrote: true, held: 2n },
    {
      name: "a stored read with no anchor is replaced",
      first: undefined,
      second: 9,
      wrote: true,
      held: 2n,
    },
  ])("$name", async ({ first, second, wrote, held }) => {
    const { store } = balancesOver()
    expect(await store.write(SCOPE, TOKEN, 1n, first)).toBe(true)
    expect(await store.write(SCOPE, TOKEN, 2n, second)).toBe(wrote)
    expect(selectEntry(store.view.get(), SCOPE, TOKEN)?.atomic).toBe(held)
  })

  it("keeps the newer read when an older one is written before it commits", async () => {
    const { store, entries } = balancesOver()
    await store.ready
    const [newer, older] = await Promise.all([
      store.write(SCOPE, TOKEN, 2n, 11),
      store.write(SCOPE, TOKEN, 1n, 10),
    ])
    expect([newer, older]).toEqual([true, false])
    const reopened = balancesOver(entries).store
    await loadRecords(reopened.view)
    expect(selectEntry(reopened.view.get(), SCOPE, TOKEN)?.atomic).toBe(2n)
  })

  it("fences each scope apart", async () => {
    const { store } = balancesOver()
    await store.write(SCOPE, TOKEN, 1n, 10)
    expect(await store.write(OTHER, TOKEN, 2n, 9)).toBe(true)
    expect(selectEntry(store.view.get(), SCOPE, TOKEN)?.atomic).toBe(1n)
    expect(selectEntry(store.view.get(), OTHER, TOKEN)?.atomic).toBe(2n)
  })

  it("stamps the write, and dates it by the read when given", async () => {
    const { store } = balancesOver()
    await store.write(SCOPE, TOKEN, 1n, 10, 7)
    expect(selectEntry(store.view.get(), SCOPE, TOKEN)).toEqual({
      scope: SCOPE,
      token: TOKEN,
      atomic: 1n,
      anchor: 10,
      readAt: 7,
      updatedAt: 50,
    })
  })
})

describe("the balances storage migration", () => {
  const BLOB = NS + BALANCE_RECORDS_KEY
  const seeded = (blob: string) => new Map([[BLOB, blob]])

  it("opens empty when no blob is saved", async () => {
    const { store } = balancesOver()
    expect(await loadRecords(store.view)).toEqual([])
  })

  it("carries each read the blob holds, old-version scopes included", async () => {
    const blob = JSON.stringify({
      [`${SCOPE}:${TOKEN}`]: {
        scope: SCOPE,
        tokenAddress: TOKEN,
        balance: "5",
        anchorBlock: 10,
        updatedAt: 3,
        readAt: 2,
      },
      [`${OTHER}:${TOKEN}`]: { scope: OTHER, tokenAddress: TOKEN, balance: "7", updatedAt: 4 },
      bad: { scope: SCOPE, tokenAddress: "0xbad", balance: "1.5" },
    })
    const { store, entries } = balancesOver(seeded(blob))
    const carried: BalanceEntry[] = [
      { scope: OTHER, token: TOKEN, atomic: 7n, readAt: 4, updatedAt: 4 },
      { scope: SCOPE, token: TOKEN, atomic: 5n, anchor: 10, readAt: 2, updatedAt: 3 },
    ]
    expect(await loadRecords(store.view)).toEqual(carried)
    expect(entries.get(BLOB)).toBe(blob)
  })

  it.each([
    ["does not parse", "{not-json"],
    ["is empty", ""],
    ["is not a record map", JSON.stringify([1])],
  ])("opens empty, saves its version and keeps the bytes when the blob %s", async (_, blob) => {
    const { store, entries } = balancesOver(seeded(blob))
    expect(await loadRecords(store.view)).toEqual([])
    expect(entries.get(`${NS}acct/meta/balances`)).toBe("2")
    expect(entries.get(BLOB)).toBe(blob)
    expect(await store.write(SCOPE, TOKEN, 1n, 10)).toBe(true)
    expect(selectEntry(store.view.get(), SCOPE, TOKEN)?.atomic).toBe(1n)
    expect(entries.get(BLOB)).toBe(blob)
  })

  it("changes nothing on a second open", async () => {
    const blob = JSON.stringify({ a: { scope: SCOPE, tokenAddress: TOKEN, balance: "5" } })
    const { store, entries } = balancesOver(seeded(blob))
    await store.ready
    await store.write(SCOPE, TOKEN, 9n)
    const first = new Map(entries)
    const again = balancesOver(entries).store
    expect((await loadRecords(again.view)).map((e) => e.atomic)).toEqual([9n])
    expect(entries).toEqual(first)
  })
})

describe("the balance symbols storage migration", () => {
  const account = memoryStore({ value: { completeAddress: "0xacct" }, loaded: true })
  const SETTLED = memoryStore({ syncing: false, progress: null }).readonly
  /** What a boot shows before the token builds: the cached figure, named by its saved symbol. */
  async function bootBeforeToken(entries: Map<string, string>) {
    const { store } = balancesOver(entries)
    const view = createBalances(
      store.view,
      { network: "sandbox", account, activeToken: memoryStore(null) },
      SETTLED,
    ).view
    view.subscribe(() => {})
    await loadRecords(store.view)
    return { store, view: view.get() }
  }
  const v1 = (row = true) =>
    new Map([
      [`${NS}acct/meta/balances`, "1"],
      [
        `${NS}acct/balances/${SCOPE}:${TOKEN}`,
        encodeRecord({ scope: SCOPE, token: TOKEN, atomic: 5n }),
      ],
      [`${NS}acct/meta/tokens`, "1"],
      ...(row ? [[`${NS}acct/tokens/${TOKEN}`, encodeRecord(ROW)] as [string, string]] : []),
    ])

  it("boots with the old token rows and shows the named figure before the token builds", async () => {
    const entries = v1()
    const { store, view } = await bootBeforeToken(entries)
    expect(view).toMatchObject({ main: { atomic: 5n }, live: false, known: true })
    expect(selectEntry(store.view.get(), SCOPE, TOKEN)?.symbol).toBe(WALLET_TOKEN_SYMBOL)
    expect(entries.get(`${NS}acct/meta/balances`)).toBe("2")
    expect(entries.get(`${NS}acct/tokens/${TOKEN}`)).toBe(encodeRecord(ROW))
  })

  it("names the reads an older build's blobs hold, from their token blob", async () => {
    const entries = new Map([
      [
        NS + BALANCE_RECORDS_KEY,
        JSON.stringify({ a: { scope: SCOPE, tokenAddress: TOKEN, balance: "5" } }),
      ],
      [NS + TOKENS_STORAGE_KEY, JSON.stringify([[TOKEN, ROW]])],
    ])
    expect((await bootBeforeToken(entries)).view).toMatchObject({
      main: { atomic: 5n },
      known: true,
    })
  })

  it("keeps a read with no saved row, unnamed, and shows no figure for it", async () => {
    const { store, view } = await bootBeforeToken(v1(false))
    expect(selectEntry(store.view.get(), SCOPE, TOKEN)).toEqual({
      scope: SCOPE,
      token: TOKEN,
      atomic: 5n,
    })
    expect(view).toMatchObject({ main: null, known: false })
  })

  it("changes nothing on a second open", async () => {
    const entries = v1()
    await bootBeforeToken(entries)
    const first = new Map(entries)
    await bootBeforeToken(entries)
    expect(entries).toEqual(first)
  })
})
