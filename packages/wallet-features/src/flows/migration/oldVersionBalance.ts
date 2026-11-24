/**
 * The DAI value the account holds on retired versions, kept in the balance store beside the live balance
 * and never in its scope. Home counts it until an upgrade starts; what is left once the account is
 * upgraded is abandoned, unless a later check offers to move it. Everything is keyed by the deployment
 * the profile pins, so a repoint never mixes another deployment's old versions in.
 */
import { balanceScope, memoryStore, type BalanceEntry } from "@obsidion/front-core/headless"
import type { AccountRecordState } from "@obsidion/sdk"
import { accountCurrent, type UpgradeLock, type UpgradeLockPage } from "./upgradeLock"

const pin = (page: UpgradeLockPage) => page.config.oxideProfile.portal.toLowerCase()
const prefix = (page: UpgradeLockPage) => `${pin(page)}/old/`

/** Where the retired deployment `source` keeps what it holds for `account`. */
export const oldVersionScope = (page: UpgradeLockPage, source: string, account: string) =>
  balanceScope(`${prefix(page)}${source.toLowerCase()}`, account.toLowerCase())

/** What `records` hold on old versions for `account`. */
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
/** Change whenever what Home shows of the old versions may. */
export const oldVersionReads = {
  changes: changes.readonly,
  released: released.readonly,
  savingsSources: savingsSources.readonly,
}

/** The scan identifies which old portals move into Savings. */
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

/** Whether a check has read every old version once for `account`. */
export function oldHoldingsRead(page: UpgradeLockPage, account: string): boolean {
  return page.platform.storage.wallet.getItem(readKey(page, account)) === "1"
}

/** A check read every old version for `account`: from now on Home shows what is recorded. */
export function markOldHoldingsRead(page: UpgradeLockPage, account: string): void {
  if (oldHoldingsRead(page, account)) return
  page.platform.storage.wallet.setItem(readKey(page, account), "1")
  changes.set(changes.get() + 1)
}

const fundsKey = (page: UpgradeLockPage, account: string) =>
  `webwallet.upgradeMovesFunds/${pin(page)}/${account.toLowerCase()}`

/**
 * Whether the last check that answered for `account` in this browser offered an upgrade that moves
 * funds; undefined when none answered.
 */
export function upgradeMovedFunds(page: UpgradeLockPage, account: string): boolean | undefined {
  const mark = page.platform.storage.wallet.getItem(fundsKey(page, account))
  return mark === null ? undefined : mark === "1"
}

export function markUpgradeMovesFunds(page: UpgradeLockPage, account: string, moves: boolean) {
  if (upgradeMovedFunds(page, account) === moves) return
  page.platform.storage.wallet.setItem(fundsKey(page, account), moves ? "1" : "0")
  // Home counts an upgraded account's old versions again while a check offers to move their funds.
  changes.set(changes.get() + 1)
}

/** Nothing can be read in this page, such as with the wallet locked: Home shows what it has. */
export function releaseOldHoldingsWait(release: boolean): void {
  released.set(release)
}

/** The old portals the last scan found moving into Savings, as this browser saved them. */
export function savedOldSavingsSources(page: UpgradeLockPage): string | null {
  return page.platform.storage.wallet.getItem(savingsSourcesKey(page))
}

/**
 * What the signed-in account holds on old versions, and whether Home waits for it: no check has
 * read every old version yet. Home hides the total once the upgrade lock is taken, and shows it again
 * after the upgrade only while the last check offers to move funds: an upgrade that did not see them,
 * or funds that reached an old version since. An account whose L1 record names it here, with no lock
 * in this browser, does not count them: its actions are open, and a check that offers to move funds
 * holds them again. Recorded amounts keep each account's holdings available for the upgrade snapshot.
 */
export function oldVersionHoldings(
  page: UpgradeLockPage,
  o: {
    records: readonly BalanceEntry[]
    loaded: boolean
    failed: boolean
    account: string | undefined
    lock: UpgradeLock["state"]
    /** How the account's L1 metadata record names it, once read. */
    record?: AccountRecordState
    /** Nothing can be read in this page: Home shows what it has. */
    free: boolean
    sources: ReadonlySet<string> | undefined
    /** The demo never waits. */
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
  // A held lock's figure already counts them. The moved-funds mark outlives the check that
  // wrote it, so a pending lock never counts on it: a later failed v5 read opens Send on the
  // record, and Home would then show unmoved v5 funds as sendable.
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
