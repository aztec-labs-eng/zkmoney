// The wallet's sends, as the page hears them.
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { TxHash, type Tx } from "@aztec-labs/stdlib/tx"
import { createProver, memoryStore } from "@obsidion/front-core/headless"
import { describe, expect, it, vi } from "vitest"
import type { PaymentEvent } from "../src/app/paymentStage"
import { heardNode, heardTurns } from "../src/app/sendTurns"

describe("send turns", () => {
  it("tell the payment stage and the page's prover while a send waits for the last send's block", async () => {
    const heard: PaymentEvent[] = []
    const prover = createProver({ now: () => 0 })
    const turns = heardTurns(prover, { hear: (event) => heard.push(event) })
    const waiting: boolean[] = []
    const sent = await turns.turn(async (progress) => {
      progress.lastSendWait(true)
      waiting.push(prover.progress.get().waitingForLastSend)
      progress.lastSendWait(false)
      return "sent"
    })
    expect(sent).toBe("sent")
    expect(waiting).toEqual([true])
    expect(heard).toEqual([
      { kind: "lastSend", waiting: true },
      { kind: "lastSend", waiting: false },
    ])
  })
})

describe("the page's node", () => {
  const HASH = TxHash.fromBigInt(12n)
  const TX = { getTxHash: () => HASH } as Tx
  /** A node that answers each send as `answers` says, and names its own chain. */
  class Node {
    private readonly chain = 31337
    private readonly answers: Promise<void>[]
    constructor(answers: Promise<void>[]) {
      this.answers = answers
    }
    sendTx() {
      return this.answers.shift()
    }
    getChainId() {
      return Promise.resolve(this.chain)
    }
  }
  const nodeOf = (...answers: Promise<void>[]) => new Node(answers) as unknown as AztecNode

  it("says it took a transaction once it answers, and not while the upload runs", async () => {
    const taken = memoryStore<string | undefined>(undefined)
    let answer!: () => void
    const node = heardNode(nodeOf(new Promise((resolve) => (answer = resolve))), taken)
    const sent = node.sendTx(TX)
    await new Promise((resolve) => setTimeout(resolve))
    expect(taken.get()).toBeUndefined()
    answer()
    await sent
    expect(taken.get()).toBe(HASH.toString())
  })

  it("fails the send it refused, and says it took nothing", async () => {
    const taken = memoryStore<string | undefined>(undefined)
    const refusal = new Error("Invalid tx")
    const node = heardNode(nodeOf(Promise.reject(refusal)), taken)
    await expect(node.sendTx(TX)).rejects.toBe(refusal)
    expect(taken.get()).toBeUndefined()
  })

  it("keeps a send it took when hearing so throws, and answers the rest as it does", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const node = heardNode(nodeOf(Promise.resolve()), {
      set: () => {
        throw new Error("a listener failed")
      },
    })
    await expect(node.sendTx(TX)).resolves.toBeUndefined()
    expect(await node.getChainId()).toBe(31337)
  })
})
