// @vitest-environment node
import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/sdk"
import { OxideManifestValidationError } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { manifestGate } from "../../../src/engine/runtime/contractService"

/** The page's tuple Query, failing its read with `error`, or answering. */
const tuple = (error?: Error) => ({
  read: () => (error ? Promise.reject(error) : Promise.resolve({} as OxideEnvTuple)),
})
const refused = new OxideManifestValidationError("oxide env registry: portal is not a string")

describe("the manifest gate", () => {
  it("fails on a mainnet manifest the pinned policy refuses", async () => {
    const gate = manifestGate(Network.MAINNET, tuple(refused))
    await expect(gate.ready()).rejects.toMatchObject({ code: "config.invalid", cause: refused })
  })

  it("passes a failed fetch, a read tuple, and every other network", async () => {
    for (const gate of [
      manifestGate(Network.MAINNET, tuple(new Error("HTTP 503"))),
      manifestGate(Network.MAINNET, tuple()),
      manifestGate(Network.TESTNET, tuple(refused)),
    ])
      await expect(gate.ready()).resolves.toBe(true)
  })
})
