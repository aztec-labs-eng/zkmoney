import { describe, expect, it, vi } from "vitest"
import {
  createContacts,
  createTransfers,
  memoryBackend,
  openDatabase,
  scannedRow,
  type Contact,
  type TokenTransaction,
} from "@obsidion/front-core/headless"
import { notUpgradedTags } from "../../../src/flows/contacts/notUpgradedTags"

/** A session whose Registry answers each tag with `answers[tag]`, rejecting on an Error. */
function session(
  answers: Record<string, unknown>,
  updateL2Address = vi.fn(async (): Promise<string[]> => []),
) {
  const tagResolution = (tag: string) => ({
    read: async () => {
      const answer = answers[tag]
      if (answer instanceof Error) throw answer
      return answer
    },
  })
  return {
    session: {
      page: { chain: { tagResolution } },
      contacts: { ready: Promise.resolve(), updateL2Address },
      transfers: { ready: Promise.resolve() },
      db: { write: (fn: (w: object) => Promise<unknown>) => fn({}) },
    } as never,
    updateL2Address,
  }
}

describe("notUpgradedTags", () => {
  it("names the tags still on a retired rollup", async () => {
    const { session: open } = session({
      alice: { status: "staleRollup" },
      bob: { status: "notFound" },
    })
    expect(await notUpgradedTags(open, ["alice", "bob"])).toEqual(["alice"])
  })

  it("gives a tag that resolves its new address in the book", async () => {
    const { session: open, updateL2Address } = session({
      alice: { status: "resolved", l2Address: "0x01" },
    })
    expect(await notUpgradedTags(open, ["alice"])).toEqual([])
    expect(updateL2Address).toHaveBeenCalledWith("alice", "0x01", expect.anything())
  })

  it("reads a failed lookup or a failed book write as upgraded", async () => {
    const { session: open } = session(
      { alice: new Error("offline"), bob: { status: "resolved", l2Address: "0x02" } },
      vi.fn(async () => {
        throw new Error("book closed")
      }),
    )
    expect(await notUpgradedTags(open, ["alice", "bob"])).toEqual([])
  })

  describe("over the book and the transfers", () => {
    const OLD = `0x${"0d".repeat(32)}`
    const NOW = `0x${"22".repeat(32)}`
    const token = {
      address: "0xt",
      name: "USD",
      symbol: "USD",
      decimals: 6,
      logo: "",
      amount: 0,
      price: 1,
    }

    async function book(alice: Contact) {
      const db = openDatabase(memoryBackend())
      const contacts = createContacts({ db, now: () => 0 })
      const transfers = createTransfers({ db, now: () => 0 })
      await contacts.addEntry(alice)
      await transfers.record(
        scannedRow({
          action: "receive",
          txHash: "0x01",
          from: "alice",
          senderL2Address: OLD,
          to: "me",
          token,
          amountAtomic: 1n,
          timestamp: 1,
          networkId: "net",
        }),
      )
      const tagResolution = () => ({ read: async () => ({ status: "resolved", l2Address: NOW }) })
      const visit = async (over: Partial<typeof transfers> = {}) => {
        const open = {
          page: { chain: { tagResolution } },
          contacts,
          transfers: { ...transfers, ...over },
          db,
        }
        expect(await notUpgradedTags(open as never, ["alice"])).toEqual([])
        const [healed] = await contacts.all()
        const [row] = (await transfers.all()) as TokenTransaction[]
        return { healed, from: row.from }
      }
      return visit
    }

    const account = async (alice: Contact) => (await book(alice))()

    const alice: Contact = { name: "alice", tag: "alice", address: OLD, addressKind: "aztec-l2" }

    it("takes a scanned code's tag off its address's receives, and retires nothing", async () => {
      const { healed, from } = await account({ ...alice, provenance: "qr-scan", verified: false })
      expect(healed).toMatchObject({ address: NOW, verified: true })
      expect(healed.retiredAddresses).toBeUndefined()
      expect(from).toBe(OLD)
    })

    it("takes the tag off the receives of an address an older build retired for a scanned code", async () => {
      const { healed, from } = await account({
        ...alice,
        address: NOW,
        retiredAddresses: [OLD],
        provenance: "qr-scan",
        verified: false,
      })
      expect(healed).toMatchObject({ address: NOW, verified: true })
      expect(healed.retiredAddresses).toBeUndefined()
      expect(from).toBe(OLD)
    })

    it("moves nothing when the receives can't give the tag up, and finishes on the next visit", async () => {
      const visit = await book({ ...alice, provenance: "qr-scan", verified: false })
      const failed = await visit({
        untag: async () => {
          throw new Error("disk full")
        },
      })
      expect(failed.healed).toMatchObject({ address: OLD, verified: false })
      expect(failed.from).toBe("alice")
      const healed = await visit()
      expect(healed.healed).toMatchObject({ address: NOW, verified: true })
      expect(healed.from).toBe(OLD)
    })

    it("keeps a vouched contact's receives under its tag, and retires its old address", async () => {
      const { healed, from } = await account(alice)
      expect(healed).toMatchObject({ address: NOW, retiredAddresses: [OLD] })
      expect(from).toBe("alice")
    })
  })
})
