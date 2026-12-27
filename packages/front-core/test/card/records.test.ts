import { afterEach, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { createCardGateway, type CardSession } from "../../src/engine/card/gateway"
import { createCardQueries } from "../../src/engine/card/queries"
import { service } from "../../src/engine/runtime/service"
import { queries } from "../../src/engine/runtime/query"
import { memoryStore } from "../../src/engine/store/store"

const id = "d1a6f0a4-8000-4000-8000-000000000001"
const token = "session-token"
const transaction = "d1a6f0a4-8000-4000-8000-000000000002"
const record = {
  id,
  status: "unknown",
  local_revision: "2",
  updated_at: "2026-12-18T10:00:00.000Z",
}
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})
function fixture() {
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    Response.json(
      new URL(String(url)).pathname === "/card/applications"
        ? [record]
        : [{ ...record, transaction_id: transaction }],
    ),
  )
  const gateway = createCardGateway(
    {
      url: "https://card.example",
      audience: "wallet",
      chain: "31337",
      program: "program",
      signingPublicKey: new Uint8Array(32),
    },
    fetcher,
    Date.now,
  )
  let resolve!: (value: CardSession) => void
  const session = service(
    "test.card.session",
    { from: [], retry: "manual" },
    () =>
      new Promise<CardSession>((done) => {
        resolve = done
      }),
  )
  cleanups.push(() => session.close())
  const card = createCardQueries(
    queries({ pace: createPace(), visible: memoryStore(true), now: Date.now }),
    gateway,
    session,
  )
  const ready = () =>
    resolve({
      token,
      expiresIn: 900,
      holderId: id,
      authVersion: "1",
      generationId: id,
      generation: "0",
      profile: "initial_v1",
    })
  return { card, fetcher, ready }
}

it("waits for authenticated authority and reads owned lifecycle records without a mutation", async () => {
  const f = fixture()
  const applications = f.card.applications.read()
  const disputes = f.card.disputes.read()
  await Promise.resolve()
  expect(f.fetcher).not.toHaveBeenCalled()
  f.ready()
  await expect(applications).resolves.toEqual([record])
  await expect(disputes).resolves.toEqual([{ ...record, transaction_id: transaction }])
  expect(f.fetcher).toHaveBeenCalledTimes(2)
  for (const [, init] of f.fetcher.mock.calls) {
    const authorization = `Bearer ${token}`
    expect(new Headers(init?.headers).get("Authorization")).toBe(authorization)
    expect(init?.method ?? "GET").toBe("GET")
    expect(init?.body).toBeUndefined()
  }
})

it("preserves a saved application after a failed refresh and accepts a later correction status", async () => {
  const f = fixture()
  f.ready()
  await f.card.applications.read()
  f.fetcher.mockResolvedValueOnce(new Response("", { status: 503 }))
  f.card.applications.refresh()
  await expect(f.card.applications.read()).rejects.toMatchObject({ code: "card.requestFailed" })
  expect(f.card.applications.get()).toMatchObject({
    status: "ready",
    value: [record],
    error: expect.anything(),
  })
  f.fetcher.mockResolvedValueOnce(
    Response.json([{ ...record, status: "correction", local_revision: "3" }]),
  )
  f.card.applications.refresh()
  await expect(f.card.applications.read()).resolves.toMatchObject([
    { id, status: "correction", local_revision: "3" },
  ])
  expect(f.card.applications.get().error).toBeUndefined()
})

it("rejects malformed safe records rather than presenting successful empty history", async () => {
  const f = fixture()
  f.ready()
  f.fetcher.mockResolvedValueOnce(
    Response.json([{ ...record, transaction_id: "not-an-owned-uuid" }]),
  )
  await expect(f.card.disputes.read()).rejects.toMatchObject({ code: "card.requestFailed" })
  expect(f.card.disputes.get().status).toBe("failed")
})
