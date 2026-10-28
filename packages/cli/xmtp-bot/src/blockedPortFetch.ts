/**
 * `fetch` refuses the WHATWG "bad ports" outright, and the sandbox binds account-service to 5060
 * (SIP). Browsers reach it through a dev-server proxy; a CLI has none, so a rejected-as-bad-port
 * request is retried over `node:http`, which has no such list.
 */

import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"

export function installBlockedPortFetch(): void {
  const spec = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    try {
      return await spec(input, init)
    } catch (err) {
      if ((err as { cause?: { message?: string } }).cause?.message !== "bad port") throw err
      return await nodeFetch(new Request(input as string | Request, init))
    }
  }
}

async function nodeFetch(req: Request): Promise<Response> {
  const body = req.body === null ? undefined : Buffer.from(await req.arrayBuffer())
  const send = new URL(req.url).protocol === "https:" ? httpsRequest : httpRequest
  return await new Promise<Response>((resolve, reject) => {
    const out = send(
      req.url,
      { method: req.method, headers: Object.fromEntries(req.headers), signal: req.signal },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk: Buffer) => chunks.push(chunk))
        res.on("error", reject)
        res.on("end", () => {
          const status = res.statusCode ?? 502
          // A 1xx/204/304 body is a Response constructor error, not data.
          const payload =
            status === 204 || status === 304 || status < 200 ? null : Buffer.concat(chunks)
          resolve(new Response(payload, { status, headers: flatten(res.headers) }))
        })
      },
    )
    out.on("error", reject)
    out.end(body)
  })
}

function flatten(headers: Record<string, string | string[] | undefined>): [string, string][] {
  return Object.entries(headers).flatMap(([key, value]) =>
    value === undefined
      ? []
      : [[key, Array.isArray(value) ? value.join(", ") : value] as [string, string]],
  )
}
