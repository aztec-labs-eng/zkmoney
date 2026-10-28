/** A pot delivered in chat is tracked before the member opens it: its signatures, joins and status
 *  all key on the local link index, so a pot missing there is a pot nothing syncs. */
import { describe, expect, it, vi } from "vitest"
import { PotStatusStore, type PaymentRequest } from "@obsidion/front-core"
import { attachDeliveredPots, attachOwnPot } from "../../../../src/features/group/groupPot"
import { webStorage } from "../../../../src/platform/storage/WebStorageAdapter"
import { listLinkRecords, type DraftStorage } from "../../../../src/features/paylink/linkRecords"
import { potLinkRequestId } from "../../../../src/features/paylink/potDraft"

const ME = "0x" + "1".padStart(64, "0")
const OTHER = "0x" + "2".padStart(64, "0")

vi.mock("../../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ address: ME, handle: "me" }),
}))
vi.mock("../../../../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: (fragment: string) => ({
    name: "Flights",
    members: (fragment.startsWith("lead")
      ? [ME, OTHER]
      : fragment.startsWith("mine")
      ? [OTHER, ME]
      : [OTHER]
    ).map((a) => ({
      toString: () => a,
    })),
  }),
}))

vi.mock("../../../../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async (fragment: string) => ({ toString: () => `0xpot-${fragment}` }),
}))

function local(): DraftStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

const delivered = (draftId: string, fragment: string, over: Partial<PaymentRequest> = {}) =>
  ({
    id: potLinkRequestId(draftId),
    contactTag: "alice",
    amount: 0,
    asset: "zkUSD",
    direction: "incoming",
    status: "pending",
    createdAt: 2000,
    kind: "contact",
    link: `https://w/pots/pot#${fragment}`,
    potKind: "pot",
    ...over,
  } as PaymentRequest)

describe("attachDeliveredPots", () => {
  it("indexes a delivered pot that lists this wallet, and only that one", () => {
    const storage = local()
    const rows = [
      delivered("1700000000-aa", "mine-1"),
      delivered("1700000000-bb", "theirs-1"),
      delivered("1700000000-cc", "mine-group", { potKind: "group" }),
    ]
    expect(attachDeliveredPots(rows, storage)).toBe(true)
    expect(listLinkRecords(storage).map((r) => [r.fragment, r.flavor, r.role])).toEqual([
      ["mine-1", "split", "opened"],
    ])
    // Already indexed: nothing new, and the record is left as it was.
    expect(attachDeliveredPots(rows, storage)).toBe(false)
  })

  it("starts a recent pot from an empty read, so adds before the first read are news", async () => {
    const storage = local()
    const now = Date.now()
    attachDeliveredPots(
      [
        delivered("1700000000-dd", "mine-new", { createdAt: now - 60_000 }),
        delivered("1700000000-ee", "mine-old", { createdAt: now - 30 * 24 * 60 * 60 * 1000 }),
      ],
      storage,
    )
    await vi.waitFor(async () =>
      expect(await PotStatusStore.get(webStorage).get("0xpot-mine-new")).toMatchObject({
        fragment: "mine-new",
        memberCount: 2,
        added: ["0", "0"],
        ran: [],
      }),
    )
    expect(await PotStatusStore.get(webStorage).get("0xpot-mine-old")).toBeNull()
  })
})

describe("attachOwnPot", () => {
  it("holds a pot this wallet shared from another device as created when it sits in slot 0", () => {
    const storage = local()
    expect(attachOwnPot("https://w/pots/pot#lead-1", storage)).toEqual({ inserted: true })
    expect(attachOwnPot("https://w/pots/pot#mine-2", storage)).toEqual({ inserted: true })
    expect(
      listLinkRecords(storage)
        .map((r) => [r.fragment, r.role])
        .sort(),
    ).toEqual([
      ["lead-1", "created"],
      ["mine-2", "opened"],
    ])
    // The sending device already holds it.
    expect(attachOwnPot("https://w/pots/pot#lead-1", storage)).toEqual({ inserted: false })
  })

  it("leaves an old pot read back from history unseeded, so its past activity is not news", async () => {
    const storage = local()
    attachOwnPot("https://w/pots/pot#lead-new", storage, Date.now() - 60_000)
    attachOwnPot("https://w/pots/pot#lead-old", storage, Date.now() - 30 * 24 * 60 * 60 * 1000)
    await vi.waitFor(async () =>
      expect(await PotStatusStore.get(webStorage).get("0xpot-lead-new")).toMatchObject({
        fragment: "lead-new",
      }),
    )
    expect(await PotStatusStore.get(webStorage).get("0xpot-lead-old")).toBeNull()
  })

  it("adds nothing for a pot this wallet is not in, or a link with no fragment", () => {
    const storage = local()
    expect(attachOwnPot("https://w/pots/pot#theirs-1", storage)).toBeNull()
    expect(attachOwnPot("https://w/pots/pot", storage)).toBeNull()
    expect(listLinkRecords(storage)).toEqual([])
  })
})
