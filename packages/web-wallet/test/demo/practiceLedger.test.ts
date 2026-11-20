// @vitest-environment-options {"url":"http://localhost/?=demo"}
import { createPace } from "@obsidion/core/cadence"
import { afterEach, expect, it, vi } from "vitest"
import { resolveBootConfig } from "../../src/config/env"
import { demoBootInput } from "../../src/app/practice/demoProfile"
import { recordPracticeMove } from "../../src/app/practice/recordPracticeMove"
import { recordPracticePayment } from "../../src/app/practice/recordPracticePayment"
import { seedPracticeWallet } from "../../src/app/practice/seedPracticeWallet"
import { closeWalletStore } from "../../src/platform/storage/walletStorage"
import { closeSession, openedSession } from "../../src/session/session"

vi.hoisted(() => vi.stubEnv("VITE_SIGNUP_DEMO", "true"))

const dollar = 10n ** 18n
const payment = { mode: "send", address: "0x1234", tag: "mira-demo", note: "" } as const

async function visit() {
  const boot = await resolveBootConfig(demoBootInput({}))
  closeSession()
  await closeWalletStore()
  await seedPracticeWallet(boot, createPace())
  return openedSession.get()!
}

afterEach(async () => {
  vi.restoreAllMocks()
  closeSession()
  await closeWalletStore()
})

it("serializes competing payments and Savings moves against the same Main balance", async () => {
  const session = await visit()
  const holding = session.savingsLine.get().lines[0]!
  const atomic = 60n * dollar + 1n
  const outcomes = await Promise.allSettled([
    recordPracticePayment(session, { ...payment, atomic }),
    recordPracticeMove(session, holding, "in", atomic),
  ])
  expect(outcomes.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"])
  expect(session.balances.view.get().main?.atomic).toBe(100n * dollar - atomic)
  const sends = (await session.transfers.all()).filter((row) => row.id.startsWith("practice-"))
  const moves = session.moves.view.get().records.filter((row) => row.id.startsWith("practice-"))
  expect(sends.length + moves.length).toBe(1)
  expect(session.savingsLine.get().lines[0]?.shares).toBe(
    25n * dollar + BigInt(moves.length) * atomic,
  )
})

it("rolls back a staged balance when a payment or second Savings balance fails", async () => {
  const session = await visit()
  const before = await session.transfers.all()
  const holding = session.savingsLine.get().lines[0]!
  vi.spyOn(session.transfers, "record").mockRejectedValueOnce(new Error("write failed"))
  await expect(recordPracticePayment(session, { ...payment, atomic: 1n })).rejects.toThrow(
    "write failed",
  )
  await expect(recordPracticeMove(session, holding, "out", 26n * dollar)).rejects.toThrow()
  expect(await session.transfers.all()).toEqual(before)
  expect(session.moves.view.get().records.filter((row) => row.id.startsWith("practice-"))).toEqual(
    [],
  )
  expect(session.balances.view.get().main?.atomic).toBe(100n * dollar)
  expect(session.savingsLine.get().lines[0]?.shares).toBe(25n * dollar)
})

it("settles an incoming request only once when two confirmations compete", async () => {
  const session = await visit()
  const pay = () =>
    recordPracticePayment(session, {
      ...payment,
      requestId: "req_demo_in",
      atomic: 24n * dollar,
    })
  const outcomes = await Promise.allSettled([pay(), pay()])
  expect(outcomes.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"])
  expect(session.balances.view.get().main?.atomic).toBe(76n * dollar)
  expect((await session.requests.all()).find((r) => r.id === "req_demo_in")?.status).toBe(
    "fulfilled",
  )
})

it("keeps the last atomic unit in storage while preserving numeric legacy reads", async () => {
  const session = await visit()
  const atomic = 3n * dollar + 1n
  await recordPracticePayment(session, { ...payment, atomic })
  await recordPracticePayment(session, { ...payment, mode: "request", atomic })
  expect(session.balances.view.get().main?.atomic).toBe(100n * dollar - atomic)
  const transfer = (await session.transfers.all()).find((r) => r.id.startsWith("practice-"))!
  expect(transfer).toMatchObject({ amountAtomic: atomic, token: { amount: 3 } })
  const request = (await session.requests.all()).find((r) => r.id.startsWith("practice-"))!
  expect(request).toMatchObject({ amountAtomic: String(atomic), amount: 3 })
  const rawTx = JSON.parse((await session.db.get("acct/transfers/" + transfer.id))!)
  expect(rawTx.token).not.toHaveProperty("amount")
  const rawRequest = JSON.parse((await session.db.get("acct/requests/" + request.id))!)
  expect(rawRequest).not.toHaveProperty("amount")
})
