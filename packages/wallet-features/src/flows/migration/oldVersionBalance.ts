import { balanceScope, memoryStore, type BalanceEntry } from "@obsidion/front-core/headless"
import type { AccountRecordState } from "@obsidion/sdk"
import { accountCurrent, type UpgradeLock, type UpgradeLockPage } from "./upgradeLock"

const pin = (page: UpgradeLockPage) => page.config.oxideProfile.portal.toLowerCase()
const prefix = (page: UpgradeLockPage) => `${pin(page)}/old/`

export const oldVersionScope = (page: UpgradeLockPage, source: string, account: string) =>
  balanceScope(`${prefix(page)}${source.toLowerCase()}`, account.toLowerCase())

export function oldVersionRecords(
  page: UpgradeLockPage,
  records: readonly BalanceEntry[],
  account: string,
): BalanceEntry[] {
  return records.filter(
    (r) => r.scope.startsWith(prefix(page)) && r.scope.endsWith(`:${account.toLowerCase()}`),
  )
}

const readKey = (page: UpgradeLockPage, account: string) =>
  `webwallet.oldHoldingsRead/${pin(page)}/${account.toLowerCase()}`
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const changes = memoryStore(0)
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const released = memoryStore(false)
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const savingsSources = memoryStore<ReadonlySet<string> | undefined>(undefined)
const savingsSourcesKey = (page: UpgradeLockPage) => `webwallet.oldSavingsSources/${pin(page)}`
export const oldVersionReads = {
  changes: changes.readonly,
  released: released.readonly,
  savingsSources: savingsSources.readonly,
}

export function setOldVersionDestinations(
  page: UpgradeLockPage,
  current: string,
  destinations: ReadonlyMap<string, { tuple: { portal: string } }>,
): void {
  const sources = new Set(
    [...destinations].flatMap(([source, { tuple }]) =>
      tuple.portal.toLowerCase() === current.toLowerCase() ? [] : [source.toLowerCase()],
    ),
  )

  page.platform.storage.wallet.setItem(savingsSourcesKey(page), JSON.stringify([...sources]))
  savingsSources.set(sources)
}

export function oldHoldingsRead(page: UpgradeLockPage, account: string): boolean {
  return page.platform.storage.wallet.getItem(readKey(page, account)) === "1"
}

export function markOldHoldingsRead(page: UpgradeLockPage, account: string): void {
  if (oldHoldingsRead(page, account)) return
  page.platform.storage.wallet.setItem(readKey(page, account), "1")
  changes.set(changes.get() + 1)
}

const fundsKey = (page: UpgradeLockPage, account: string) =>
  `webwallet.upgradeMovesFunds/${pin(page)}/${account.toLowerCase()}`

export function upgradeMovedFunds(page: UpgradeLockPage, account: string): boolean | undefined {
  const mark = page.platform.storage.wallet.getItem(fundsKey(page, account))
  return mark === null ? undefined : mark === "1"
}

export function markUpgradeMovesFunds(page: UpgradeLockPage, account: string, moves: boolean) {
  if (upgradeMovedFunds(page, account) === moves) return
  page.platform.storage.wallet.setItem(fundsKey(page, account), moves ? "1" : "0")
  changes.set(changes.get() + 1)
}

export function releaseOldHoldingsWait(release: boolean): void {
  released.set(release)
}

export function savedOldSavingsSources(page: UpgradeLockPage): string | null {
  return page.platform.storage.wallet.getItem(savingsSourcesKey(page))
}

export function oldVersionHoldings(
  page: UpgradeLockPage,
  o: {
    records: readonly BalanceEntry[]
    loaded: boolean
    failed: boolean
    account: string | undefined
    lock: UpgradeLock["state"]
    record?: AccountRecordState
    free: boolean
    sources: ReadonlySet<string> | undefined
    demo: boolean
  },
): {
  total: bigint
  main: bigint
  savings: bigint
  recordedMain: bigint
  recordedSavings: bigint
  pending: boolean
} {
  const { records, loaded, failed, account, lock, free, sources } = o
  const held = account ? oldVersionRecords(page, records, account) : []
  let recordedMain = 0n
  let recordedSavings = 0n
  for (const r of held) {
    const source = r.scope.slice(prefix(page).length, r.scope.lastIndexOf(":"))
    if (sources?.has(source)) recordedSavings += r.atomic
    else recordedMain += r.atomic
  }
  const recordedTotal = recordedMain + recordedSavings
  const current = accountCurrent(lock, o.record)
  const counted =
    (lock === "pending" && !current) ||
    (lock === "released" && !!account && upgradeMovedFunds(page, account) === true)
  return {
    total: counted ? recordedTotal : 0n,
    main: counted ? recordedMain : 0n,
    savings: counted ? recordedSavings : 0n,
    recordedMain,
    recordedSavings,
    pending:
      lock === "pending" &&
      !!account &&
      !o.demo &&
      !free &&
      (!loaded || failed || !oldHoldingsRead(page, account) || sources === undefined),
  }
}
