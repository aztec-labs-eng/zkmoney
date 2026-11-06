// @vitest-environment node
/** What the recent people read: the newest transfers merged with the feed's, and every request. */
import { describe, expect, it, vi } from "vitest"
import {
  memoryStore,
  type PaymentRequest,
  type RecordSet,
  type Requests,
  type SipaDeposit,
  type SipaDeposits,
  type Transaction,
  type Transfers,
  type WithdrawalRecord,
  type Withdrawals,
} from "@obsidion/front-core"
import { contactActivity } from "../../../src/ui/activity/feedSources"

const set = <R>(records: R[], loaded = true) => ({ records, loaded, failed: false })
const row = (id: string) => ({ id } as Transaction)

describe("contactActivity", () => {
  it("merges the newest transfers with the feed's, and passes the other records through", () => {
    const query = vi.fn(() => memoryStore(set([row("a"), row("b")])))
    const requests = [{ id: "r1" }] as PaymentRequest[]
    const deposits = [{ sipaAddress: "0xd" }] as unknown as SipaDeposit[]
    const burns = [{ localId: "w1" }] as WithdrawalRecord[]
    const sources = contactActivity(
      { query } as unknown as Transfers,
      { transfers: memoryStore(set([row("b"), row("c")])) },
      { view: memoryStore(requests) } as unknown as Requests,
      { list: memoryStore({ records: burns, hydrated: true }) } as unknown as Withdrawals,
      { view: memoryStore(set(deposits)) } as unknown as SipaDeposits,
    ).get()
    expect(query).toHaveBeenCalledWith("time", { reverse: true, limit: 100 })
    expect(sources.transactions?.map((t) => t.id)).toEqual(["a", "b", "c"])
    expect([sources.requests, sources.sipaDeposits, sources.withdrawals]).toEqual([
      requests,
      deposits,
      burns,
    ])
  })

  it.each([
    ["while the transfers load", { records: [], loaded: false, failed: false }, false],
    ["once they load", { records: [], loaded: true, failed: false }, true],
    ["once their read fails", { records: [], loaded: false, failed: true }, true],
  ])("reports hydrated %s", (_, read, hydrated) => {
    const sources = contactActivity(
      { query: () => memoryStore<RecordSet<Transaction>>(read) } as unknown as Transfers,
      { transfers: memoryStore(set<Transaction>([])) },
      { view: memoryStore([]) } as unknown as Requests,
      { list: memoryStore({ records: [], hydrated: true }) } as unknown as Withdrawals,
      { view: memoryStore(set<SipaDeposit>([])) } as unknown as SipaDeposits,
    ).get()
    expect(sources.hydrated).toBe(hydrated)
  })
})
