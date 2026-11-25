/** The donation links store: its one Transition, and the records an older version saved. */
import { describe, expect, it } from "vitest"
import {
  createDonationLinks,
  donationLinkTransition,
  type DonationLinkRecord,
} from "../../../src/engine/donations/donationLinks"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { encodeRecord, loadRecords } from "../../../src/engine/store/persistentStore"

const LINK: DonationLinkRecord = {
  seed: `0x${"01".repeat(16)}`,
  secretKey: `0x${"02".repeat(32)}`,
  recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
  title: "SEAL",
  operationId: "donation-link_1",
  createdAt: 1,
}
const HASH = `0x${"0a".repeat(32)}`
const OTHER = `0x${"0b".repeat(32)}`

describe("donationLinkTransition", () => {
  const sent = { ...LINK, txHash: HASH }
  it.each([
    ["sent", "no hash", LINK, { ...LINK, txHash: HASH }],
    ["sent", "the same hash", sent, undefined],
    ["sent", "another hash", { ...LINK, txHash: OTHER }, undefined],
    ["dropped", "no hash", LINK, undefined],
    ["dropped", "the same hash", sent, LINK],
    ["dropped", "another hash", { ...LINK, txHash: OTHER }, undefined],
  ] as const)("%s of a hash, to a link with %s", (type, _, link, next) => {
    expect(donationLinkTransition(link, { type, txHash: HASH })).toEqual(next)
  })
})

describe("createDonationLinks", () => {
  it("reads a version 1 record as it is, and lists it", async () => {
    const backend = memoryBackend()
    const db = openDatabase(backend).scoped("ns")
    await db.write(async (w) => {
      w.put("acct/meta/donationLinks", "1")
      w.put(`acct/donationLinks/${LINK.seed}`, encodeRecord(LINK))
    })
    const links = createDonationLinks({ db })
    expect(await loadRecords(links.view)).toEqual([LINK])
  })

  it("resolves an ignored hash to the link as it stands", async () => {
    const links = createDonationLinks({ db: openDatabase(memoryBackend()).scoped("ns") })
    await links.add(LINK)
    expect(await links.apply(LINK.seed, { type: "sent", txHash: HASH })).toEqual({
      ...LINK,
      txHash: HASH,
    })
    expect((await links.apply(LINK.seed, { type: "sent", txHash: OTHER }))?.txHash).toBe(HASH)
  })
})
