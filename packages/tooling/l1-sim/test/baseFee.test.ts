// anvil_setNextBlockBaseFeePerGas: the next block takes the base fee set, and the blocks after it derive theirs from it.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const BOB = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8"
const GWEI = 1_000_000_000n
const hex = (n: bigint) => `0x${n.toString(16)}`

/** A chain of its own for each test, so each test passes alone. */
async function start() {
  const provider = createL1Provider(await L1Chain.create({ hardfork: "osaka" }))
  const request = (method: string, params: unknown[] = []) => provider.request({ method, params })
  const latestBaseFee = async () =>
    BigInt(
      ((await request("eth_getBlockByNumber", ["latest", false])) as { baseFeePerGas: string })
        .baseFeePerGas,
    )
  return { request, latestBaseFee }
}

describe("l1-sim's next block base fee", () => {
  it("mines the next block at the base fee set, and quotes it as the next base fee before then", async () => {
    const { request, latestBaseFee } = await start()
    await request("anvil_setNextBlockBaseFeePerGas", [hex(50n * GWEI)])
    expect(BigInt((await request("eth_gasPrice")) as string)).toBe(51n * GWEI)
    await request("anvil_mine", ["0x1"])
    expect(await latestBaseFee()).toBe(50n * GWEI)
  })

  it("derives the base fee of the block after it under EIP-1559: an empty block lowers it by an eighth", async () => {
    const { request, latestBaseFee } = await start()
    await request("anvil_setNextBlockBaseFeePerGas", [hex(50n * GWEI)])
    await request("anvil_mine", ["0x2"])
    expect(await latestBaseFee()).toBe((50n * GWEI * 7n) / 8n)
  })

  it("prices a send at the base fee set, which takes a decimal string as the cheat codes send it", async () => {
    const { request, latestBaseFee } = await start()
    await request("hardhat_setNextBlockBaseFeePerGas", [(300n * GWEI).toString()])
    const hash = await request("eth_sendTransaction", [{ from: ALICE, to: BOB, value: "0x1" }])
    const receipt = (await request("eth_getTransactionReceipt", [hash])) as {
      effectiveGasPrice: string
    }
    expect(await latestBaseFee()).toBe(300n * GWEI)
    expect(BigInt(receipt.effectiveGasPrice)).toBe(301n * GWEI)
  })
})
