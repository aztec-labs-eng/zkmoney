import { describe, expect, it } from "vitest"
import { nodeRefusal, TxRejectedError } from "../../src/obsidion/TxRejectedError.js"

const HASH = "0x01ff"
const REFUSAL = "Invalid tx: Existing nullifier"

describe("nodeRefusal", () => {
  it.each([
    ["the node throws it in process", new Error(REFUSAL)],
    [
      "its JSON-RPC client throws it, with the error body as its cause",
      new Error(REFUSAL, { cause: { code: -32702, message: REFUSAL } }),
    ],
    ["a caller wraps it", new Error("send failed", { cause: new Error(REFUSAL) })],
  ])("is a TxRejectedError for the hash when %s", (_case, err) => {
    const refused = nodeRefusal(err, HASH)
    expect(refused).toBeInstanceOf(TxRejectedError)
    expect(refused?.txHash).toBe(HASH)
    expect(refused?.cause).toBe(err)
  })

  it.each([
    ["a transport failure", new Error("Error fetching from host http://node: ECONNREFUSED")],
    [
      "a refusal to accept any tx",
      new Error("Cannot accept tx: node has no connected peers to propagate it"),
    ],
    ["a value that is not an error", REFUSAL],
  ])("is undefined for %s", (_case, err) => {
    expect(nodeRefusal(err, HASH)).toBeUndefined()
  })
})
