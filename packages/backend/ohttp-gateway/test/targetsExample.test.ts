import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { requestBudget } from "../src/budget.js"
import { parseTargets } from "../src/config.js"
import { matchTarget } from "../src/forward.js"
import { LIMITS, request } from "./support.js"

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

/** Paths the wallet sends; every enabled route must allow one. */
const ALLOWED: [string, string, string][] = [
  ["https://node.example", "POST", "/"],
  ["https://l1.example", "POST", "/"],
  ["https://account.example", "GET", "/domain/info"],
  ["https://account.example", "GET", `/domain/available?nameHash=${HASH}`],
  ["https://account.example", "GET", `/domain/invite?keyId=${ADDRESS}&timestamp=1762780800`],
  ["https://account.example", "GET", `/domain/invite/status?keyId=${ADDRESS}&timestamp=1`],
  ["https://api.predicate.io", "POST", "/v2/attestation"],
  ["https://resolver.example", "GET", `/${ADDRESS}/0x9061b923aabb.json`],
  ["https://resolver.example", "POST", "/"],
  [OPTIMISM, "POST", "/"],
]

/** The same path with a dot segment, an empty segment or an escape spliced in after `/`. */
function bypasses(path: string): string[] {
  const at = path.indexOf("/", 1) < 0 ? path.length : path.indexOf("/", 1)
  const head = path.slice(0, at)
  const tail = path.slice(at)
  return [
    "/..",
    "/.",
    "/%2e%2e",
    "/.%2E",
    "/%2E",
    "/",
    "/x%2f..",
    "/x%5c..",
    "/x%00",
    "/%2561dmin",
    "/..;",
    "/..%3B",
  ].flatMap((insert) => [`${head}${insert}${tail}`, `${head}${insert}/admin`])
}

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
      requestBudget(targets, { ...LIMITS, memoryBudgetBytes: 1024 * 1024 * 1024 }),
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

  it.each(ALLOWED)(
    "refuses %s %s %s with a dot segment, empty segment or escape",
    (origin, method, path) => {
      for (const bypass of bypasses(path)) {
        expect(
          matchTarget(targets, request(origin, { method, path: bypass })).allowed,
          bypass,
        ).toBe(false)
      }
    },
  )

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
