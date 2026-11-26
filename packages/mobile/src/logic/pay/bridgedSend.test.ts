import assert from "node:assert/strict"
import { test } from "node:test"
import type { OperationView } from "@obsidion/mobile-engine/protocol"
import { sendProgress } from "./bridgedSend.ts"

const op = (fields: Partial<OperationView>): OperationView => ({
  operationId: "o",
  flow: "send",
  summary: "$1 to @ana",
  state: "local",
  startedAt: 100,
  ...fields,
})

test("follows the send tapped at a time through its Operation", () => {
  const earlier = op({ operationId: "old", state: "settled", startedAt: 50, txHash: "0xold" })
  assert.deepEqual(sendProgress(undefined, 100), { state: "starting" })
  assert.deepEqual(sendProgress([earlier], 100), { state: "starting" })
  assert.deepEqual(sendProgress([earlier, op({})], 100), { state: "local" })
  assert.deepEqual(sendProgress([op({ state: "sent", txHash: "0x1" })], 100), {
    state: "sent",
    txHash: "0x1",
  })
  assert.deepEqual(sendProgress([op({ state: "failed", failure: { code: "tx.failed" } })], 100), {
    state: "failed",
    code: "tx.failed",
  })
})

test("leaves out background work and other flows", () => {
  const others = [op({ background: true }), op({ flow: "paylink" })]
  assert.deepEqual(sendProgress(others, 100), { state: "starting" })
})
