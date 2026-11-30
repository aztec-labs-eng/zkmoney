import { AztecNodeApiSchema, type AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { Tx } from "@aztec-labs/stdlib/tx"
import {
  createNamespacedSafeJsonRpcServer,
  startHttpRpcServer,
} from "@aztec-labs/foundation/json-rpc/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createNode } from "../../src/node/createNode.js"
import { nodeRefusal, TxRejectedError } from "../../src/obsidion/TxRejectedError.js"

const HASH = "0x01ff"

/** A node's JSON-RPC server, whose `sendTx` refuses as the node does, behind the wallet's client. */
let url: string
let stop: () => Promise<void>

beforeAll(async () => {
  const handler = {
    sendTx: async () => {
      throw new Error("Invalid tx: Existing nullifier, Insufficient fee payer balance")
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
})
