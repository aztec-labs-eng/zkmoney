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
    ["Existing nullifier", true],
    ["Block header not found", true],
    ["Invalid expiration timestamp", true],
    ["Insufficient fee per gas (fee 1 < floor 2)", true],
    ["Existing nullifier, Block header not found", true],
    ["Invalid proof", false],
    ["Incorrect L1 chain id", false],
    ["Insufficient fee payer balance", false],
    ["Existing nullifier, Invalid proof", false],
  ])("reads %j as retryable: %s", (reasons, retryable) => {
    const refused = nodeRefusal(new Error(`Invalid tx: ${reasons}`), HASH)
    expect(refused?.reasons).toEqual(reasons.split(", "))
    expect(refused?.retryable).toBe(retryable)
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
