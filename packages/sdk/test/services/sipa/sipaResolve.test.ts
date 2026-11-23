/**
 * SIPA name resolution — unit tests against a stub client (the CCIP-read
 * retry loop itself is viem's; what's ours is the call shape + decode + the
 * zero-address guard). The live acceptance is env-gated: LIVE_OXIDE=1 checks
 * the deployed SIPAFactory serves `predictSIPA`; LIVE_OXIDE_NAME additionally
 * runs a real gateway resolve (needs a name registered on the live registry).
 */

import { describe, expect, it } from "vitest"
import {
  BaseError,
  createPublicClient,
  custom,
  encodeErrorResult,
  HttpRequestError,
  http,
  offchainLookupAbiItem,
  type Address,
  type PublicClient,
} from "viem"
import { toFailure, WalletError } from "@obsidion/core/errors"
import { extractPinnedOxideEnvTuple } from "@obsidion/core/oxide"
import { readDepositSIPAImplementation } from "../../../src/services/sipa/sipaIntents.js"
import {
  ccipReadOver,
  predictSIPA,
  resolveSipaAddress,
  SipaNameUndepositableError,
} from "../../../src/services/sipa/sipaResolve.js"

const LIVE_MANIFEST_URL =
  process.env.OXIDE_MANIFEST_URL ?? "https://d1162cdsa8f9md.cloudfront.net/dev.v4.json"
const LIVE_PORTAL = process.env.OXIDE_PORTAL ?? ""
const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const SIPA = "0x1234567890abcdef1234567890abcdef12345678" as Address

/** DNS-packet encoding of "alice.oxidestaging.eth" (length-prefixed labels). */
const ALICE_PACKET = "0x05616c6963650c6f7869646573746167696e670365746800"
/** `addr(bytes32)` — the ENS getter the resolve payload wraps. */
const ADDR_SELECTOR = "0x3b3b57de"

const abiEncodedAddress = (address: string) => `0x${"0".repeat(24)}${address.slice(2)}` as const

/** A read failing as viem's CCIP-read does when the gateway answers `status`. */
function gatewayRefusal(status: number) {
  return new BaseError("Offchain lookup failed", {
    cause: new HttpRequestError({ url: "https://gateway.test/{sender}/{data}", status }),
  })
}

function refusingClient(err: Error) {
  return { readContract: async () => Promise.reject(err) } as unknown as PublicClient
}

function stubClient(resolveResult: string) {
  const calls: { address: string; functionName: string; args: unknown[] }[] = []
  const client = {
    readContract: async (params: { address: string; functionName: string; args: unknown[] }) => {
      calls.push(params)
      if (params.functionName === "resolve") return resolveResult
      throw new Error(`unexpected read: ${params.functionName}`)
    },
  } as unknown as PublicClient
  return { client, calls }
}

describe("resolveSipaAddress", () => {
  it("resolves a name to the SIPA address via the Registry's resolve", async () => {
    const { client, calls } = stubClient(abiEncodedAddress(SIPA))
    const resolved = await resolveSipaAddress(client, REGISTRY, "alice.oxidestaging.eth")
    expect(resolved.toLowerCase()).toBe(SIPA.toLowerCase())

    expect(calls[0]!.address).toBe(REGISTRY)
    // name travels DNS-packet-encoded; the payload is the ENS addr(node) call
    expect(calls[0]!.args[0]).toBe(ALICE_PACKET)
    expect(String(calls[0]!.args[1]).startsWith(ADDR_SELECTOR)).toBe(true)
  })

  it("throws on a zero-address result instead of handing it to the send path", async () => {
    const { client } = stubClient(abiEncodedAddress(`0x${"0".repeat(40)}`))
    await expect(resolveSipaAddress(client, REGISTRY, "ghost.oxidestaging.eth")).rejects.toThrow(
      /zero address/,
    )
  })

  it("names a gateway 409 as an undepositable name", async () => {
    const refusal = gatewayRefusal(409)
    const err = await resolveSipaAddress(refusingClient(refusal), REGISTRY, "bob.oxidestaging.eth")
      .then(() => undefined)
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SipaNameUndepositableError)
    expect((err as Error).cause).toBe(refusal)
  })

  it("passes any other gateway failure through unchanged", async () => {
    const refusal = gatewayRefusal(503)
    await expect(
      resolveSipaAddress(refusingClient(refusal), REGISTRY, "bob.oxidestaging.eth"),
    ).rejects.toBe(refusal)
  })
})

describe("ccipReadOver", () => {
  const SENDER = "0xAbCd000000000000000000000000000000000001" as Address
  const answers = (...responses: Response[]) => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init })
      return responses.shift()!
    }
    return { fetchImpl, calls }
  }
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

  it("sends the lookup through the given fetch and tries the next URL after a refusal", async () => {
    const { fetchImpl, calls } = answers(
      new Response("down", { status: 502 }),
      json({ data: "0x2a" }),
    )
    const result = await ccipReadOver(fetchImpl).request({
      data: "0x1234",
      sender: SENDER,
      urls: ["https://a.test/{sender}/{data}.json", "https://b.test/lookup"],
    })
    expect(result).toBe("0x2a")
    expect(calls.map((c) => [c.url, c.init?.method])).toEqual([
      [`https://a.test/${SENDER.toLowerCase()}/0x1234.json`, "GET"],
      ["https://b.test/lookup", "POST"],
    ])
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ data: "0x1234", sender: SENDER })
  })

  it.each([
    ["a JSON body", json({ message: "on a retired rollup" }, 409)],
    [
      "a JSON-labelled body that does not parse",
      new Response("{", { status: 409, headers: { "content-type": "application/json" } }),
    ],
  ])("keeps a 409's status with %s", async (_, response) => {
    const { fetchImpl } = answers(response)
    const err = await ccipReadOver(fetchImpl)
      .request({ data: "0x1234", sender: SENDER, urls: ["https://a.test/lookup"] })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HttpRequestError)
    expect((err as HttpRequestError).status).toBe(409)
  })

  it("names a refusal by the gateway's error, and moves past a null body", async () => {
    const { fetchImpl } = answers(json(null), json({ data: { error: "no such name" } }, 404))
    const err = await ccipReadOver(fetchImpl)
      .request({ data: "0x1234", sender: SENDER, urls: ["https://a.test/1", "https://b.test/2"] })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HttpRequestError)
    expect((err as HttpRequestError).details).toContain("no such name")
  })

  const cancelSoon = () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new Error("cancelled")), 5)
    return controller.signal
  }

  it.each([
    ["the deadline when the caller gives no signal", undefined, 20, "TimeoutError"],
    ["the caller's cancellation", cancelSoon, 60_000, "Error"],
  ])("ends a stalled gateway request at %s", async (_, callerSignal, timeoutMs, name) => {
    const signal = callerSignal?.()
    const stalled: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
      )
    const err = await ccipReadOver(stalled, timeoutMs)
      .request({
        data: "0x1234",
        sender: SENDER,
        urls: ["https://a.test/lookup"],
        ...(signal ? { requestOptions: { signal } } : {}),
      })
      .catch((e: unknown) => e)
    expect((err as Error).name).toBe(name)
  })
})

describe("resolveSipaAddress over ccipReadOver and a viem client", () => {
  /** A client whose resolver reverts with OffchainLookup to one gateway URL. */
  function lookupClient(fetchImpl: typeof fetch) {
    const revert = encodeErrorResult({
      abi: [offchainLookupAbiItem],
      errorName: "OffchainLookup",
      args: [REGISTRY, ["https://gateway.test/lookup"], "0x1234", "0x12345678", "0x"],
    })
    const request = async ({ method }: { method: string }) => {
      if (method === "eth_call") throw { code: 3, message: "execution reverted", data: revert }
      throw new Error(`unexpected ${method}`)
    }
    return createPublicClient({
      transport: custom({ request }, { retryCount: 0 }),
      ccipRead: ccipReadOver(fetchImpl),
    }) as PublicClient
  }

  it("names a gateway 409 as an undepositable name", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ message: "retired" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      })
    await expect(
      resolveSipaAddress(lookupClient(fetchImpl), REGISTRY, "bob.oxidestaging.eth"),
    ).rejects.toBeInstanceOf(SipaNameUndepositableError)
  })

  it("keeps a wallet error code the fetch throws", async () => {
    const fetchImpl: typeof fetch = () =>
      Promise.reject(new WalletError("ohttp.relayUnreachable", "relay answered 503"))
    const err = await resolveSipaAddress(lookupClient(fetchImpl), REGISTRY, "bob.oxidestaging.eth")
      .then(() => undefined)
      .catch((e: unknown) => e)
    expect(toFailure(err).code).toBe("ohttp.relayUnreachable")
  })
})

describe.runIf(process.env.LIVE_OXIDE === "1")("live SIPAFactory predictSIPA", () => {
  it("the deployed factory serves the CREATE2 predictor", async () => {
    const manifest = await (await fetch(LIVE_MANIFEST_URL)).json()
    const { tuple } = extractPinnedOxideEnvTuple(manifest, { portal: LIVE_PORTAL })
    if (!tuple.sipaFactory) {
      throw new Error("live dev.json lacks the SIPA surface")
    }
    const client = createPublicClient({
      transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"),
    }) as PublicClient

    if (!tuple.forwardingTable) throw new Error("live manifest lacks the forwarding table")
    const implementation = await readDepositSIPAImplementation(client, tuple.sipaFactory as Address)
    const predicted = await predictSIPA(
      client,
      tuple.sipaFactory as Address,
      implementation,
      `0x${"11".repeat(32)}`,
      `0x${"22".repeat(32)}`,
      BigInt(tuple.rollupVersion),
      false,
      tuple.forwardingTable as Address,
    )
    expect(predicted).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(predicted.toLowerCase()).not.toBe(`0x${"0".repeat(40)}`)
  }, 60_000)

  it.runIf(Boolean(process.env.LIVE_OXIDE_NAME))(
    "resolves a registered name through the live gateway",
    async () => {
      const manifest = await (await fetch(LIVE_MANIFEST_URL)).json()
      const { tuple } = extractPinnedOxideEnvTuple(manifest, { portal: LIVE_PORTAL })
      const client = createPublicClient({
        transport: http(
          process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
        ),
      }) as PublicClient

      const resolved = await resolveSipaAddress(
        client,
        tuple.registry as never,
        process.env.LIVE_OXIDE_NAME as string,
      )
      expect(resolved).toMatch(/^0x[0-9a-fA-F]{40}$/)
    },
    120_000,
  )
})
