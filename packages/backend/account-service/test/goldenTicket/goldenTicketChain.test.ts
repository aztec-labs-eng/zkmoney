import express from "express"
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import { BlockHeader } from "@aztec-labs/stdlib/tx"
import { AppendOnlyTreeSnapshot } from "@aztec-labs/stdlib/trees"
import { aztecNodeChain } from "../../src/goldenTicket/verifier.js"
import { withServer } from "../harness/withServer.js"

const ROOT = new Fr(1234)
const header = BlockHeader.empty()
header.state.partial.noteHashTree.root = ROOT
const blockData = {
  header,
  archive: AppendOnlyTreeSnapshot.empty(),
  blockHash: Fr.ZERO.toString(),
  checkpointNumber: 1,
  indexWithinCheckpoint: 0,
}

/** Exercise the pinned client's HTTP encoding and decoding, including gateway authentication. */
function nodeApp(apiKey?: string) {
  const app = express()
  app.use(express.json())
  const calls: { method: string; params: unknown[]; key?: string }[] = []
  app.post("/", (req, res) => {
    const key = req.header("x-api-key")
    if (apiKey && key !== apiKey) {
      res.status(403).json({ message: "Forbidden" })
      return
    }
    if (!Array.isArray(req.body)) {
      res.status(400).json({ error: "expected a JSON-RPC batch" })
      return
    }
    const responses = req.body.map(({ id, method, params }) => {
      calls.push({ method, params, key })
      if (method === "aztec_getBlockNumber") return { jsonrpc: "2.0", id, result: 42 }
      if (method === "aztec_getBlockData") {
        return { jsonrpc: "2.0", id, result: params[0] === 42 ? blockData : undefined }
      }
      return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }
    })
    res.type("json").send(jsonStringify(responses))
  })
  return { app, calls }
}

describe("golden ticket node reads", () => {
  it("authenticates both reads and decodes the v5 block's note-tree root", async () => {
    const { app, calls } = nodeApp("ticket-test-key")
    await withServer(app, async (url) => {
      const chain = aztecNodeChain(url, "ticket-test-key")
      expect(await chain.latestBlock()).toBe(42)
      expect(await chain.noteHashTreeRoot(42)).toBe(ROOT.toString())
    })
    expect(calls).toEqual([
      { method: "aztec_getBlockNumber", params: [], key: "ticket-test-key" },
      { method: "aztec_getBlockData", params: [42], key: "ticket-test-key" },
    ])
  })

  it("supports an open sandbox node and an unavailable block", async () => {
    const { app, calls } = nodeApp()
    await withServer(app, async (url) => {
      const chain = aztecNodeChain(url)
      expect(await chain.latestBlock()).toBe(42)
      expect(await chain.noteHashTreeRoot(41)).toBeUndefined()
    })
    expect(calls.every(({ key }) => key === undefined)).toBe(true)
  })

  it("propagates gateway refusal instead of treating it as a block or a proof rejection", async () => {
    const { app } = nodeApp("ticket-test-key")
    await withServer(app, async (url) => {
      await expect(aztecNodeChain(url).latestBlock()).rejects.toThrow(/403/)
      await expect(aztecNodeChain(url, "wrong-key").noteHashTreeRoot(42)).rejects.toThrow(/403/)
    })
  })
})
