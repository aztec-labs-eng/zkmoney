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
