// l1-sim runs a caller's exclusive step in the requests' own order: a JSON-RPC send that arrives while the step reads
// and writes the chain mines only after it, so the step's reads stay true for its writes.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const BOB = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8"

describe("l1-sim exclusive steps", async () => {
  const chain = await L1Chain.create({ hardfork: "osaka" })
  const provider = createL1Provider(chain)

  it("holds a request sent during a step until the step ends", async () => {
    const before = Number(chain.head.header.number)
    let release!: () => void
    const step = provider.exclusive(async () => {
      await new Promise<void>((done) => (release = done))
      // The send below has not mined: the head is the one the step read.
      expect(Number(chain.head.header.number)).toBe(before)
      await chain.mineEmpty()
    })
    const send = provider.request({
      method: "eth_sendTransaction",
      params: [{ from: ALICE, to: BOB, value: "0x1" }],
    })
    await new Promise((done) => setTimeout(done, 20))
    release()
    await step
    const hash = (await send) as string
    const receipt = (await provider.request({
      method: "eth_getTransactionReceipt",
      params: [hash],
    })) as { blockNumber: string }
    expect(Number(receipt.blockNumber)).toBe(before + 2)
  })
})
