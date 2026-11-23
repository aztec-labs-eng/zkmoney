import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { parseTargets } from "../src/config.js"
import { keyIdOf, loadKeys } from "../src/keys.js"
import { SEED, target } from "./support.js"

const SECRET = "https://rpc.example/v2/very-secret-key"

describe("TARGETS", () => {
  it.each([
    ["not JSON", "{", /not JSON/],
    ["an unknown field", [{ ...target("node", SECRET), extra: 1 }], /invalid at 0/],
    ["no route", [target("node", SECRET, { routes: [] })], /invalid at 0.routes/],
    [
      "an origin with a path",
      [target("node", SECRET, { origin: "https://node.example/v1" })],
      /bare origin/,
    ],
    [
      "an http origin off loopback",
      [target("node", SECRET, { origin: "http://node.example" })],
      /https/,
    ],
    [
      "a repeated origin",
      [target("node", SECRET), target("node2", SECRET, { origin: "https://node.example" })],
      /repeats/,
    ],
    [
      "an upstream read from an unset variable",
      [target("l1", { env: "UNSET_URL" })],
      /reads UNSET_URL/,
    ],
    ["an upstream with a query", [target("l1", `${SECRET}?key=1`)], /query/],
    ["an injected host field", [target("node", SECRET, { headers: { host: "x" } })], /inject host/],
    [
      "an injected value with a line break",
      [target("node", SECRET, { headers: { "x-api-key": { env: "L1" } } })],
      /header x-api-key is not a field value/,
      { L1: "very-secret-key\r\nx-evil: 1" },
    ],
    [
      "a passed field the gateway owns",
      [target("node", SECRET, { requestHeaders: ["host"] })],
      /may not pass host/,
    ],
    [
      "a timeout past the edge's",
      [target("node", SECRET, { timeoutMs: 60_000 })],
      /invalid at 0.timeoutMs/,
    ],
    [
      "an invalid path pattern",
      [target("node", SECRET, { routes: [{ method: "POST", path: "(" }] })],
      /regular expression/,
    ],
    [
      "an invalid method pattern",
      [target("node", SECRET, { jsonRpc: { maxBatch: 1, methods: "(" } })],
      /regular expression/,
    ],
    [
      "a batch cap no minute's rate could take",
      [target("node", SECRET, { ratePerMinute: 99, jsonRpc: { maxBatch: 100 } })],
      /maxBatch is over its ratePerMinute/,
    ],
  ])("refuses %s, without naming a value", (_name, targets, message, env = { L1: SECRET }) => {
    const json = typeof targets === "string" ? targets : JSON.stringify(targets)
    expect(() => parseTargets(json, env)).toThrow(message)
    try {
      parseTargets(json, env)
    } catch (error) {
      expect(String(error)).not.toContain("very-secret-key")
    }
  })

  it("anchors a route's pattern to the whole path", () => {
    const [node] = parseTargets(
      JSON.stringify([
        target("node", "http://127.0.0.1:1", { routes: [{ method: "GET", path: "/a|/b" }] }),
      ]),
      {},
    )
    const paths = ["/a", "/b", "/ab", "/x/b", "/a?x"]
    expect(paths.filter((p) => node!.routes[0]!.path.test(p))).toEqual(["/a", "/b"])
  })
})

describe("keys", () => {
  it("refuses a seed that is not 32 bytes of hex", async () => {
    await expect(loadKeys("abc", undefined)).rejects.toThrow(/KEY_SEED must be/)
  })

  it("refuses a next seed whose key id collides with the current one", async () => {
    const id = keyIdOf(Buffer.from(SEED, "hex"))
    let next: Buffer
    do next = randomBytes(32)
    while (keyIdOf(next) !== id)
    await expect(loadKeys(SEED, next.toString("hex"))).rejects.toThrow(/same key id/)
  })
})
