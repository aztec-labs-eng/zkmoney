import { describe, it, expect, afterEach } from "vitest"

import {
  AppNotificationStore,
  PotSignatureNotificationProducer,
  type IStorageAdapter,
  type PotSignatureRow,
} from "../../../src/index.js"

class InMemoryStorage implements IStorageAdapter {
  store = new Map<string, string>()
  async getItem(key: string) {
    return this.store.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.store.set(key, value)
  }
  async removeItem(key: string) {
    this.store.delete(key)
  }
  async clear() {
    this.store.clear()
  }
}

const NOW = 1_700_000_000_000
const POT = "0xPotEscrow"
const FRAGMENT = "frag-1"

function signature(overrides: Partial<PotSignatureRow> = {}): PotSignatureRow {
  return {
    proposalHash: "0xPROPOSAL",
    proposal: {
      action: "close",
      salt: "0x" + "33".repeat(32),
      validUntil: 1_790_000_000,
      legs: [],
      shares: ["1", "2"],
      debits: ["0", "0"],
    },
    memberIndex: 1,
    pubkey: "0xpub",
    signature: "0xsig",
    senderTag: "bob",
    receivedAt: NOW - 60_000,
    ...overrides,
  }
}

function build(rows: PotSignatureRow[], myTag = "me") {
  let listeners: ((potAddress: string) => void)[] = []
  const store = new AppNotificationStore(new InMemoryStorage())
  const signatures = {
    list: async () => rows,
    subscribe: (listener: (potAddress: string) => void) => {
      listeners.push(listener)
      return () => {
        listeners = listeners.filter((l) => l !== listener)
      }
    },
  }
  const producer = new PotSignatureNotificationProducer({
    notificationStore: store,
    signatures,
    pots: async () => [{ potAddress: POT, fragment: FRAGMENT, name: "Ski trip" }],
    myTag: () => myTag,
    now: () => NOW,
  })
  return { store, producer, notify: () => listeners.forEach((l) => l(POT.toLowerCase())) }
}

async function run(setup: ReturnType<typeof build>) {
  setup.producer.start()
  await setup.producer.flush()
  setup.producer.stop()
  return setup.store.list()
}

afterEach(() => {
  PotSignatureNotificationProducer.resetForTests()
})

describe("PotSignatureNotificationProducer", () => {
  it("mints when another member proposes a payout", async () => {
    const list = await run(build([signature()]))

    expect(list).toHaveLength(1)
    expect(list[0].title).toBe("Payout proposed")
    expect(list[0].description).toBe("@bob proposed a payout for Ski trip")
    expect(list[0].target).toEqual({ type: "pot.activity", fragment: FRAGMENT })
    expect(list[0].severity).toBe("info")
  })

  it("mints once for a proposal however many members sign it", async () => {
    const list = await run(
      build([
        signature({ memberIndex: 1, senderTag: "bob", receivedAt: NOW - 60_000 }),
        signature({ memberIndex: 2, senderTag: "carol", receivedAt: NOW - 30_000 }),
        signature({ memberIndex: 3, senderTag: "dave", receivedAt: NOW - 10_000 }),
      ]),
    )

    expect(list).toHaveLength(1)
    // Credited to the first signer to reach this device, not the last.
    expect(list[0].description).toBe("@bob proposed a payout for Ski trip")
  })

  it("stays silent for the viewer's own signature", async () => {
    expect(await run(build([signature({ mine: true, senderTag: undefined })]))).toHaveLength(0)
  })

  it("stays silent for a signature sent under the viewer's own tag", async () => {
    expect(await run(build([signature({ senderTag: "@ME" })]))).toHaveLength(0)
  })

  it("dedups on replay", async () => {
    const setup = build([signature()])
    setup.producer.start()
    await setup.producer.flush()
    setup.notify()
    setup.notify()
    await setup.producer.flush()
    setup.producer.stop()

    expect(setup.store.list()).toHaveLength(1)
  })

  it("picks up a proposal that landed while the app was closed", async () => {
    const list = await run(build([signature({ receivedAt: NOW - 3 * 24 * 60 * 60 * 1000 })]))
    expect(list).toHaveLength(1)
  })

  it("ignores signatures older than the activity window", async () => {
    const list = await run(build([signature({ receivedAt: NOW - 8 * 24 * 60 * 60 * 1000 })]))
    expect(list).toHaveLength(0)
  })

  it("summarises a backlog of proposals instead of a wall of rows", async () => {
    const backlog = Array.from({ length: 6 }, (_, i) =>
      signature({ proposalHash: `0xproposal-${i}`, receivedAt: NOW - i * 1000 }),
    )
    const list = await run(build(backlog))

    expect(list).toHaveLength(1)
    expect(list[0].description).toBe("6 proposals are waiting on you in Ski trip")
  })

  it("names what is proposed", async () => {
    const pay = signature({
      proposal: { ...signature().proposal, action: "pay", shares: ["0", "0"] },
    })
    const list = await run(build([pay]))
    expect(list.map((n) => [n.title, n.description])).toEqual([
      ["Payment proposed", "@bob proposed a payment from Ski trip"],
    ])
  })

  it("stays silent for a proposal the viewer already approved", async () => {
    const list = await run(
      build([signature(), signature({ memberIndex: 0, mine: true, senderTag: undefined })]),
    )
    expect(list).toHaveLength(0)
  })
})
