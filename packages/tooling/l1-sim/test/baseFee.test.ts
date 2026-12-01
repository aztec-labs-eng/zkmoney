// anvil_setNextBlockBaseFeePerGas: the next block takes the base fee set, and the blocks after it derive theirs from it.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const BOB = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8"
const GWEI = 1_000_000_000n

describe("l1-sim's next block base fee", async () => {
  const provider = createL1Provider(await L1Chain.create({ hardfork: "osaka" }))
  const request = (method: string, params: unknown[] = []) => provider.request({ method, params })
  const latestBaseFee = async () =>
    BigInt(
      ((await request("eth_getBlockByNumber", ["latest", false])) as { baseFeePerGas: string })
        .baseFeePerGas,
    )

  it("mines the next block at the base fee set, and quotes it as the next base fee before then", async () => {
    await request("anvil_setNextBlockBaseFeePerGas", [`0x${(50n * GWEI).toString(16)}`])
    expect(BigInt((await request("eth_gasPrice")) as string)).toBe(51n * GWEI)
    await request("anvil_mine", ["0x1"])
    expect(await latestBaseFee()).toBe(50n * GWEI)
  })

  it("derives the base fee of the block after it under EIP-1559: an empty block lowers it by an eighth", async () => {
    await request("anvil_mine", ["0x1"])
    expect(await latestBaseFee()).toBe((50n * GWEI * 7n) / 8n)
  })

  it("prices a send at the base fee set, which takes a decimal string as the cheat codes send it", async () => {
    await request("hardhat_setNextBlockBaseFeePerGas", [(300n * GWEI).toString()])
    const hash = await request("eth_sendTransaction", [{ from: ALICE, to: BOB, value: "0x1" }])
    const receipt = (await request("eth_getTransactionReceipt", [hash])) as {
      effectiveGasPrice: string
    }
    expect(await latestBaseFee()).toBe(300n * GWEI)
    expect(BigInt(receipt.effectiveGasPrice)).toBe(301n * GWEI)
  })
})
