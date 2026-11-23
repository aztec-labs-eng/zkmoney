import { serializeKeyConfigs } from "@obsidion/ohttp"
import { describe, expect, it } from "vitest"
import { canaryPlan, runCanary, type CanaryPlan, type CanaryProfile } from "../src/canary.js"
import { type Gateway, NEXT_SEED, keyList, startGateway, startUpstream, target } from "./support.js"

const RELAY = "https://relay.vendor.example/gateway.example"
const STANDIN = "https://relay.zk.example/"

const rpc = (body: string) => JSON.parse(body) as { id: number; method: string }[]
const answerAll = (body: string) =>
  JSON.stringify(rpc(body).map(({ id }) => ({ jsonrpc: "2.0", id, result: "0x1" })))

/** The gateway with node, l1 and account targets on loopback upstreams. */
async function stack(answers: { node?: (body: string) => string; account?: number } = {}) {
  const node = await startUpstream((req, res) =>
    res.end((answers.node ?? answerAll)(req.body.toString())),
  )
  const l1 = await startUpstream((req, res) => res.end(answerAll(req.body.toString())))
  const account = await startUpstream((_req, res) => {
    res.statusCode = answers.account ?? 200
    res.end("{}")
  })
  const gateway = await startGateway([
    target("node", node.origin),
    target("l1", l1.origin),
    target("account", account.origin, { routes: [{ method: "GET", path: "/domain/info" }] }),
  ])
  return { gateway, node, l1, account }
}

/** A relay that posts each body on to the gateway, as a vendor relay would. */
function relayTo(gateway: Gateway, seen: string[] = []): typeof fetch {
  return async (input, init) => {
    seen.push(String(input))
    return fetch(`${gateway.url}/gateway`, {
      method: "POST",
      headers: { "content-type": "message/ohttp-req" },
      body: init?.body ?? null,
    })
  }
}

async function profile(gateway: Gateway, relay?: string): Promise<CanaryProfile> {
  const keys = serializeKeyConfigs(await keyList(gateway))
  return {
    nodeUrl: "https://node.example",
    version: {
      l1RpcUrl: "https://l1.example",
      accountServiceUrl: "https://account.example/",
    },
    profile: {
      ohttp: {
        gatewayOrigin: "https://gateway.example",
        keyConfigs: Buffer.from(keys).toString("base64"),
        relays: [
          { name: "vendor", url: RELAY, independent: true },
          { name: "standin", url: STANDIN, independent: false },
        ],
        ...(relay ? { relay } : {}),
      },
    },
  }
}

describe("the canary", () => {
  it("passes every check through the relay and the gateway", async () => {
    const { gateway, node, l1, account } = await stack()
    const relayed: string[] = []

    const report = await runCanary(canaryPlan(await profile(gateway)), {
      fetchImpl: relayTo(gateway, relayed),
      tier: "staging",
    })

    expect(report).toMatchObject({
      event: "ohttp.canary",
      tier: "staging",
      relay: "vendor",
      ok: true,
      checks: { node: "ok", l1: "ok", account: "ok" },
    })
    expect(relayed).toEqual([RELAY, RELAY, RELAY])
    expect(rpc(node.seen[0]!.body.toString()).map((r) => r.method)).toEqual([
      "aztec_getNodeInfo",
      "aztec_getBlockNumber",
      "aztec_getChainTips",
    ])
    expect(rpc(l1.seen[0]!.body.toString()).map((r) => r.method)).toEqual([
      "eth_chainId",
      "eth_blockNumber",
    ])
    expect(account.seen[0]?.url).toBe("/domain/info")
  })

  it("names each failing check and still runs the rest", async () => {
    const { gateway } = await stack({
      node: (body) =>
        JSON.stringify(rpc(body).map(({ id }) => ({ jsonrpc: "2.0", id, error: { code: -1 } }))),
      account: 503,
    })

    const report = await runCanary(canaryPlan(await profile(gateway)), {
      fetchImpl: relayTo(gateway),
    })

    expect(report.ok).toBe(false)
    expect(report.checks).toEqual({ node: "rpcError", l1: "ok", account: "status503" })
  })

  it("reports a gateway refusal as the sealed status", async () => {
    const { gateway } = await stack()
    const plan: CanaryPlan = {
      ...canaryPlan(await profile(gateway)),
      nodeUrl: "https://unlisted.example",
    }

    const report = await runCanary(plan, { fetchImpl: relayTo(gateway) })

    expect(report.checks.node).toBe("status403")
  })

  it("reports a key the gateway does not hold as the relay's forwarded 400", async () => {
    const { gateway } = await stack()
    const held = await keyList(gateway)
    const rotated = await startGateway([target("node", "https://node.example")], {
      next: NEXT_SEED,
    })
    const plan: CanaryPlan = {
      ...canaryPlan(await profile(gateway)),
      keyConfig: (await keyList(rotated)).find((k) => !held.some((h) => h.keyId === k.keyId))!,
    }

    const report = await runCanary(plan, { fetchImpl: relayTo(gateway) })

    expect(report.checks).toEqual({ node: "relay400", l1: "relay400", account: "relay400" })
  })

  it.each<[string, typeof fetch, string]>([
    ["unreachable", () => Promise.reject(new TypeError("fetch failed")), "relayUnreachable"],
    [
      "timing out",
      () => Promise.reject(new DOMException("signal timed out", "TimeoutError")),
      "timeout",
    ],
    ["answering 502", async () => new Response(null, { status: 502 }), "relay502"],
    [
      "answering another media type",
      async () => new Response("<html>", { headers: { "content-type": "text/html" } }),
      "invalidResponse",
    ],
    [
      "answering bytes that do not open",
      async () =>
        new Response(new Uint8Array(64), { headers: { "content-type": "message/ohttp-res" } }),
      "invalidResponse",
    ],
  ])("fails every check with the relay %s", async (_name, fetchImpl, reason) => {
    const { gateway } = await stack()

    const report = await runCanary(canaryPlan(await profile(gateway)), { fetchImpl })

    expect(report.checks).toEqual({ node: reason, l1: reason, account: reason })
  })
})

describe("the canary's plan", () => {
  it.each<[string, string | undefined, string | undefined, string]>([
    ["no pick", undefined, undefined, "vendor"],
    ["a stand-in pick", "standin", undefined, "standin"],
    ["a pick no wallet honors", "other", undefined, "vendor"],
    ["an override of the pick", "standin", "vendor", "vendor"],
  ])("takes the relay a wallet takes, given %s", async (_, pick, override, name) => {
    const { gateway } = await stack()

    expect(canaryPlan(await profile(gateway, pick), override).relay.name).toBe(name)
  })

  it("refuses a profile with no OHTTP block, or a relay the pin does not list", async () => {
    const { gateway } = await stack()
    const resolved = await profile(gateway)

    expect(() => canaryPlan({ ...resolved, profile: {} })).toThrow(/no OHTTP gateway/)
    expect(() => canaryPlan(resolved, "other")).toThrow(/no relay "other"/)
  })
})
