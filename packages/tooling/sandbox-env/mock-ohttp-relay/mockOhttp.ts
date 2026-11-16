// The sandbox's OHTTP relay and gateway, for a pinned wallet build against local services. The
// gateway is @obsidion/ohttp-gateway's own, with a public key and every path open. Never deployed.
import { parseLimits } from "../../../backend/ohttp-gateway/src/budget.js"
import type { Target } from "../../../backend/ohttp-gateway/src/config.js"
import { createGateway } from "../../../backend/ohttp-gateway/src/gateway.js"
import { loadKeys } from "../../../backend/ohttp-gateway/src/keys.js"

/** Public, so only ever a sandbox gateway's key. */
export const SANDBOX_KEY_SEED = "5a".repeat(32)

/** The gateway origin a sandbox pin names. Never dialed: the relay calls the gateway in process. */
export const SANDBOX_GATEWAY_ORIGIN = "https://gateway.e2e.invalid"

export type HttpHandler = (request: Request) => Promise<Response>

/** The fields `@obsidion/config-client`'s `parseOhttpPin` reads. */
export interface SandboxPin {
  gatewayOrigin: string
  keyConfigs: string
  relays: { name: string; url: string; independent: boolean }[]
}

/** The pin a sandbox build bakes to reach the services through the relay at `relayUrl`. */
export async function sandboxPin(relayUrl: string): Promise<SandboxPin> {
  const { keyList } = await loadKeys(SANDBOX_KEY_SEED, undefined)
  return {
    gatewayOrigin: SANDBOX_GATEWAY_ORIGIN,
    keyConfigs: Buffer.from(keyList).toString("base64"),
    relays: [{ name: "sandbox", url: relayUrl, independent: true }],
  }
}

const MIB = 1024 * 1024

/** Every path of `origin`, passing the account service's signature fields, injecting no key. */
function openTarget(name: string, origin: string): Target {
  return {
    name,
    origin,
    upstream: origin,
    upstreamPath: "",
    routes: ["GET", "POST"].map((method) => ({ method, path: /^.*$/ })),
    requestHeaders: new Set([
      "content-type",
      "accept",
      "x-obsidion-bootstrap-signature",
      "x-app-attest-assertion",
    ]),
    headers: new Map(),
    maxRequestBytes: MIB - 64 * 1024,
    maxResponseBytes: 4 * MIB - 64 * 1024,
    timeoutMs: 45_000,
    concurrency: 4,
    ratePerMinute: undefined,
  }
}

/** The gateway app for `targets`, by name to origin. */
export async function sandboxGateway(targets: Record<string, string>, fetchImpl?: typeof fetch) {
  return createGateway({
    keys: await loadKeys(SANDBOX_KEY_SEED, undefined),
    targets: Object.entries(targets).map(([name, origin]) => openTarget(name, origin)),
    limits: parseLimits({ MEMORY_BUDGET_BYTES: String(512 * MIB) }),
    log: () => {},
    ...(fetchImpl ? { fetchImpl } : {}),
  })
}

/** The page posts cross-origin, so the relay answers CORS as a vendor's does. */
const CORS = {
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
}

/** The relay: passes each body to `gateway`'s `POST /gateway`, and its answer back. */
export function relayHandler(gateway: HttpHandler): HttpHandler {
  return async (request) => {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...CORS,
          "access-control-allow-methods": "POST",
          "access-control-allow-headers": "content-type",
        },
      })
    }
    if (request.method !== "POST") return new Response(null, { status: 405, headers: CORS })
    const answer = await gateway(
      new Request(`${SANDBOX_GATEWAY_ORIGIN}/gateway`, {
        method: "POST",
        headers: { "content-type": request.headers.get("content-type") ?? "" },
        body: new Uint8Array(await request.arrayBuffer()),
      }),
    )
    const type = answer.headers.get("content-type")
    return new Response(answer.status === 204 ? null : await answer.arrayBuffer(), {
      status: answer.status,
      headers: { ...CORS, ...(type ? { "content-type": type } : {}) },
    })
  }
}
