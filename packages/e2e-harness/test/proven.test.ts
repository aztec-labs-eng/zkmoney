import assert from "node:assert/strict"
import { test } from "node:test"
import { waitForProvenBlock } from "../src/proven.js"

function chain(checkpointed: number, proven: number) {
  const calls: string[] = []
  return {
    calls,
    node: {
      getBlockNumber: async (tag: "checkpointed" | "proven") =>
        tag === "checkpointed" ? checkpointed : proven,
    },
    debug: {
      mineBlock: async () => {
        calls.push("mine")
        checkpointed++
      },
      prove: async () => {
        calls.push("prove")
        proven = checkpointed
      },
    },
  }
}

test("mines until the block is checkpointed, then proves it", async () => {
  const c = chain(3, 3)
  await waitForProvenBlock(c.node, c.debug, 5)
  assert.deepEqual(c.calls, ["mine", "mine", "prove"])
})

test("does nothing when the block is already proven", async () => {
  const c = chain(9, 9)
  await waitForProvenBlock(c.node, c.debug, 5)
  assert.deepEqual(c.calls, [])
})

test("reports both tips when proving never reaches the block", async () => {
  const c = chain(5, 1)
  c.debug.prove = async () => {}
  await assert.rejects(waitForProvenBlock(c.node, c.debug, 5, 300), /checkpointed 5, proven 1/)
})
