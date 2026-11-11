import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { largeRequestBudget, parseLimits } from "../src/budget.js"
import { parseTargets } from "../src/config.js"
import { checkContent, matchTarget } from "../src/forward.js"
import { request } from "./support.js"

const json = readFileSync(new URL("../targets.example.json", import.meta.url), "utf-8")
const env = {
  AZTEC_NODE_API_KEY: "node-key",
  L1_RPC_URL: "https://l1-upstream.example/v2/key",
  PREDICATE_API_KEY: "predicate-key",
  OPTIMISM_RPC_URL: "https://opt-upstream.example/v2/key",
}
const targets = parseTargets(json, env)

const HASH = `0x${"ab".repeat(32)}`
const ADDRESS = `0x${"cd".repeat(20)}`
const OPTIMISM = "https://optimism-rpc.publicnode.com"

/** A JSON-RPC batch of `size` calls to `method`. */
const batch = (size: number, method: string) =>
  new TextEncoder().encode(
    JSON.stringify(Array.from({ length: size }, (_, id) => ({ jsonrpc: "2.0", id, method }))),
  )

/** Paths the wallet sends; every enabled route must allow one. */
const ALLOWED: [string, string, string][] = [
  ["https://node.example", "POST", "/"],
  ["https://l1.example", "POST", "/"],
  ["https://account.example", "GET", "/domain/info"],
  ["https://api.predicate.io", "POST", "/v2/attestation"],
  ["https://resolver.example", "GET", `/${ADDRESS}/0x9061b923aabb.json`],
  ["https://resolver.example", "POST", "/"],
  [OPTIMISM, "POST", "/"],
]

describe("targets.example.json", () => {
  it("parses, and fits the budget the tier sets (half of 2048 MiB)", () => {
    expect(targets.map((t) => t.name)).toEqual([
      "node",
      "l1",
      "account",
      "predicate",
      "resolver",
      "optimism",
    ])
    expect(() =>
      largeRequestBudget(targets, parseLimits({ MEMORY_BUDGET_BYTES: String(1024 * 1024 * 1024) })),
    ).not.toThrow()
  })

  it("reads only variables the secrets manifest gives the gateway", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../../iac/secrets/manifest.json", import.meta.url), "utf-8"),
    ) as { entries: { path: string }[] }
    const provided = manifest.entries
      .map((e) => e.path)
      .filter((p) => p.startsWith("ohttp-gateway/"))
      .map((p) => p.slice("ohttp-gateway/".length))
    const read = [...json.matchAll(/"env": "([A-Z0-9_]+)"/g)].map((m) => m[1])
    expect(new Set(read)).toEqual(new Set(Object.keys(env)))
    for (const name of read) expect(provided).toContain(name)
  })

  it("allows a sample path for every enabled route", () => {
    for (const t of targets) {
      for (const route of t.routes) {
        const sampled = ALLOWED.some(
          ([origin, method, path]) =>
            origin === t.origin && method === route.method && route.path.test(path),
        )
        expect(sampled, `${t.name} ${route.method} ${route.path.source}`).toBe(true)
      }
    }
    for (const [origin, method, path] of ALLOWED) {
      expect(matchTarget(targets, request(origin, { method, path })).allowed, path).toBe(true)
    }
  })

  // The wallet batches at most 100 calls to the node (Aztec's client) and to L1 (`l1Transport`).
  it.each([
    ["https://node.example", 100, "aztec_getBlockNumber"],
    ["https://l1.example", 100, "eth_call"],
    [OPTIMISM, 1, "eth_call"],
  ])(
    "takes the wallet's largest batch to %s, and refuses one call more",
    (origin, size, method) => {
      const target = targets.find((t) => t.origin === origin)!
      const sent = (n: number) =>
        checkContent(target, request(origin, { content: batch(n, method) }))
      expect(sent(size)).toBe(size)
      expect(sent(size + 1)).toMatchObject({ outcome: "tooLarge" })
    },
  )

  // The methods of the viem actions the wallet calls over `l1Transport`.
  it.each([
    "eth_blockNumber",
    "eth_call",
    "eth_chainId",
    "eth_estimateGas",
    "eth_gasPrice",
    "eth_getBalance",
    "eth_getBlockByHash",
    "eth_getBlockByNumber",
    "eth_getCode",
    "eth_getLogs",
    "eth_getTransactionByHash",
    "eth_getTransactionCount",
    "eth_getTransactionReceipt",
    "eth_maxPriorityFeePerGas",
    "eth_simulateV1",
  ])("lets the wallet send %s to L1", (method) => {
    const l1 = targets.find((t) => t.name === "l1")!
    const sent = checkContent(l1, request("https://l1.example", { content: batch(1, method) }))
    expect(sent).toBe(1)
  })

  it.each([
    ["https://l1.example", "debug_traceTransaction"],
    ["https://l1.example", "alchemy_getAssetTransfers"],
    [OPTIMISM, "eth_getLogs"],
  ])("refuses %s the method %s", (origin, method) => {
    const target = targets.find((t) => t.origin === origin)!
    expect(checkContent(target, request(origin, { content: batch(1, method) }))).toMatchObject({
      outcome: "notAllowed",
    })
  })

  it("refuses the account-service routes it limits per viewer, as every user shares one", () => {
    const account = "https://account.example"
    for (const path of [
      `/domain/available?nameHash=${HASH}`,
      `/domain/invite?keyId=${ADDRESS}&timestamp=1762780800`,
      `/domain/invite/status?keyId=${ADDRESS}&timestamp=1`,
    ]) {
      expect(matchTarget(targets, request(account, { method: "GET", path })).allowed).toBe(false)
    }
  })

  it("lists the account-service POSTs but refuses them until they are safe to replay", () => {
    const account = "https://account.example"
    for (const path of ["/domain/sign", "/domain/golden-ticket", "/domain/invite/attribute"]) {
      expect(matchTarget(targets, request(account, { method: "POST", path })).allowed).toBe(false)
    }
  })

  it("allows the Optimism target nothing but a JSON-RPC POST to its root", () => {
    for (const [method, path] of [
      ["GET", "/"],
      ["PUT", "/"],
      ["POST", "/v2/key"],
      ["POST", "/?id=1"],
    ] as const) {
      const refused = matchTarget(targets, request(OPTIMISM, { method, path }))
      expect(refused.allowed, `${method} ${path}`).toBe(false)
    }
  })
})
