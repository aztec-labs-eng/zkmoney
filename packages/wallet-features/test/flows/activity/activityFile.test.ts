import { describe, expect, it } from "vitest"
import {
  activityCsvFileName,
  type Feed,
  type Session,
  type Transaction,
} from "@obsidion/front-core/headless"
import { activityFile } from "../../../src/flows/activity/activityFile"

const NOW = Date.UTC(2026, 11, 31, 12)
const PROFILE = {
  walletToken: { symbol: "DAI", decimals: 18 },
  chainName: () => "",
  readsFills: false,
  now: NOW,
}

const sent = (txHash: string) =>
  ({
    action: "send",
    emailPaymentAction: "send",
    status: "success",
    timestamp: NOW,
    txHash,
    token: { symbol: "DAI", decimals: 18 },
    amountAtomic: 10n ** 18n,
    toTag: "bob",
  } as unknown as Transaction)

const feed = {
  csv: {
    transactions: [sent("0xlisted")],
    items: [],
    moveBurns: new Map(),
    unburnedMoves: [],
    requests: [],
    bridgeIns: [],
  },
  savingsCsv: { moves: [], burns: new Map(), prices: new Map() },
} satisfies Pick<Feed, "csv" | "savingsCsv">

const session = {
  transfers: { all: async () => [sent("0xlisted"), sent("0xolder")] },
  reads: { transfers: { get: () => ({ records: [sent("0xmade")] }) } },
} as unknown as Pick<Session, "transfers" | "reads">

const hashes = (csv: string) => csv.match(/0x[a-z]+/g)

describe("activityFile", () => {
  it("holds every stored transfer once and the ones this device made, past the rows listed", async () => {
    const { name, csv } = await activityFile(session, feed, "main", PROFILE)
    expect(name).toBe(activityCsvFileName(new Date(NOW), "main"))
    expect(hashes(csv)).toEqual(["0xlisted", "0xolder", "0xmade"])
  })

  it("holds none of Main's transfers for Savings", async () => {
    const { name, csv } = await activityFile(session, feed, "savings", PROFILE)
    expect(name).toBe(activityCsvFileName(new Date(NOW), "savings"))
    expect(hashes(csv)).toBeNull()
  })
})
