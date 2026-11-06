// l1-sim refuses what mainnet's geth would: a non-blob tx over 128 KiB, and a gas limit over 2^24.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const BOB = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8"

describe("l1-sim mainnet limits", async () => {
  const provider = createL1Provider(await L1Chain.create({ hardfork: "osaka" }))
  const send = (tx: Record<string, string>) =>
    provider.request({ method: "eth_sendTransaction", params: [{ from: ALICE, to: BOB, ...tx }] })
  const zeros = (bytes: number) => `0x${"00".repeat(bytes)}`

  it("mines a tx just under 128 KiB", async () => {
    await expect(send({ data: zeros(120 * 1024), gas: "0xf42400" })).resolves.toMatch(/^0x/)
  })

  it("refuses a tx over 128 KiB, as geth's txpool does", async () => {
    await expect(send({ data: zeros(129 * 1024), gas: "0xf42400" })).rejects.toThrow(
      /oversized data/,
    )
  })

  it("refuses a gas limit over 2^24 (EIP-7825)", async () => {
    await expect(send({ gas: `0x${(2n ** 24n + 1n).toString(16)}` })).rejects.toThrow(
      /gas limit too high|exceeds the maximum allowed by EIP-7825/,
    )
  })

  it("estimates a plain transfer at 21000, as geth does", async () => {
    const gas = await provider.request({
      method: "eth_estimateGas",
      params: [{ from: ALICE, to: BOB, value: "0x1" }],
    })
    expect(BigInt(gas as string)).toBe(21000n)
  })
})
