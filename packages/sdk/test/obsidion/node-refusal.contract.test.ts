import { AztecNodeApiSchema, type AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { PendingTxReceipt, Tx, type TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import {
  createNamespacedSafeJsonRpcServer,
  startHttpRpcServer,
} from "@aztec-labs/foundation/json-rpc/server"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createNode } from "../../src/node/createNode.js"
import { nodeRefusal, TxRejectedError } from "../../src/obsidion/TxRejectedError.js"

const HASH = "0x01ff"

/** A node's JSON-RPC server, whose `sendTx` refuses as the node does, behind the wallet's client. */
let url: string
let stop: () => Promise<void>
let acceptHash: string | undefined
let accepted: string | undefined

beforeAll(async () => {
  const handler = {
    sendTx: async (tx: Tx) => {
      const hash = tx.getTxHash().toString()
      if (hash === acceptHash && hash !== accepted) {
        accepted = hash
        return
      }
      throw new Error("Invalid tx: Existing nullifier, Insufficient fee payer balance")
    },
    getTxReceipt: async (hash: TxHash) => {
      if (hash.toString() !== accepted) throw new Error("Transaction was not accepted")
      return new PendingTxReceipt(hash, undefined)
    },
  } as unknown as AztecNode
  const server = await startHttpRpcServer(
    createNamespacedSafeJsonRpcServer({ aztec: [handler, AztecNodeApiSchema] }),
    {
      host: "127.0.0.1",
      port: 0,
    },
  )
  url = `http://127.0.0.1:${server.port}`
  stop = () => server.close()
})

afterAll(() => stop())

describe("nodeRefusal against the node's JSON-RPC client", () => {
  it("reads the reasons of a refusal the real client throws", async () => {
    const err = await createNode(url)
      .sendTx(await Tx.random())
      .catch((e: unknown) => e)
    const refused = nodeRefusal(err, HASH)
    expect(refused).toBeInstanceOf(TxRejectedError)
    expect(refused?.reasons).toEqual(["Existing nullifier", "Insufficient fee payer balance"])
    expect(refused?.retryable).toBe(false)
  })

  it("can return a matching refusal for a transaction the node already accepted", async () => {
    const client = createNode(url)
    const tx = await Tx.create(Tx.random())
    acceptHash = tx.getTxHash().toString()
    const fetch = globalThis.fetch
    const lostResponse = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (...args) => {
      const response = await fetch(...args)
      await response.arrayBuffer()
      return new Response(null, { status: 503 })
    })
    try {
      const err = await client.sendTx(tx).catch((e: unknown) => e)
      expect(nodeRefusal(err, acceptHash)).toMatchObject({ txHash: acceptHash, retryable: false })
      expect((await client.getTxReceipt(tx.getTxHash())).status).toBe(TxStatus.PENDING)
    } finally {
      lostResponse.mockRestore()
    }
  })
})
