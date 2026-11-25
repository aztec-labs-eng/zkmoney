/** The creator's draft check, its flow's state, and the links it saves before announcing. */
import { describe, expect, it, vi } from "vitest"
import {
  createDonationLinks,
  createOperations,
  loadRecords,
  memoryBackend,
  openDatabase,
  type DonationLinkRecord,
  type OperationRecord,
} from "@obsidion/front-core/headless"
import { hexToBytes } from "viem"
import { selectDonationDraft } from "../../../src/flows/donate/donationDraft"
import {
  newDonationTransition,
  dropFailedTxHash,
  openNewDonationFlow,
  saveDonationTxHash,
  selectDonationLinks,
  type NewDonationState,
} from "../../../src/flows/donate/donationLinkCreation"
import { shortDonationUrl } from "../../../src/flows/shortLinks"

const ADDRESS = "0x12f61ab980c463c3ecf53fad0611ea385d15b866"
const DRAFT = { address: ADDRESS, title: "SEAL", terms: "" }
const CARD = "https://card.example"

describe("selectDonationDraft", () => {
  it("makes a link from a checksummed address, a title and optional https terms", () => {
    expect(selectDonationDraft({ address: ` ${ADDRESS} `, title: "Fund", terms: "" }).link).toEqual(
      {
        recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
        title: "Fund",
      },
    )
  })

  it("names each field a link can't carry", () => {
    const zero = `0x${"0".repeat(40)}`
    expect(selectDonationDraft({ address: zero, title: "", terms: "http://x.org" })).toEqual({
      wrong: { address: true, title: true, terms: true },
    })
  })
})

describe("newDonationTransition", () => {
  const start: NewDonationState = { shown: true, saving: true, publishing: [] }

  it("takes the next draft once a link is saved, and keeps the problems shown when it is not", () => {
    expect(newDonationTransition(start, { type: "saved", ok: true })).toMatchObject({
      shown: false,
      saving: false,
    })
    expect(newDonationTransition(start, { type: "saved", ok: false })).toMatchObject({
      shown: true,
      saving: false,
    })
  })

  it("runs one announce per link at a time", () => {
    const once = newDonationTransition(start, { type: "publishing", seed: "0xa" })
    expect(newDonationTransition(once, { type: "publishing", seed: "0xa" })).toBe(once)
    expect(newDonationTransition(once, { type: "published", seed: "0xa" }).publishing).toEqual([])
  })
})

/** The creator's flow over an account's database, announcing through `publish`. */
function creator(publish: (link: DonationLinkRecord) => Promise<void>) {
  const db = openDatabase(memoryBackend()).scoped("acct-1")
  const reports: string[] = []
  let at = 0
  const flow = openNewDonationFlow({
    links: createDonationLinks({ db }),
    publish,
    drop: async () => {},
    now: () => ++at,
    errors: { report: (_e, context) => void reports.push(context) },
  })
  flow.start(new AbortController().signal)
  /** The links as a fresh store over the same database reads them: a reload's. */
  const reloaded = () => loadRecords(createDonationLinks({ db }).view)
  return { flow, reloaded, reports }
}

describe("the creator's flow", () => {
  it("saves the link, key and all, before its announce goes out", async () => {
    const saved: (readonly DonationLinkRecord[])[] = []
    const announced: DonationLinkRecord[] = []
    const { flow, reloaded } = creator(async (link) => {
      saved.push(await reloaded())
      announced.push(link)
    })
    expect(await flow.create(DRAFT)).toBe(true)
    await vi.waitFor(() => expect(announced).toHaveLength(1))
    expect(saved).toEqual([announced])
    expect(announced[0]).toMatchObject({
      recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
      title: "SEAL",
    })
  })

  it("saves nothing for a draft a link can't carry", async () => {
    const { flow, reloaded } = creator(async () => {})
    expect(await flow.create({ ...DRAFT, title: "" })).toBe(false)
    expect(await reloaded()).toEqual([])
  })

  it("lists every link after a reload, newest first, with its URL and its announce's state", async () => {
    const { flow, reloaded } = creator(async () => {})
    await flow.create(DRAFT)
    await flow.create({ ...DRAFT, title: "Second" })
    const links = await reloaded()
    const settled = {
      operationId: links[1]!.operationId,
      state: "settled",
    } as OperationRecord
    expect(selectDonationLinks(links, [settled], [], CARD)).toEqual([
      {
        seed: links[0]!.seed,
        title: "Second",
        url: shortDonationUrl(CARD, hexToBytes(links[0]!.seed)),
        status: "unpublished",
      },
      {
        seed: links[1]!.seed,
        title: "SEAL",
        url: shortDonationUrl(CARD, hexToBytes(links[1]!.seed)),
        status: "published",
      },
    ])
  })

  it("shows a link publishing while its announce runs, before its operation is written", () => {
    const link = { seed: `0x${"01".repeat(16)}`, operationId: "op" } as DonationLinkRecord
    expect(selectDonationLinks([link], [], [link.seed], CARD)[0]?.status).toBe("publishing")
  })

  it("announces a failed link again under the same key and operation", async () => {
    const announced: DonationLinkRecord[] = []
    const { flow, reports } = creator(async (link) => {
      announced.push(link)
      if (announced.length === 1) throw new Error("node down")
    })
    await flow.create(DRAFT)
    await vi.waitFor(() => expect(flow.state.get().publishing).toEqual([]))
    flow.publish(announced[0]!.seed)
    await vi.waitFor(() => expect(announced).toHaveLength(2))
    expect(announced[1]).toEqual(announced[0])
    expect(reports).toEqual(["donation-link:create"])
  })
})

describe("an announce's hash", () => {
  const HASH = `0x${"0a".repeat(32)}`
  const LINK: DonationLinkRecord = {
    seed: `0x${"01".repeat(16)}`,
    secretKey: `0x${"02".repeat(32)}`,
    recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
    title: "SEAL",
    operationId: "donation-link_1",
    createdAt: 1,
  }

  /** A link whose announce began, over one account database; `reload` reads it as a new page would. */
  async function begun() {
    const db = openDatabase(memoryBackend()).scoped("acct-1")
    const stores = () => ({
      db,
      operations: createOperations({ db, now: () => 2 }),
      links: createDonationLinks({ db }),
    })
    const page = stores()
    await page.links.add(LINK)
    await page.operations.begin({
      operationId: LINK.operationId,
      flow: "donation-link",
      summary: "",
    })
    const reload = async () => {
      const { operations, links } = stores()
      const [records, ops] = await Promise.all([
        loadRecords(links.view),
        loadRecords(operations.view),
      ])
      return { records, ops, rows: selectDonationLinks(records, ops, [], CARD) }
    }
    return { page, reload }
  }

  it("is saved on the link and its operation in one write, and a reload before the settle finds both", async () => {
    const { page, reload } = await begun()
    await saveDonationTxHash(page, LINK)(HASH)
    const { records, ops, rows } = await reload()
    expect(records[0]?.txHash).toBe(HASH)
    expect(ops[0]).toMatchObject({ state: "sent", txHash: HASH })
    expect(rows[0]?.status).toBe("publishing")
  })

  it("is not replaced by another, and nothing of the other commits", async () => {
    const { page, reload } = await begun()
    await saveDonationTxHash(page, LINK)(HASH)
    await expect(saveDonationTxHash(page, LINK)(`0x${"0b".repeat(32)}`)).rejects.toThrow()
    const { records, ops } = await reload()
    expect([records[0]?.txHash, ops[0]?.txHash]).toEqual([HASH, HASH])
  })

  it("keeps a link published, with no Publish again, once its settled operation is swept", async () => {
    const { page, reload } = await begun()
    await saveDonationTxHash(page, LINK)(HASH)
    await page.operations.apply(LINK.operationId, { type: "settled", txHash: HASH, at: 3 })
    await page.operations.remove(LINK.operationId)
    const { ops, rows } = await reload()
    expect(ops).toEqual([])
    expect(rows[0]?.status).toBe("published")
  })

  it("lets a dropped announce be published again, saving the new hash under the same seed and URL", async () => {
    const { page, reload } = await begun()
    await saveDonationTxHash(page, LINK)(HASH)
    await page.operations.apply(LINK.operationId, { type: "failed", cause: "dropped", at: 3 })
    const dropped = await reload()
    expect(dropped.rows[0]?.status).toBe("unpublished")
    const again = `0x${"0b".repeat(32)}`
    const flow = openNewDonationFlow({
      links: page.links,
      drop: (link) => dropFailedTxHash(page, link),
      publish: async (link) => {
        await page.operations.begin({
          operationId: link.operationId,
          flow: "donation-link",
          summary: "",
        })
        await saveDonationTxHash(page, link)(again)
      },
      now: () => 4,
      errors: { report: () => {} },
    })
    flow.start(new AbortController().signal)
    flow.publish(LINK.seed)
    await vi.waitFor(() => expect(flow.state.get().publishing).toEqual([]))
    const { records, ops, rows } = await reload()
    expect(records).toEqual([{ ...LINK, txHash: again }])
    expect(ops[0]).toMatchObject({ operationId: LINK.operationId, state: "sent", txHash: again })
    expect(rows[0]).toMatchObject({ url: dropped.rows[0]?.url, status: "publishing" })
  })
})
