import { describe, expect, it } from "vitest"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { loadRecords } from "../../src/engine/store/persistentStore"
import { createUpgradeLocks } from "../../src/engine/account/upgradeLocks"

const P = "0xportal"
const legacy: [string, string][] = [
  ["webwallet.upgradeLock/0xheld", JSON.stringify({ portal: P, main: "5", savings: "2" })],
  ["webwallet.upgradeLock/0xbare", JSON.stringify({ portal: P })],
  ["webwallet.version/0xcurrent", P],
  ["webwallet.createdOn/0xnew", P],
  ["webwallet.version/0xnew", P],
  [`webwallet.retiredSourceRead.v2/${P}/0xsrc/0xcurrent`, "settled"],
  [
    `webwallet.retiredSourceRead.v2/${P}/0xother/0xcurrent`,
    JSON.stringify({ number: "7", hash: "0xtip" }),
  ],
]

async function migrated(entries: [string, string][]) {
  const saved = new Map(entries)
  const locks = createUpgradeLocks({ db: openDatabase(memoryBackend(saved)) })
  return { records: await loadRecords(locks.view), saved }
}

describe("the upgrade lock's storage migration", () => {
  it("carries each legacy mark into one record per account and keeps the keys", async () => {
    const { records, saved } = await migrated(legacy)
    expect([...records].sort((a, b) => a.account.localeCompare(b.account))).toEqual([
      { account: "0xbare", held: { portal: P } },
      {
        account: "0xcurrent",
        current: P,
        sources: { [`${P}/0xsrc`]: "settled", [`${P}/0xother`]: { number: 7n, hash: "0xtip" } },
      },
      { account: "0xheld", held: { portal: P, main: 5n, savings: 2n } },
      { account: "0xnew", current: P, createdOn: P },
    ])
    for (const [key, value] of legacy) expect(saved.get(key)).toBe(value)
  })

  it("drops a value that does not read, and still opens", async () => {
    const { records } = await migrated([
      ["webwallet.upgradeLock/0xa", "{not json"],
      ["webwallet.upgradeLock/0xb", JSON.stringify({ main: "5" })],
      ["webwallet.upgradeLock/0xc", JSON.stringify({ portal: P, main: "five" })],
      [`webwallet.retiredSourceRead.v2/${P}/0xsrc/0xd`, JSON.stringify({ number: "x", hash: 1 })],
      [`webwallet.retiredSourceRead.v2/${P}/0xd`, "settled"],
      ["webwallet.retiredSourceRead/0xold/0xsrc/0xe", "settled"],
    ])
    expect(records).toEqual([{ account: "0xc", held: { portal: P } }])
  })
})
