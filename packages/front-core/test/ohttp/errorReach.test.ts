// @vitest-environment node
import { describe, expect, it } from "vitest"
import { createPublicClient, http } from "viem"
import { toFailure } from "@obsidion/core/errors"
import { createNode } from "@obsidion/sdk"
import { createOhttpFetch } from "../../src/ohttp/ohttpFetch"
import { fakeRelay } from "./fakeRelay"

/** An OHTTP fetch whose relay answers 503 to every post. */
async function relayDown() {
  const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
  return createOhttpFetch({
    relayUrl: "https://relay.example/",
    gatewayOrigin: "https://gateway.example",
    keyConfigs,
    fetchImpl: async () => new Response("down", { status: 503 }),
  })
}

describe("an OHTTP failure under the wallet's clients", () => {
  it.each([
    [
      "the node client",
      (fetchImpl: typeof fetch) =>
        createNode("https://node.example/", undefined, undefined, { fetchImpl }).getBlockNumber(),
    ],
    [
      "a viem client",
      (fetchImpl: typeof fetch) =>
        createPublicClient({
          transport: http("https://l1.example/", { fetchFn: fetchImpl, retryCount: 0 }),
        }).getBlockNumber(),
    ],
  ])("keeps its code through %s", async (_, read) => {
    const error = await read(await relayDown()).catch((e: unknown) => e)
    expect(toFailure(error).code).toBe("ohttp.relayUnreachable")
  })
})
