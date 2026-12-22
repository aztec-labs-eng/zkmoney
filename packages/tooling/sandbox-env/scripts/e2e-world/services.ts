import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import dotenv from "dotenv"
import { routeOrigin } from "../../../../sdk/test/lightnode/fetchRoutes.js"
import { startMockEnclave, type MockEnclave } from "./enclave.js"
import { PLACEHOLDERS } from "./placeholders.js"

const SANDBOX_ENV = join(import.meta.dirname, "../..")

export const ENCLAVE_KEY_SEED = "obsidion-e2e-world"

export const readEnv = (path: string): Record<string, string> =>
  dotenv.parse(readFileSync(path, "utf8"))

export interface Service {
  name: string
  stop(): Promise<void>
}

export async function withEnv<T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

export function routeSdnFixture(): () => void {
  const body = readFileSync(join(SANDBOX_ENV, "scripts/dev-env/fixtures/sdn.xml"))
  return routeOrigin(
    PLACEHOLDERS.sdn,
    async () => new Response(body, { headers: { "content-type": "text/xml" } }),
  )
}

const frame = (payload: Buffer) => {
  const out = Buffer.alloc(4 + payload.length)
  out.writeUInt32BE(payload.length, 0)
  payload.copy(out, 4)
  return out
}
const cors = { "access-control-allow-origin": "*" }

let enclave: Promise<MockEnclave> | undefined

export async function routeMockEnclave(envFile: string): Promise<() => void> {
  enclave ??= withEnv(readEnv(envFile), async () => {
    const pcr0 = Buffer.from(process.env.OXIDE_LOCAL_DEV_PCR0_HEX!.replace(/^0x/, ""), "hex")
    const { BackendType, Barretenberg } = await import("@aztec-foundation/bb.js")
    await (
      await Barretenberg.new({ backend: BackendType.Wasm, threads: 1, srsSize: 2 ** 19 })
    ).destroy()
    return startMockEnclave({
      seed: ENCLAVE_KEY_SEED,
      attest: async (userData) => Buffer.concat([pcr0, userData]),
      workers: 2,
    })
  })
  const { dispatch } = await enclave
  return routeOrigin(PLACEHOLDERS.enclave, async (request) => {
    const path = new URL(request.url).pathname
    if (request.method === "OPTIONS")
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-methods": "GET, POST",
          "access-control-allow-headers": "content-type, x-oxide-tee",
        },
      })
    if (request.method === "GET" && path === "/health")
      return new Response("OK\n", { headers: cors })
    if (request.method !== "POST" || path !== "/rpc")
      return new Response("not found\n", { status: 404, headers: cors })
    const body = Buffer.from(await request.arrayBuffer())
    const reply = await dispatch(body.subarray(4, 4 + body.readUInt32BE(0)))
    return new Response(frame(Buffer.from(reply, "utf8")), {
      headers: { ...cors, "content-type": "application/octet-stream" },
    })
  })
}

const backendSource = (pkg: string) => join(SANDBOX_ENV, "../../backend", pkg, "src")

type Loop = { trigger(): Promise<void> }
const loops = new Set<Loop>()
let tracking = false

async function trackLoops(): Promise<void> {
  if (tracking) return
  tracking = true
  const { RunningPromise } = (await import(
    "@aztec-labs/foundation/running-promise"
  )) as unknown as {
    RunningPromise: { prototype: { start(): void; stop(): Promise<void> } }
  }
  const { start, stop } = RunningPromise.prototype
  RunningPromise.prototype.start = function (this: Loop) {
    loops.add(this)
    return start.call(this)
  }
  RunningPromise.prototype.stop = function (this: Loop) {
    loops.delete(this)
    return stop.call(this)
  }
}

export function runServiceLoops(): void {
  for (const loop of loops)
    loop.trigger().catch((err: unknown) => console.warn("[e2e-world] a service loop failed:", err))
}

export async function startResolver(opts: { envFile: string; dataDir: string }): Promise<Service> {
  mkdirSync(opts.dataDir, { recursive: true })
  await trackLoops()
  const source = backendSource("resolver-service")
  const { loadConfig, runGateway } = await import(join(source, "index.js"))
  const config = await withEnv(
    {
      ...readEnv(opts.envFile),
      OXIDE_RESOLVER_AZTEC_NODE_URL: PLACEHOLDERS.node,
      OXIDE_RESOLVER_L1_RPC_URL: PLACEHOLDERS.l1,
      OXIDE_RESOLVER_HTTP_HOST: new URL(PLACEHOLDERS.resolver).hostname,
      OXIDE_RESOLVER_HTTP_PORT: "80",
      OXIDE_RESOLVER_DATA_DIR: opts.dataDir,
      OXIDE_RESOLVER_REDIS_URL: "memory:",
      OXIDE_RESOLVER_RATE_REQUESTS_PER_HOUR: "100000",
      OXIDE_RESOLVER_SDN_URL: `${PLACEHOLDERS.sdn}/SDN.XML`,
    },
    async () => loadConfig(),
  )
  const service = await runGateway(config)
  return { name: "resolver", stop: () => service.stop() }
}

export async function startRelayer(opts: {
  envFile: string
  stateDir: string
  privateKey: string
}): Promise<Service> {
  const env = readEnv(opts.envFile)
  await trackLoops()
  const source = backendSource("oxide-relayer")
  const { createCliProgram } = await import(join(source, "cli/command.js"))
  const { runRelayer } = await import(join(source, "main.js"))
  let config: unknown
  await createCliProgram((parsed: unknown) => void (config = parsed)).parseAsync([
    "node",
    "oxide-relayer",
    "run",
    ...["--deployment-env-manifest", `${PLACEHOLDERS.config}/oxide/sandbox.json`],
    ...["--portal", env.OXIDE_PORTAL!],
    ...["--read-l1-rpc", PLACEHOLDERS.l1],
    ...["--aztec-node", PLACEHOLDERS.node],
    ...["--modes", env.OXIDE_RELAYER_MODES ?? "l1-operations"],
    ...["--allow-unprofitable", "true"],
    ...["--signer", "env", "--private-key-env", "E2E_WORLD_RELAYER_KEY"],
    ...["--state", join(opts.stateDir, "relayer.{portal}.sqlite3")],
    ...["--sdn-url", `${PLACEHOLDERS.sdn}/SDN.XML`],
  ])
  process.env.E2E_WORLD_RELAYER_KEY = opts.privateKey
  const shutdown = new AbortController()
  const running = (runRelayer(config, { shutdownSignal: shutdown.signal }) as Promise<void>).catch(
    (err) =>
      console.error(`[e2e-world] relayer stopped: ${err instanceof Error ? err.message : err}`),
  )
  return {
    name: "relayer",
    stop: async () => {
      shutdown.abort()
      await running
    },
  }
}
