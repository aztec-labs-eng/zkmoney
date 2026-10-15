import { createServer, type Server } from "node:http"
import { readFile } from "node:fs/promises"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { chromium, type Browser, type Page } from "@playwright/test"
import { dist } from "@obsidion/generation-v5/check"
import type {
  FrozenDepositDescriptor,
  OxideEnvTuple,
  SourceGenerationOpenParams,
  SourceRefundRuntime,
} from "@obsidion/core/types"
import type { SoftwareWebauthnKey } from "../../../../sdk/test/utils/softwareWebauthn.js"

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".json": "application/json",
}

/** `@obsidion/core`'s built types, where the page finds the wire code that talks to the worker. */
const wire = fileURLToPath(new URL("../../../../core/dist/types", import.meta.url))

/** The web wallet's isolation headers, which the bundle's multithreaded prover needs. */
const ISOLATION = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
}

/**
 * Serves the v5 bundle from `dist/` at the root, as the web wallet serves it at `generations/v5/`.
 * The source's node, the L1 and the enclave are proxied under the same origin, so the page needs no
 * CORS from servers that a test starts.
 */
async function serveBundle(upstreams: Record<string, string>): Promise<Server> {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname
    const route = Object.keys(upstreams).find(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`),
    )
    try {
      if (route) {
        const body = req.method === "POST" ? await readBody(req) : undefined
        const upstream = await fetch(upstreams[route]! + path.slice(route.length), {
          method: req.method,
          headers: { "content-type": req.headers["content-type"] ?? "application/json" },
          body,
        })
        res.writeHead(upstream.status, {
          ...ISOLATION,
          "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
        })
        return res.end(Buffer.from(await upstream.arrayBuffer()))
      }
      if (path === "/") {
        res.writeHead(200, { ...ISOLATION, "content-type": "text/html" })
        return res.end("<!doctype html><title>v5 source generation</title>")
      }
      // The page connects to the worker with the wallet's own wire code.
      const root = path.startsWith("/__wire/") ? wire : dist
      const file = normalize(join(root, path.replace(/^\/__wire\//, "/")))
      if (!file.startsWith(root)) return res.writeHead(404).end()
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
}

/**
 * The v5 source generation in a headless browser, driven through the same plain-data boundary the
 * web wallet uses. The page signs with `passkey` through Node, and reads deposit descriptors from
 * `deposits`.
 */
export async function startV5Bundle(o: {
  nodeUrl: string
  l1RpcUrl: string
  enclaveUrl: string
  passkey: SoftwareWebauthnKey
  deposits: () => Promise<FrozenDepositDescriptor[]>
}) {
  const enclave = new URL(o.enclaveUrl)
  const server = await serveBundle({
    "/node": o.nodeUrl,
    "/l1": o.l1RpcUrl,
    "/enclave": enclave.origin,
  })
  const { port } = server.address() as { port: number }
  const origin = `http://127.0.0.1:${port}`
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    const page: Page = await browser.newPage()
    page.setDefaultTimeout(30 * 60_000)
    page.on("pageerror", (error) => console.error(`[v5 page] ${error.message}`))
    page.on("console", (message) => {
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
    await page.goto(origin)
    // A string, so the test runner's transform leaves the page's own dynamic import alone.
    await page.evaluate(`import("/__wire/sourceGenerationWire.js").then(async (wire) => {
      const worker = new Worker("/worker.js", { type: "module" })
      globalThis.v5 = { module: await wire.connectSourceGeneration(worker) }
    })`)
    const tupleHere = (tuple: OxideEnvTuple) => ({
      ...tuple,
      enclaveUrl: `${origin}/enclave${enclave.pathname}`,
    })

    return {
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
            }),
          tupleHere(tuple),
        ) as Promise<{ notes: string; deposits: number; waiting: number } | undefined>,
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
          build: (selection, recipient, relayerTip) =>
            call("build", [selection, recipient, relayerTip]),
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
