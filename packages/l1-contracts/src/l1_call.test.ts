import { describe, expect, it } from "vitest"
import { createPublicClient, custom, type Hex } from "viem"

import { callSimulates } from "./l1_call.js"

const CALL = { to: "0x1111111111111111111111111111111111111111", data: "0x12345678" } as const

/** A client whose node answers every request with `answer`, or throws it. */
const clientOf = (answer: Hex | Error) =>
  createPublicClient({
    transport: custom(
      {
        request: async () => {
          if (answer instanceof Error) throw answer
          return answer
        },
      },
      { retryCount: 0 },
    ),
  })

const rpcError = (code: number, message: string, data?: Hex) =>
  Object.assign(new Error(message), { code, data })

describe("callSimulates", () => {
  it("is true for a call that runs, with or without a result", async () => {
    expect(await callSimulates(clientOf("0x"), CALL)).toBe(true)
    expect(await callSimulates(clientOf("0x01"), CALL)).toBe(true)
  })

  it.each([
    ["a revert reason", rpcError(3, "execution reverted: too early")],
    ["custom error data", rpcError(3, "execution reverted", "0xdeadbeef")],
    ["no data under a generic code", rpcError(-32000, "execution reverted")],
  ])("is false for a call that reverts with %s", async (_, error) => {
    expect(await callSimulates(clientOf(error), CALL)).toBe(false)
  })

  it.each([
    ["is rate limited", rpcError(429, "Too many requests")],
    ["fails", rpcError(-32603, "internal error")],
  ])("throws when the node %s, which says nothing about the call", async (_, error) => {
    await expect(callSimulates(clientOf(error), CALL)).rejects.toThrow()
  })
})
