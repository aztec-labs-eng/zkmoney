// A snapshot holds sealed blocks only, so dump refuses state that only the pending block or the nonce pool holds.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const BOB = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8"

describe("l1-sim dump", () => {
  it("refuses a cheat-code write no block has sealed, and takes it once mined", async () => {
    const chain = await L1Chain.create({ hardfork: "osaka" })
    await chain.setBalance(BOB, 7n)
    expect(() => chain.dump()).toThrow(/cheat-code/)

    await chain.mineEmpty()
    const restored = await L1Chain.load(chain.dump())
    expect(await restored.getBalance(BOB, Number(restored.head.header.number))).toBe(7n)
  })

  it("refuses a transaction waiting for an earlier nonce", async () => {
    const chain = await L1Chain.create({ hardfork: "osaka" })
    await createL1Provider(chain).request({
      method: "eth_sendTransaction",
      params: [{ from: ALICE, to: BOB, value: "0x1", nonce: "0x1" }],
    })
    expect(() => chain.dump()).toThrow(/earlier nonce/)
  })
})
