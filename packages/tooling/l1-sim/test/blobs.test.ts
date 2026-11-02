// l1-sim runs a call that carries blob versioned hashes as a blob transaction, so BLOBHASH reads them as on mainnet:
// a rollup checks its own blobs with one before it proposes. It models no blob data and verifies no KZG proof.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const HASH = "0x01b38d6dcc81cf8260e37ce61c47d52df9c9ec95892c9c6969f18e46d7ba1f1b"
// Returns BLOBHASH(0): PUSH0 BLOBHASH PUSH0 MSTORE PUSH1 32 PUSH0 RETURN, behind init code that deploys it.
const DEPLOY = "0x675f495f5260205ff35f5260086018f3"

describe("l1-sim blob calls", async () => {
  const provider = createL1Provider(await L1Chain.create({ hardfork: "osaka" }))
  const hash = (await provider.request({
    method: "eth_sendTransaction",
    params: [{ from: ALICE, data: DEPLOY }],
  })) as string
  const { contractAddress } = (await provider.request({
    method: "eth_getTransactionReceipt",
    params: [hash],
  })) as { contractAddress: string }
  const call = (request: Record<string, unknown>) =>
    provider.request({
      method: "eth_call",
      params: [{ from: ALICE, to: contractAddress, ...request }, "latest"],
    })

  it("reads a call's versioned hash through BLOBHASH", async () => {
    expect(await call({ blobVersionedHashes: [HASH] })).toBe(HASH)
  })

  it("reads zero without one, as a non-blob transaction does", async () => {
    expect(await call({})).toBe(`0x${"00".repeat(32)}`)
  })
})
