import { readFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { homedir } from "node:os"
import path from "node:path"
import { mergeConfig, type Connect, type Plugin } from "vite"
import { createPublicClient, createWalletClient, http, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import bundle from "../bundle/vite.config"

const NODE = process.env.AZTEC_NODE_URL ?? "https://testnet-v6.rpc2.aztec-labs.com"
const L1 =
  process.env.SEPOLIA_RPC_URL ??
  (process.env.ALCHEMY_API_KEY
    ? `https://eth-sepolia.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}`
    : "https://ethereum-sepolia-rpc.publicnode.com")
const KEY_FILE =
  process.env.KOHAKU_SEPOLIA_KEY_FILE ?? path.join(homedir(), ".capy/work/kohaku-spike/sepolia.key")

const body = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let text = ""
    req.on("data", (chunk) => (text += chunk))
    req.on("end", () => resolve(text))
    req.on("error", reject)
  })

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.statusCode = status
  res.setHeader("content-type", "application/json")
  res.end(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v)))
}

/** Forwards a JSON-RPC body to `target`, adding a credential the page must not hold. */
const relay =
  (target: string, headers: Record<string, string> = {}): Connect.NextHandleFunction =>
  async (req, res) => {
    try {
      const reply = await fetch(target + (req.url === "/" ? "" : req.url), {
        method: req.method,
        headers: { "content-type": "application/json", ...headers },
        body: req.method === "GET" ? undefined : await body(req),
      })
      res.statusCode = reply.status
      res.setHeader("content-type", reply.headers.get("content-type") ?? "application/json")
      res.end(Buffer.from(await reply.arrayBuffer()))
    } catch (e) {
      json(res, 502, { error: (e as Error).message })
    }
  }

/**
 * What a wallet holds outside the page: the Aztec node's API key, the L1 RPC's key, and a test
 * wallet that signs the L1 transactions a shield returns. The page reaches them on its own origin.
 */
const walletBackend = (): Plugin => {
  const install = (app: Connect.Server) => {
    const account = privateKeyToAccount(readFileSync(KEY_FILE, "utf8").trim() as Hex)
    const l1 = createPublicClient({ chain: sepolia, transport: http(L1) })
    const signer = createWalletClient({ account, chain: sepolia, transport: http(L1) })
    app.use(
      "/rpc/aztec",
      relay(NODE, { "x-api-key": process.env.STAGING_AZTEC_NODE_API_KEY ?? "" }),
    )
    app.use("/rpc/l1", relay(L1))
    app.use("/test-wallet/address", (_req, res) => json(res, 200, { address: account.address }))
    app.use("/test-wallet/send", async (req, res) => {
      try {
        const { txns } = JSON.parse(await body(req)) as {
          txns: { to: Hex; data: Hex; value: string }[]
        }
        const hashes: Hex[] = []
        for (const txn of txns) {
          const hash = await signer.sendTransaction({ ...txn, value: BigInt(txn.value) })
          await l1.waitForTransactionReceipt({ hash })
          hashes.push(hash)
        }
        json(res, 200, { hashes })
      } catch (e) {
        json(res, 500, { error: (e as Error).message })
      }
    })
  }
  return {
    name: "kohaku-demo-wallet-backend",
    configureServer: (server) => install(server.middlewares),
    configurePreviewServer: (server) => install(server.middlewares),
  }
}

const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
}

/** A Kohaku host page for the plugin on zk.money's testnet. */
export default mergeConfig(bundle, {
  root: __dirname,
  logLevel: "info",
  define: { "process.env.LOG_LEVEL": JSON.stringify(process.env.LOG_LEVEL ?? "info") },
  plugins: [walletBackend()],
  server: { host: "127.0.0.1", headers: isolation },
  preview: { host: "127.0.0.1", headers: isolation },
  build: { outDir: path.resolve(__dirname, "dist"), manifest: false },
})
