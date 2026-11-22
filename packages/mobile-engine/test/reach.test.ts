import { WalletError } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { unreachable } from "../src/app/reach"

/** The JSON-RPC client's shape: the transport's error rides in `data` under the cause. */
const rpc = (transport: unknown) =>
  new Error("getNodeInfo failed", {
    cause: Object.assign(new Error("fetch failed"), { data: transport }),
  })

describe("a request that got no answer", () => {
  it.each([
    ["WebKit's failed fetch", new TypeError("Load failed")],
    ["Chromium's failed fetch", new TypeError("Failed to fetch")],
    [
      "a node read past its deadline",
      new WalletError("timeout", "getNodeInfo timed out after 30000ms"),
    ],
    [
      "the profile's server that never answered",
      Object.assign(new Error("profile"), { code: "UNREACHABLE" }),
    ],
    [
      "an AbortSignal's deadline",
      Object.assign(new Error("The operation timed out."), { name: "TimeoutError" }),
    ],
    [
      "viem's transport error with no status",
      Object.assign(new Error("HTTP request failed."), { name: "HttpRequestError" }),
    ],
    ["a failed fetch under the node's client", rpc(new TypeError("Load failed"))],
    [
      "a failed fetch under a wallet error",
      new WalletError("unknown", "boot", { cause: new TypeError("Failed to fetch") }),
    ],
  ])("is unreachable: %s", (_, e) => {
    expect(unreachable(e)).toBe(true)
  })

  it.each([
    [
      "a server that answered with a status",
      Object.assign(new Error("HTTP 503"), { name: "HttpRequestError", status: 503 }),
    ],
    ["a wrong setting", new WalletError("config.invalid")],
    ["a bug that happens to be a TypeError", new TypeError("undefined is not a function")],
    [
      "the profile's server that refused",
      Object.assign(new Error("profile"), { code: "HTTP_ERROR" }),
    ],
    ["something thrown that is no error", "offline"],
    ["nothing", undefined],
  ])("is not: %s", (_, e) => {
    expect(unreachable(e)).toBe(false)
  })

  it("stops at a cause that refers back to itself", () => {
    const loop = new Error("loop")
    Object.assign(loop, { cause: loop })
    expect(unreachable(loop)).toBe(false)
  })
})
