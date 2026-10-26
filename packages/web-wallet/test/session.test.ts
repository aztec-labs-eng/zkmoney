import { afterEach, describe, expect, it } from "vitest"
import { createActivity, createMemoryKv, prefixedKv, type KvStore } from "@obsidion/front-core"
import { closeSession, openSession, openedSession, session } from "../src/platform/session"

const account = (id: string | null) => ({ id, prefix: id ? `${id}.` : "" })

const token = {
  address: "0xt",
  name: "USD",
  symbol: "USD",
  decimals: 6,
  logo: "",
  amount: 1,
  price: 1,
}
const pending = (id: string) => ({
  id,
  operationId: id,
  action: "send" as const,
  token,
  amountAtomic: 1_000_000n,
  timestamp: 1,
  status: "pending" as const,
  txHash: "",
})

/** A row another writer saves under an account's namespace. */
const commitRow = (kv: KvStore, prefix: string, id: string) =>
  createActivity({ kv: prefixedKv(kv, prefix), networkId: () => undefined }).insertPending(
    pending(id),
  )

afterEach(closeSession)

describe("openSession", () => {
  it("keeps each account's rows under its namespace", async () => {
    const kv = createMemoryKv()
    await openSession(account("a"), kv).activity.insertPending(pending("op-a"))
    expect(kv.getItem("a.acct/activity/op-a")).not.toBeNull()
    closeSession()
    expect(openSession(account("b"), kv).activity.rows.get()).toEqual([])
  })

  it("returns the open session for the same account", () => {
    const kv = createMemoryKv()
    const first = openSession(account("a"), kv)
    expect(openSession(account("a"), kv)).toBe(first)
    expect(session()).toBe(first)
  })

  it("keeps an account's session open when another account signs in: the page reloads first", () => {
    const kv = createMemoryKv()
    const a = openSession(account("a"), kv)
    expect(openSession(account("b"), kv)).toBe(a)
    expect(openedSession.get()).toBe(a)
  })

  it("replaces the anonymous session with the first account's, and the old one stops hearing", async () => {
    const kv = createMemoryKv()
    const anonymous = openSession(account(null), kv)
    await anonymous.activity.ready
    const a = openSession(account("a"), kv)
    expect(a).not.toBe(anonymous)
    expect(session()).toBe(a)
    await commitRow(kv, "", "op-late")
    expect(anonymous.activity.rows.get()).toEqual([])
  })

  it("hears its namespace until it closes, then throws on every read", async () => {
    const kv = createMemoryKv()
    const open = openSession(account("a"), kv)
    await open.activity.ready
    await commitRow(kv, "a.", "op-1")
    expect(open.activity.rows.get().map((r) => r.id)).toEqual(["op-1"])
    closeSession()
    await commitRow(kv, "a.", "op-2")
    expect(open.activity.rows.get().map((r) => r.id)).toEqual(["op-1"])
    expect(session).toThrow()
  })
})
