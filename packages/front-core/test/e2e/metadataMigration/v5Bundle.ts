import { createServer, type Server } from "node:http"
import { existsSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { extname, join, normalize } from "node:path"
import { chromium, type Browser, type Page } from "@playwright/test"
import { dist } from "@obsidion/generation-v5/check"
import {
  SOURCE_GENERATION_PROTOCOL,
  type FrozenDepositDescriptor,
  type OxideEnvTuple,
  type SourceGenerationOpenParams,
  type SourceRefundRuntime,
} from "@obsidion/core/types"
import type { SoftwareWebauthnKey } from "../../../../sdk/test/utils/wallet/softwareWebauthn.js"

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".json": "application/json",
}

/** The web wallet's isolation headers, which the bundle's multithreaded prover needs. */
const ISOLATION = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
}

const REBUILD = "pnpm --filter @obsidion/generation-v5 build:bundle (or fetch:bundle)"

/** Stops on a `dist/` that holds no bundle or a bundle of another protocol than this checkout's. */
function assertBundleProtocol() {
  const manifestFile = join(dist, "manifest.json")
  if (!existsSync(manifestFile))
    throw new Error(`No v5 bundle at ${dist}: build it with ${REBUILD}`)
  const { protocol } = JSON.parse(readFileSync(manifestFile, "utf8")) as { protocol?: number }
  if (protocol !== SOURCE_GENERATION_PROTOCOL)
    throw new Error(
      `Stale bundle at ${dist}: it speaks protocol ${protocol}, not ${SOURCE_GENERATION_PROTOCOL}. Rebuild it with ${REBUILD}`,
    )
}

/**
 * Serves the v5 bundle from `dist/` at the root, as the web wallet serves it at `generations/v5/`.
 * The source's node, the L1 and the enclave are proxied under the same origin, so the page needs no
 * CORS from servers that a test starts.
 */
async function serveBundle(
  upstreams: Record<string, string>,
  failing: () => string | undefined,
  nodeErrors: NodeErrors,
): Promise<Server> {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname
    const route = Object.keys(upstreams).find(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`),
    )
    try {
      if (route) {
        const body = req.method === "POST" ? await readBody(req) : undefined
        if (failing() === route) return res.writeHead(503).end("injected outage")
        const upstream = await fetch(upstreams[route]! + path.slice(route.length), {
          method: req.method,
          headers: { "content-type": req.headers["content-type"] ?? "application/json" },
          body,
        })
        const answer = Buffer.from(await upstream.arrayBuffer())
        if (route === "/node" && body) nodeErrors.record(body, answer)
        res.writeHead(upstream.status, {
          ...ISOLATION,
          "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
        })
        return res.end(answer)
      }
      if (path === "/") {
        res.writeHead(200, { ...ISOLATION, "content-type": "text/html" })
        return res.end("<!doctype html><title>v5 source generation</title>")
      }
      const file = normalize(join(dist, path))
      if (!file.startsWith(dist)) return res.writeHead(404).end()
      const content = await readFile(file)
      res.writeHead(200, {
        ...ISOLATION,
        "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
      })
      res.end(content)
    } catch (error) {
      res.writeHead(502).end(String(error))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return server
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

async function readBody(req: AsyncIterable<Buffer>) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

type PageWindow = typeof globalThis & {
  v5: any
  v5Sign(c: string): Promise<any>
  v5Deposits(): Promise<any>
  v5PaylinkRows(): Promise<unknown[]>
}

/**
 * The v5 source generation in a headless browser, driven through the same plain-data boundary the
 * web wallet uses. The page signs with `passkey` through Node, and reads deposit descriptors from
 * `deposits` and the account's payment link rows from `paylinkRows`.
 */
export async function startV5Bundle(o: {
  nodeUrl: string
  l1RpcUrl: string
  enclaveUrl: string
  passkey: SoftwareWebauthnKey
  deposits: () => Promise<FrozenDepositDescriptor[]>
  paylinkRows?: () => Promise<unknown[]>
}) {
  assertBundleProtocol()
  const enclave = new URL(o.enclaveUrl)
  const reads = new BundleReads()
  const nodeErrors = new NodeErrors()
  // A proxied route that answers 503 while set.
  let outage: string | undefined
  const server = await serveBundle(
    {
      "/node": o.nodeUrl,
      "/l1": o.l1RpcUrl,
      "/enclave": enclave.origin,
    },
    () => outage,
    nodeErrors,
  )
  const { port } = server.address() as { port: number }
  const origin = `http://127.0.0.1:${port}`
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    const page: Page = await browser.newPage()
    page.setDefaultTimeout(30 * 60_000)
    page.on("pageerror", (error) => console.error(`[v5 page] ${error.message}`))
    page.on("console", (message) => {
      reads.log(message.text())
      if (message.type() === "error") console.error(`[v5 page] ${message.text()}`)
    })
    await page.exposeFunction("v5Sign", async (challenge: string) => {
      const signed = await o.passkey.sign(Buffer.from(challenge, "hex"))
      return {
        authenticatorData: hex(signed.authenticatorData),
        clientDataJSON: hex(signed.clientDataJSON),
        signature: hex(signed.signature),
      }
    })
    await page.exposeFunction("v5Deposits", o.deposits)
    await page.exposeFunction("v5PaylinkRows", o.paylinkRows ?? (async () => []))
    await page.goto(origin)
    // A string, so the test runner's transform leaves the page's own dynamic import alone.
    await page.evaluate(`import("/index.js").then((module) => { globalThis.v5 = { module } })`)
    const tupleHere = (tuple: OxideEnvTuple) => ({
      ...tuple,
      enclaveUrl: `${origin}/enclave${enclave.pathname}`,
    })

    return {
      /** The PXE simulations since the last `reads.reset()`, by function selector. */
      reads,
      /** The errors the source node answered, by JSON-RPC method. An injected outage is not one. */
      nodeErrors: () => Object.fromEntries(nodeErrors.byMethod),
      /** Fails every call through `route` (`/node`, `/l1`) until called with `undefined`. */
      outage: (route: string | undefined) => {
        outage = route
      },
      aztecVersion: () =>
        page.evaluate(() => (globalThis as PageWindow).v5.module.aztecVersion as string),
      accountAddress: (params: { secretKey: string; network: string; contracts: unknown }) =>
        page.evaluate(
          ({ params, publicKeyHex }) =>
            (globalThis as PageWindow).v5.module.accountAddress({
              ...params,
              publicKeyHex,
            }) as Promise<string>,
          { params, publicKeyHex: `0x${o.passkey.pubkeyHex}` },
        ),
      /** Opens the account's session over the source node and keeps it in the page. */
      open: (
        params: Omit<SourceGenerationOpenParams, "account" | "nodeUrl" | "l1RpcUrl"> & {
          secretKey: string
        },
      ) =>
        page.evaluate(
          async ({ params, publicKey, origin }) => {
            const w = globalThis as PageWindow
            const bytes = (h: string) =>
              Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)))
            const { secretKey, ...rest } = params
            w.v5.session = await w.v5.module.open({
              ...rest,
              nodeUrl: `${origin}/node`,
              l1RpcUrl: `${origin}/l1`,
              account: {
                secretKey,
                passkey: {
                  publicKey,
                  sign: async (challenge: Uint8Array) => {
                    const signed = await w.v5Sign(
                      Array.from(challenge, (b) => b.toString(16).padStart(2, "0")).join(""),
                    )
                    return {
                      authenticatorData: bytes(signed.authenticatorData),
                      clientDataJSON: bytes(signed.clientDataJSON),
                      signature: bytes(signed.signature),
                    }
                  },
                },
              },
            })
            return w.v5.session.address as string
          },
          {
            params,
            origin,
            publicKey: { x: `0x${hex(o.passkey.pubkeyX)}`, y: `0x${hex(o.passkey.pubkeyY)}` },
          },
        ),
      frozenSummary: (tuple: OxideEnvTuple) =>
        page.evaluate(
          (tuple) =>
            (globalThis as PageWindow).v5.session.frozenSummary({
              tuple,
              depositDescriptors: () => (globalThis as PageWindow).v5Deposits(),
              paylinkRows: () => (globalThis as PageWindow).v5PaylinkRows(),
            }),
          tupleHere(tuple),
        ) as Promise<
          | {
              notes: string
              links: string
              deposits: number
              waiting: number
              waitingAmount: string
            }
          | undefined
        >,
      /** The open links among the page's payment link rows that a refund paid out on L1, by tx hash. */
      refundedLinks: (tuple: OxideEnvTuple) =>
        page.evaluate(
          (tuple) =>
            (globalThis as PageWindow).v5.session.refundedLinks({
              tuple,
              paylinkRows: () => (globalThis as PageWindow).v5PaylinkRows(),
            }),
          tupleHere(tuple),
        ) as Promise<string[]>,
      /** The session's refund runtime, called across the page boundary with plain data only. */
      refundRuntime: async (
        tuple: OxideEnvTuple,
        tipRecipient: string,
      ): Promise<SourceRefundRuntime> => {
        const identity = await page.evaluate(
          async ({ tuple, tipRecipient }) => {
            const w = globalThis as PageWindow
            w.v5.runtime = await w.v5.session.refundRuntime({
              tuple,
              tipRecipient,
              depositDescriptors: () => w.v5Deposits(),
              paylinkRows: () => w.v5PaylinkRows(),
            })
            return w.v5.runtime.identity as string
          },
          { tuple: tupleHere(tuple), tipRecipient },
        )
        const call = <T>(method: string, args: unknown[]) =>
          page.evaluate(
            ({ method, args }) => (globalThis as PageWindow).v5.runtime[method](...args),
            { method, args },
          ) as Promise<T>
        return {
          identity,
          validate: (asset) => call("validate", [asset]),
          candidates: (opts) => call("candidates", [opts]),
          plainExecutorCall: (recipient, relayerTip) =>
            call("plainExecutorCall", [recipient, relayerTip]),
          build: (selection, executorCall) => call("build", [selection, executorCall]),
          refunded: (ids) => call("refunded", [ids]),
        }
      },
      close: async () => {
        await browser?.close()
        server.close()
      },
    }
  } catch (error) {
    await browser?.close()
    server.close()
    throw error
  }
}

export type V5Bundle = Awaited<ReturnType<typeof startV5Bundle>>

/** Counts the v5 PXE's simulations by function selector, from its console log. */
export class BundleReads {
  bySelector = new Map<string, number>()

  reset() {
    this.bySelector.clear()
  }

  log(text: string) {
    const selector = /Simulating transaction execution request to (0x[0-9a-f]{8})/.exec(text)?.[1]
    if (selector) this.bySelector.set(selector, (this.bySelector.get(selector) ?? 0) + 1)
  }

  count(selectors: string[]) {
    return selectors.reduce((sum, selector) => sum + (this.bySelector.get(selector) ?? 0), 0)
  }
}

/** The JSON-RPC errors the source node answered through the page's proxy, by method. */
class NodeErrors {
  byMethod = new Map<string, string>()

  record(request: Buffer, answer: Buffer) {
    const list = (raw: Buffer): unknown[] => {
      try {
        const parsed: unknown = JSON.parse(raw.toString())
        return Array.isArray(parsed) ? parsed : [parsed]
      } catch {
        return []
      }
    }
    const requests = list(request) as { id?: unknown; method?: string }[]
    for (const { id, error } of list(answer) as { id?: unknown; error?: { message?: string } }[]) {
      if (!error) continue
      const method = requests.find((r) => r.id === id)?.method ?? "unknown"
      this.byMethod.set(method, error.message ?? JSON.stringify(error))
    }
  }
}
