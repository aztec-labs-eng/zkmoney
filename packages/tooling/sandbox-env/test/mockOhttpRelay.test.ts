import { existsSync, readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { describe, expect, it } from "vitest"
import { parseOhttpPin, ohttpKeyConfigBytes } from "@obsidion/config-client"
import {
  MEDIA_TYPE_REQUEST,
  MEDIA_TYPE_RESPONSE,
  decodeResponse,
  encapsulateRequest,
  encodeRequest,
  parseKeyConfigs,
} from "@obsidion/ohttp"
import { relayHandler, sandboxGateway, sandboxPin } from "../mock-ohttp-relay/mockOhttp.js"
import { PLACEHOLDERS } from "../scripts/e2e-world/placeholders.js"
import { nodeHandler } from "../scripts/e2e-world/virtualNet.js"

const COMMITTED = join(import.meta.dirname, "../mock-ohttp-relay/pins/sandbox.json")
/** The release pins a build bakes: config-client's `ohttp/<profileId>.json`. */
const RELEASE_PINS = join(
  dirname(createRequire(import.meta.url).resolve("@obsidion/config-client/package.json")),
  "ohttp",
)

const publicKeys = (pin: unknown) =>
  parseKeyConfigs(ohttpKeyConfigBytes(parseOhttpPin(pin))).map((config) =>
    Buffer.from(config.publicKey).toString("hex"),
  )

/** The relay in front of a sandbox gateway whose node target `node` answers. */
async function nodeRelay(node: (request: Request) => Promise<Response>) {
  const gateway = await sandboxGateway({ node: PLACEHOLDERS.node }, (input, init) =>
    node(new Request(input, init)),
  )
  const handle = relayHandler(nodeHandler(gateway as never))
  const pin = await sandboxPin(`${PLACEHOLDERS.relay}/`)
  const [key] = parseKeyConfigs(ohttpKeyConfigBytes(pin))
  /** Seals `body` as a JSON-RPC post to the node, posts it to the relay, and opens the answer. */
  const post = async (body: string) => {
    const sealed = await encapsulateRequest(
      key!,
      encodeRequest({
        method: "POST",
        scheme: "http",
        authority: new URL(PLACEHOLDERS.node).host,
        path: "/",
        headers: [["content-type", "application/json"]],
        content: new TextEncoder().encode(body),
        trailers: [],
      }),
    )
    const answer = await handle(
      new Request(pin.relays[0]!.url, {
        method: "POST",
        headers: { "content-type": MEDIA_TYPE_REQUEST },
        body: sealed.encapsulated,
      }),
    )
    const bytes = new Uint8Array(await answer.arrayBuffer())
    return {
      status: answer.status,
      headers: answer.headers,
      opened: decodeResponse(await sealed.openResponse(bytes)),
    }
  }
  return { handle, post }
}

describe("the mock OHTTP relay", () => {
  it("has the E2E world's pin committed, for the sandbox key and the world's relay", async () => {
    const committed: unknown = JSON.parse(readFileSync(COMMITTED, "utf8"))

    expect(committed).toEqual(await sandboxPin(`${PLACEHOLDERS.relay}/`))
    expect(parseOhttpPin(committed).relays.map((r) => r.url)).toEqual([`${PLACEHOLDERS.relay}/`])
  })

  it("keeps its public key out of every release pin", async () => {
    const sandboxKeys = publicKeys(await sandboxPin(`${PLACEHOLDERS.relay}/`))
    const pins = existsSync(RELEASE_PINS)
      ? readdirSync(RELEASE_PINS).filter((file) => file.endsWith(".json"))
      : []

    const leaked = pins.filter((file) =>
      publicKeys(JSON.parse(readFileSync(join(RELEASE_PINS, file), "utf8"))).some((key) =>
        sandboxKeys.includes(key),
      ),
    )

    expect(leaked).toEqual([])
  })

  it("passes a sealed request through the gateway to its target, and the answer back", async () => {
    const seen: string[] = []
    const relay = await nodeRelay(async (request) => {
      seen.push(`${request.method} ${request.url} ${await request.text()}`)
      return Response.json({ result: 42 })
    })
    const pin = await sandboxPin(`${PLACEHOLDERS.relay}/`)
    const call = '{"jsonrpc":"2.0","id":1,"method":"aztec_getBlockNumber"}'

    const preflight = await relay.handle(new Request(pin.relays[0]!.url, { method: "OPTIONS" }))
    const answer = await relay.post(call)

    expect(preflight.headers.get("access-control-allow-origin")).toBe("*")
    expect(answer.status).toBe(200)
    expect(answer.headers.get("content-type")).toBe(MEDIA_TYPE_RESPONSE)
    expect(answer.headers.get("access-control-allow-origin")).toBe("*")
    expect(answer.opened.status).toBe(200)
    expect(JSON.parse(new TextDecoder().decode(answer.opened.content))).toEqual({ result: 42 })
    expect(seen).toEqual([`POST ${PLACEHOLDERS.node}/ ${call}`])
  })

  it("refuses a node batch over production's cap, as the gateway would", async () => {
    const relay = await nodeRelay(async () => Response.json([]))
    const calls = Array.from({ length: 101 }, (_, id) => ({ id, method: "aztec_getBlockNumber" }))

    const answer = await relay.post(JSON.stringify(calls))

    expect(answer.opened.status).toBe(413)
  })
})
