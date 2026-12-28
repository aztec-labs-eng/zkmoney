// The queued payment the app keeps with the account's records, so a restart that drops it says so.
import { memoryBackend, openDatabase } from "@obsidion/front-core/headless"
import { expect, it } from "vitest"
import { openQueued } from "../src/app/queued"

const BOB = { kind: "send", amount: "5", tag: "bob" } as const

it("says a payment an earlier page kept queued on the next page alone, until the app asks for one", async () => {
  const db = openDatabase(memoryBackend())
  await (await openQueued(db)).hold(BOB)
  const next = await openQueued(db)
  expect(next.dropped.get()).toEqual(BOB)
  expect((await openQueued(db)).dropped.get()).toBeUndefined()
  await next.asked()
  expect(next.dropped.get()).toBeUndefined()
})

it("says a dropped send to a request link with the account the link was made for", async () => {
  const db = openDatabase(memoryBackend())
  const paid = { ...BOB, requestId: "0x01", requesterPin: "0x0b" }
  await (await openQueued(db)).hold(paid)
  expect((await openQueued(db)).dropped.get()).toEqual(paid)
})

it("says a dropped withdrawal with the part of it that lands as ETH", async () => {
  const db = openDatabase(memoryBackend())
  const paid = { kind: "withdraw", amount: "30.00", address: "0x1f", gas: "5" } as const
  await (await openQueued(db)).hold(paid)
  expect((await openQueued(db)).dropped.get()).toEqual(paid)
  await db.write(async (w) => w.put("mobile/queued", JSON.stringify({ ...paid, gas: "5.5" })))
  expect((await openQueued(db)).dropped.get()).toBeUndefined()
})

it("says a dropped move to or from Savings", async () => {
  const db = openDatabase(memoryBackend())
  const move = { kind: "moveSavings", amount: "25" } as const
  await (await openQueued(db)).hold(move)
  expect((await openQueued(db)).dropped.get()).toEqual(move)
})

it("never says a withdrawal from Investments, whose amount is ETH, as a dropped payment", async () => {
  const db = openDatabase(memoryBackend())
  const kept = { kind: "investWithdraw", amount: "0.05", address: "0x1f" }
  await db.write(async (w) => w.put("mobile/queued", JSON.stringify(kept)))
  expect((await openQueued(db)).dropped.get()).toBeUndefined()
})

it("keeps no payment the person cancelled, or one the app asked for", async () => {
  const db = openDatabase(memoryBackend())
  const first = await openQueued(db)
  await first.hold(BOB)
  await first.forget()
  const second = await openQueued(db)
  expect(second.dropped.get()).toBeUndefined()
  await second.hold(BOB)
  await second.asked()
  expect((await openQueued(db)).dropped.get()).toBeUndefined()
})

it("opens the account with nothing to say when the kept payment cannot be read", async () => {
  const db = openDatabase(memoryBackend())
  await db.write(async (w) => w.put("mobile/queued", "{not json"))
  expect((await openQueued(db)).dropped.get()).toBeUndefined()
  await db.write(async (w) => w.put("mobile/queued", JSON.stringify({ kind: "swap", amount: 5 })))
  expect((await openQueued(db)).dropped.get()).toBeUndefined()
  await db.write(async (w) =>
    w.put("mobile/queued", JSON.stringify({ kind: "withdraw", amount: "10", chainId: "8453" })),
  )
  expect((await openQueued(db)).dropped.get()).toBeUndefined()
  await db.write(async (w) =>
    w.put("mobile/queued", JSON.stringify({ kind: "withdraw", amount: "10", chainId: 0 })),
  )
  expect((await openQueued(db)).dropped.get()).toBeUndefined()
})

it("keeps a dropped bridged withdrawal's chainId", async () => {
  const db = openDatabase(memoryBackend())
  const withdrawal = { kind: "withdraw", amount: "10", address: "0xabc", chainId: 8453 } as const
  await (await openQueued(db)).hold(withdrawal)
  expect((await openQueued(db)).dropped.get()).toEqual(withdrawal)
})
