// The sandbox's services for an E2E world, in this process: no process is spawned and no port opened. Each
// listens on its placeholder host (virtualNet.ts) or is routed there, and reaches the world's node and L1 through
// their placeholder URLs, which fetch routes in process. The resolver loads from its workspace package's source
// (packages/backend), as the config service does (world.ts); the relayer is aztec-relay's own.
import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createOxide } from "@aztec-relay/oxide"
import { PublicSubmitter, Relayer } from "@aztec-relay/relayer"
import dotenv from "dotenv"
import { createPublicClient, getAddress, http, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { routeOrigin } from "../../../../sdk/test/lightnode/fetchRoutes.js"
import { startMockEnclave, type MockEnclave } from "./enclave.js"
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

let enclave: Promise<MockEnclave> | undefined

/**
 * The mock TEE, once per process: every world's enclave has the same seeded keys and no chain state, so one runtime
 * serves them all. Routed as tee-proxy serves it (POST /rpc framed requests, GET /health).
 */
export async function routeMockEnclave(envFile: string): Promise<() => void> {
  enclave ??= withEnv(readEnv(envFile), async () => {
    const pcr0 = Buffer.from(process.env.OXIDE_LOCAL_DEV_PCR0_HEX!.replace(/^0x/, ""), "hex")
    // As mock-oxide-tee/index.ts: fill bb's CRS cache once before the workers each read it.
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

// ---- the resolver, from its workspace package, and aztec-relay's relayer ----

const backendSource = (pkg: string) => join(SANDBOX_ENV, "../../backend", pkg, "src")

type Loop = { trigger(): Promise<void> }
/** Every running loop the services started (aztec's RunningPromise), which a change in the world runs at once. */
const loops = new Set<Loop>()
let tracking = false

/**
 * Registers each RunningPromise this process starts, the services' among them. The loops keep their production
 * intervals as a backstop; the world runs them whenever its state changes ({@link runServiceLoops}).
 */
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

/** Runs every service loop now (or right after the run in flight): the chain they read just changed. */
export function runServiceLoops(): void {
  for (const loop of loops)
    loop.trigger().catch((err: unknown) => console.warn("[e2e-world] a service loop failed:", err))
}

/** The resolver's CCIP gateway at the resolver placeholder, with its store in `dataDir`. */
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

/**
 * aztec-relay's relayer for the ledger and vault `envFile` names, with its state in `stateDir`. The mock enclave signs
 * the finalization of each Oxide withdrawal. It screens nothing: the L1 sim traces no transfer.
 */
export async function startRelayer(opts: { envFile: string; stateDir: string }): Promise<Service> {
  const env = readEnv(opts.envFile)
  await trackLoops()
  const node = createAztecNodeClient(PLACEHOLDERS.node)
  const l1 = createPublicClient({ chain: foundry, transport: http(PLACEHOLDERS.l1) })
  const relayer = new Relayer({
    node,
    l1,
    // The L1 mines each tx as it arrives, so a short poll only bounds a wait that should not happen.
    submitter: new PublicSubmitter(l1, privateKeyToAccount(env.RELAYER_PRIVATE_KEY as Hex), 20),
    ledger: AztecAddress.fromStringUnsafe(env.RELAY_LEDGER!),
    vault: getAddress(env.RELAY_VAULT!),
    statePath: join(opts.stateDir, "relayer.json"),
    oxide: createOxide({
      enclaveUrl: `${PLACEHOLDERS.enclave}/rpc`,
      withdrawer: getAddress(env.OXIDE_WITHDRAWER!),
      node,
      l1,
    }),
  })
  relayer.start()
  return { name: "relayer", stop: () => relayer.stop() }
}
