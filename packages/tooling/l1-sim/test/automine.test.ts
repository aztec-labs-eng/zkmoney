// With automine off, l1-sim pools each transaction until the next mine, as anvil does: it reads as pending, a resend at
// its nonce replaces it only for higher fees, it can be dropped, and a mine takes each sender's in nonce order.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const BOB = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8"
const GWEI = 1_000_000_000n
const hex = (n: bigint) => `0x${n.toString(16)}`

describe("l1-sim with automine off", async () => {
  const provider = createL1Provider(await L1Chain.create({ hardfork: "osaka" }))
  const request = (method: string, params: unknown[] = []) => provider.request({ method, params })
  const send = (nonce: number, fee: bigint) =>
    request("eth_sendTransaction", [
      {
        from: ALICE,
        to: BOB,
        value: "0x1",
        nonce: `0x${nonce.toString(16)}`,
        maxFeePerGas: hex(fee),
        maxPriorityFeePerGas: hex(fee / 2n),
      },
    ]) as Promise<string>
  const nonce = async (tag: string) =>
    Number(await request("eth_getTransactionCount", [ALICE, tag]))
  await request("evm_setAutomine", [false])

  it("holds a send as pending, unmined, its nonce counted only under 'pending'", async () => {
    const hash = await send(0, 100n * GWEI)
    expect(await request("eth_getTransactionByHash", [hash])).toMatchObject({
      hash,
      blockNumber: null,
      nonce: "0x0",
    })
    expect(await request("eth_getTransactionReceipt", [hash])).toBeNull()
    expect([await nonce("latest"), await nonce("pending")]).toEqual([0, 1])
  })

  it("refuses a resend at a pooled nonce that does not raise its fees by 10%", async () => {
    await expect(send(0, 105n * GWEI)).rejects.toThrow(/underpriced/)
  })

  it("replaces a pooled transaction with a better-paid one at its nonce, and drops one on request", async () => {
    const replaced = (await request("eth_getBlockByNumber", ["latest", false])) as {
      number: string
    }
    const second = await send(0, 200n * GWEI)
    expect(await request("eth_getTransactionByHash", [second])).toMatchObject({ hash: second })
    const third = await send(1, 200n * GWEI)
    expect(await request("anvil_dropTransaction", [third])).toBe(third)
    expect(await request("eth_getTransactionByHash", [third])).toBeNull()
    expect(await request("anvil_dropTransaction", [third])).toBeNull()

    await request("anvil_mine", ["0x1"])
    const receipt = (await request("eth_getTransactionReceipt", [second])) as {
      blockNumber: string
      status: string
    }
    expect(receipt).toMatchObject({
      status: "0x1",
      blockNumber: `0x${(Number(replaced.number) + 1).toString(16)}`,
    })
    expect(await nonce("latest")).toBe(1)
  })

  it("mines each sender's pooled transactions in nonce order in one block", async () => {
    const later = await send(2, 100n * GWEI)
    const first = await send(1, 100n * GWEI)
    await request("evm_mine")
    const blocks = await Promise.all(
      [first, later].map(
        async (hash) =>
          ((await request("eth_getTransactionReceipt", [hash])) as { blockNumber: string })
            .blockNumber,
      ),
    )
    expect(blocks[0]).toBe(blocks[1])
    expect(await nonce("latest")).toBe(3)
  })

  it("refuses a nonce the sender already used", async () => {
    await expect(send(0, 300n * GWEI)).rejects.toThrow(/nonce too low/)
  })
})
