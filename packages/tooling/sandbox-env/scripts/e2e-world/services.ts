// The sandbox's services for an E2E world, in this process: no process is spawned and no port opened. Each
// listens on its placeholder host (virtualNet.ts) or is routed there, and reaches the world's node and L1 through
// their placeholder URLs, which fetch routes in process. The resolver and relayer load from their runtime builds
// (`run.sh --build-only`), which carry their own dependency tree; they share nothing with this one but `fetch`.
import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import dotenv from "dotenv"
import { routeOrigin } from "../../../../sdk/test/lightnode/fetchRoutes.js"
import { PLACEHOLDERS } from "./placeholders.js"

const SANDBOX_ENV = join(import.meta.dirname, "../..")

/** A mock enclave seed: every world's enclave has the keys the snapshot registered. */
export const ENCLAVE_KEY_SEED = "obsidion-e2e-world"

export const readEnv = (path: string): Record<string, string> =>
  dotenv.parse(readFileSync(path, "utf8"))

export interface Service {
  name: string
  stop(): Promise<void>
}

/** Sets `env` on process.env while `fn` runs (a service reading its config from the environment), then restores it. */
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

/** The one-address SDN list sandbox-up's fixture server serves, at its placeholder origin. */
export function routeSdnFixture(): () => void {
  const body = readFileSync(join(SANDBOX_ENV, "scripts/dev-env/fixtures/sdn.xml"))
  return routeOrigin(
    PLACEHOLDERS.sdn,
    async () => new Response(body, { headers: { "content-type": "text/xml" } }),
  )
}

// ---- the mock enclave ----

const frame = (payload: Buffer) => {
  const out = Buffer.alloc(4 + payload.length)
  out.writeUInt32BE(payload.length, 0)
  payload.copy(out, 4)
  return out
}
const cors = { "access-control-allow-origin": "*" }

let enclave: Promise<{ dispatch(payload: Buffer): Promise<string> }> | undefined

/**
 * The mock TEE, once per process: every world's enclave has the same seeded keys and no chain state, so one runtime
 * serves them all. Routed as tee-proxy serves it (POST /rpc framed requests, GET /health).
 */
export async function routeMockEnclave(envFile: string): Promise<() => void> {
  enclave ??= withEnv(
    { ...readEnv(envFile), OXIDE_TEE_KEY_SEED: ENCLAVE_KEY_SEED, OXIDE_TEE_WORKERS: "2" },
    async () => {
      const pcr0 = Buffer.from(process.env.OXIDE_LOCAL_DEV_PCR0_HEX!.replace(/^0x/, ""), "hex")
      // As mock-oxide-tee/index.ts: fill bb's CRS cache once before the workers each read it.
      const { BackendType, Barretenberg } = await import("@aztec-foundation/bb.js")
      await (
        await Barretenberg.new({ backend: BackendType.Wasm, threads: 1, srsSize: 2 ** 19 })
      ).destroy()
      // The vendored enclave's start takes `{ listen: false }` and hands back its dispatcher; its typings predate that.
      const { startEnclave } = (await import("@oxide/tee-enclave/start.js")) as unknown as {
        startEnclave(
          attestation: { attest(userData: Buffer): Promise<Buffer> },
          opts: { listen: false },
        ): Promise<{ dispatch(payload: Buffer): Promise<string> }>
      }
      return startEnclave(
        { attest: async (userData: Buffer) => Buffer.concat([pcr0, userData]) },
        { listen: false },
      )
    },
  )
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

// ---- the resolver and the relayer, from their runtime builds ----

const runtimeDest = (service: string, pkg: string) =>
  join(SANDBOX_ENV, service, "runtime/yarn-project", pkg, "dest")

type Loop = { trigger(): Promise<void> }
/** Every running loop the services started (aztec's RunningPromise), which a change in the world runs at once. */
const loops = new Set<Loop>()
const tracked = new Set<string>()

/**
 * Registers each RunningPromise `service`'s runtime starts. Its loops keep their production intervals as a
 * backstop; the world runs them whenever its state changes ({@link runServiceLoops}).
 */
async function trackLoops(service: string): Promise<void> {
  if (tracked.has(service)) return
  tracked.add(service)
  const foundation = join(
    SANDBOX_ENV,
    service,
    "runtime/yarn-project/node_modules/@aztec-labs/foundation/dest/running-promise/index.js",
  )
  const { RunningPromise } = (await import(foundation)) as {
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

/** Runs every service loop now (or right after the run in flight): the chain they read just changed. */
export function runServiceLoops(): void {
  for (const loop of loops) loop.trigger().catch(() => {})
}

/** The resolver (watcher, CCIP gateway and sweeps), its gateway at the resolver placeholder, its store in `dataDir`. */
export async function startResolver(opts: { envFile: string; dataDir: string }): Promise<Service> {
  mkdirSync(opts.dataDir, { recursive: true })
  await trackLoops("resolver-service")
  const dest = runtimeDest("resolver-service", "resolver-service")
  const { loadConfig } = await import(join(dest, "config.js"))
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
  const { ResolverService } = await import(join(dest, "resolver_service.js"))
  const service = await ResolverService.create(config)
  await service.start()
  return { name: "resolver", stop: () => service.stop() }
}

/** The relayer (l1-operations) against the world's manifest, with its state database in `stateDir`. */
export async function startRelayer(opts: {
  envFile: string
  stateDir: string
  privateKey: string
}): Promise<Service> {
  const env = readEnv(opts.envFile)
  await trackLoops("oxide-relayer")
  const dest = runtimeDest("oxide-relayer", "oxide-relayer")
  const { createCliProgram } = await import(join(dest, "cli/command.js"))
  const { runRelayer } = await import(join(dest, "main.js"))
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
  // Its signer reads this while it runs, so it stays set for the world's lifetime.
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
