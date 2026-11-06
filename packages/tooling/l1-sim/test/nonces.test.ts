// l1-sim pools a transaction whose nonce is ahead of its sender's, as anvil does: it waits, unmined, and lands once
// the ones before it are, so a deployer that sends a batch without waiting for each sees them all mined.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const BOB = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8"

describe("l1-sim nonce gaps", async () => {
  const provider = createL1Provider(await L1Chain.create({ hardfork: "osaka" }))
  const send = (nonce: number) =>
    provider.request({
      method: "eth_sendTransaction",
      params: [{ from: ALICE, to: BOB, value: "0x1", nonce: `0x${nonce.toString(16)}` }],
    }) as Promise<string>
  const receipt = (hash: string) =>
    provider.request({ method: "eth_getTransactionReceipt", params: [hash] })
  const nonce = async () =>
    Number(await provider.request({ method: "eth_getTransactionCount", params: [ALICE, "latest"] }))

  it("holds a transaction ahead of its sender's nonce until the gap fills, then mines them in order", async () => {
    const third = await send(2)
    const second = await send(1)
    expect(await receipt(third)).toBeNull()
    expect(await receipt(second)).toBeNull()
    expect(await nonce()).toBe(0)

    const first = await send(0)
    expect(await nonce()).toBe(3)
    const blocks = await Promise.all(
      [first, second, third].map(async (hash) =>
        Number(((await receipt(hash)) as { blockNumber: string }).blockNumber),
      ),
    )
    expect(blocks).toEqual([...blocks].sort((a, b) => a - b))
  })

  it("still refuses a nonce the sender already used", async () => {
    await expect(send(0)).rejects.toThrow(/nonce/)
  })
})
