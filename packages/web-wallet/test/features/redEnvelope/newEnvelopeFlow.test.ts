import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  memoryStore,
  type RecordSet,
  type RedEnvelopeRecord,
  type RedEnvelopes,
} from "@obsidion/front-core"
import {
  decodeLinkFragment,
  encodeLinkFragment,
  encodeRedEnvelopeInline,
  LinkKind,
  SHARE_UNIT,
  type RedEnvelopeParams,
} from "@obsidion/sdk"
import {
  sessionRedEnvelope,
  type OpenedRedEnvelope,
  type SessionRedEnvelope,
  type SessionRedEnvelopeDeps,
} from "../../../src/features/redEnvelope/redEnvelopeReads"
import { openNewEnvelopeFlow } from "../../../src/features/redEnvelope/NewEnvelopeScreen/newEnvelopeFlow"
import { operationRecord, testSession } from "../../support/operations"

/** A session red envelope over the test page's queries, with nothing to read or sign unless a test gives it. */
const envelopeOver = (deps: Partial<SessionRedEnvelopeDeps>) =>
  sessionRedEnvelope({
    query: testSession().page.query,
    read: () => Promise.reject(new WalletError("invariant", "no reads in this test")),
    signer: null,
    operator: null,
    envelopes: null,
    now: () => 0,
    seconds: memoryStore(0).readonly,
    ...deps,
  })

const TOKEN = {
  address: "0x01",
  name: "Dai",
  symbol: "DAI",
  decimals: 18,
  logo: "",
  price: 1,
  amount: 0,
}
/** An operation handle that keeps the rows it is given. */
const handle = (operationId: string, rows: unknown[] = []) => ({
  operationId,
  sent: async () => {},
  transfer: async (row: unknown) => {
    rows.push(row)
  },
})

const TERMS: RedEnvelopeParams = {
  total: 888n * SHARE_UNIT,
  shares: 8,
  message: "Best wishes",
  ttlSeconds: 86_400,
}
const SEED = Uint8Array.from({ length: 16 }, (_, i) => i)

function flowOpening(open: SessionRedEnvelope["open"]) {
  const session = testSession()
  return openNewEnvelopeFlow({
    operations: session.operations,
    page: session.page,
    redEnvelope: { ...session.redEnvelope, open },
  })
}

const opened = async (): Promise<OpenedRedEnvelope> => ({
  link: { secret: new Fr(1n), classId: new Fr(5n), chainId: 1, rollupVersion: 1, seed: SEED },
  envelope: AztecAddress.fromNumberUnsafe(7),
  shortFragment: encodeLinkFragment(LinkKind.RedEnvelope, SEED),
  txHash: `0x${"ab".repeat(32)}`,
})

describe("openNewEnvelopeFlow", () => {
  it("opens the confirmed terms and keeps the envelope's short link", async () => {
    const asked: RedEnvelopeParams[] = []
    const flow = flowOpening((terms) => {
      asked.push(terms)
      return opened()
    })
    flow.confirm(TERMS)
    await flow.open()
    expect(asked).toEqual([TERMS])
    const url = flow.state.get().opened
    expect(url).toBeDefined()
    const short = decodeLinkFragment(url!.slice(url!.indexOf("#") + 1))
    expect(short).toMatchObject({ kind: LinkKind.RedEnvelope, seed: SEED })
    expect(flow.state.get().confirming).toBeUndefined()
  })

  it("refuses terms the contract would refuse before it opens anything", async () => {
    let calls = 0
    const flow = flowOpening(() => {
      calls++
      return opened()
    })
    const bad = { ...TERMS, total: 8n * SHARE_UNIT - 1n }
    flow.confirm(bad)
    await flow.open()
    expect(calls).toBe(0)
    expect(flow.state.get()).toMatchObject({
      confirming: bad,
      opening: false,
      error: "redEnvelope.invalidTerms",
    })
  })

  it("keeps the confirm sheet with the failure's code when the open fails", async () => {
    const flow = flowOpening(() => Promise.reject(new WalletError("tx.failed")))
    flow.confirm(TERMS)
    await flow.open()
    expect(flow.state.get()).toMatchObject({
      confirming: TERMS,
      opening: false,
      error: "tx.failed",
    })
    expect(flow.state.get().opened).toBeUndefined()
  })

  it("does not open twice while an open runs", async () => {
    let calls = 0
    const flow = flowOpening(() => {
      calls++
      return opened()
    })
    flow.confirm(TERMS)
    await Promise.all([flow.open(), flow.open()])
    expect(calls).toBe(1)
  })

  it("lists the open as an operation", async () => {
    const flow = flowOpening(opened)
    flow.confirm(TERMS)
    await flow.open()
    const record = testSession()
      .operations.view.get()
      .records.find((r) => r.flow === "red-envelope-open")
    expect(operationRecord(record?.operationId)).toBeDefined()
  })
})

describe("sessionRedEnvelope.open", () => {
  it("saves the envelope's record under its operation before the send, and files its row", async () => {
    const saved: RedEnvelopeRecord[] = []
    const envelopes: RedEnvelopes = {
      ready: Promise.resolve(),
      view: memoryStore<RecordSet<RedEnvelopeRecord>>({ records: [], loaded: true, failed: false })
        .readonly,
      put: async (record) => {
        saved.push(record)
      },
    }
    let savedAtSend: number | undefined
    const rows: unknown[] = []
    const session = testSession()
    const redEnvelope = envelopeOver({
      envelopes,
      operator: { session, rowBase: async () => ({ networkId: "test", token: TOKEN }) },
      now: () => 1_000,
      fakes: {
        async redEnvelopeOpen(_terms, save) {
          const created = await opened()
          await save(created)
          savedAtSend = saved.length
          return created
        },
      },
    })
    const created = await redEnvelope.open(TERMS, handle("op-1", rows))
    expect(saved).toEqual([
      expect.objectContaining({
        envelope: created.envelope.toString().toLowerCase(),
        total: String(TERMS.total),
        shares: 8,
        operationId: "op-1",
        createdAt: 1_000,
      }),
    ])
    expect(savedAtSend).toBe(1)
    expect(rows).toEqual([
      {
        kind: "red-envelope-open",
        payload: expect.objectContaining({
          envelope: encodeRedEnvelopeInline(created.link),
          amountAtomic: String(TERMS.total),
        }),
      },
    ])
  })

  it("refuses a visitor, who has no account to send from", async () => {
    await expect(envelopeOver({}).open(TERMS, handle("op-2"))).rejects.toMatchObject({
      code: "wallet.notReady",
    })
  })
})
