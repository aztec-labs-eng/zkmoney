import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  ACCOUNT_SERVICE_ENV_PATH,
  MOCK_TEE_ENV_PATH,
  RELAYER_ENV_PATH,
  RESOLVER_ENV_PATH,
  SANDBOX_DEPLOY_STATE_PATH,
} from "../sandboxPaths.js"

import { dispatch } from "../../../../sdk/test/lightnode/fetchRoutes.js"
import { PLACEHOLDERS } from "./placeholders.js"
import { routeMockEnclave } from "./services.js"

const ANVIL_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

const HERE = dirname(fileURLToPath(import.meta.url))
const SANDBOX_ENV = resolve(HERE, "../..")
const REPO = resolve(SANDBOX_ENV, "../../..")
const out = resolve(process.argv[2] ?? join(REPO, ".test-all/e2e-world"))

function run(
  label: string,
  cmd: string,
  args: string[],
  env: Record<string, string>,
  cwd = SANDBOX_ENV,
) {
  const started = performance.now()
  return new Promise<void>((done, fail) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" })
    child.on("exit", (code) => {
      console.log(
        `[e2e-world] ${label}: exit ${code} in ${Math.round(performance.now() - started)}ms`,
      )
      if (code === 0) done()
      else fail(new Error(`${label} exited ${code}`))
    })
  })
}

async function bridge(origin: string): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const reply = await dispatch(
      new Request(`${origin}${req.url}`, {
        method: req.method,
        headers: { "content-type": req.headers["content-type"] ?? "application/json" },
        body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
      }),
    )!
    res.writeHead(reply.status, Object.fromEntries(reply.headers))
    res.end(Buffer.from(await reply.arrayBuffer()))
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((done) => server.close(() => done())),
  }
}

const { startWorld } = await import("../../../../sdk/test/lightnode/world.js")
const world = await startWorld()
const unrouteChain = world.routeAt({ node: PLACEHOLDERS.node, l1: PLACEHOLDERS.l1 })
const nodeBridge = await bridge(PLACEHOLDERS.node)
const l1Bridge = await bridge(PLACEHOLDERS.l1)
const http = { nodeUrl: nodeBridge.url, l1Url: l1Bridge.url }
console.log(`[e2e-world] node ${http.nodeUrl}, L1 ${http.l1Url}`)

const env = {
  L1_RPC_URL: http.l1Url,
  AZTEC_NODE_URL: http.nodeUrl,
  CI: "true",
  OXIDE_SANDBOX_VAULTS: "0",
  OXIDE_SANDBOX_OLD_PATH: "1",
  OXIDE_SANDBOX_RESOLVER_GATEWAY_URL: `${PLACEHOLDERS.resolver}/{sender}/{data}.json`,
  OXIDE_SANDBOX_ENCLAVE_URL: `${PLACEHOLDERS.enclave}/rpc`,
  OXIDE_SANDBOX_ACCOUNT_SERVICE_URL: PLACEHOLDERS.account,
  ADMIN_SECRET_KEY: (await import("@aztec-labs/foundation/curves/bn254")).Fr.random().toString(),
}
mkdirSync(out, { recursive: true })
const stateRoot = process.env.SANDBOX_STATE_ROOT
if (!stateRoot || existsSync(dirname(SANDBOX_DEPLOY_STATE_PATH)))
  throw new Error(
    "generate.ts needs SANDBOX_STATE_ROOT, a fresh directory for the deploys' files (bootstrap.sh's e2e_world)",
  )
const manifestPath = join(out, "oxide-sandbox.json")
try {
  const { etchMainnetAllocs, pinSUsdsAtPar } = await import("../lib/sandboxFork.js")
  const { createPublicClient, http: viemHttp } = await import("viem")
  const sim = createPublicClient({ transport: viemHttp(http.l1Url) })
  const etched = await etchMainnetAllocs(sim)
  await pinSUsdsAtPar(sim)
  console.log(`[e2e-world] etched ${etched} mainnet accounts, sUSDS at par`)
  await run(
    "oxide:sandbox:deploy",
    "pnpm",
    ["run", "oxide:sandbox:deploy", "--manifestPath", manifestPath],
    env,
  )
  const version =
    process.env.CONTRACT_VERSION ??
    (await import("@obsidion/core/constants")).CONTRACT_SERVICE_VERSION
  await run(
    "deploy:contracts",
    "pnpm",
    [
      "exec",
      "tsx",
      "scripts/deployContracts.ts",
      "--version",
      String(version),
      "--l1RpcUrl",
      http.l1Url,
    ],
    {
      ...env,
      OXIDE_MANIFEST_URL: manifestPath,
      MANIFEST_SLICE_PATH: join(out, "obsidion-envelope.json"),
      SKIP_OIDC_JWKS_ON_SANDBOX: "true",
    },
  )
  const unrouteEnclave = await routeMockEnclave(MOCK_TEE_ENV_PATH)
  try {
    const started = performance.now()
    const { registerLiveEnclave } = await import("../lib/oxideTeeRegistration.js")
    const { createAztecNodeClient } = await import("@aztec-labs/aztec.js/node")
    const { createExtendedL1Client } = await import("@aztec-labs/ethereum/client")
    const { OxidePortalContract } = await import("@oxide/l1-contracts/oxide_portal.js")
    const { TeeRegistryContract } = await import("@oxide/l1-contracts/tee_registry.js")
    const { foundry } = await import("viem/chains")
    const { readSandboxManifest, sandboxPortal, sandboxTuple } = await import(
      "../sandboxManifest.js"
    )
    const current = sandboxTuple(readSandboxManifest(manifestPath), sandboxPortal())
    const l1Client = createExtendedL1Client([PLACEHOLDERS.l1], ANVIL_KEY_0, foundry)
    const portal = new OxidePortalContract(l1Client, current.portal as `0x${string}`)
    const teeRegistry = new TeeRegistryContract(l1Client, await portal.getTeeRegistry())
    await registerLiveEnclave({
      enclaveUrl: `${PLACEHOLDERS.enclave}/rpc`,
      teeRegistry,
      l1Client,
      node: createAztecNodeClient(PLACEHOLDERS.node),
    })
    console.log(`[e2e-world] enclave registered in ${Math.round(performance.now() - started)}ms`)
  } finally {
    unrouteEnclave()
  }
  const { buildSandboxProfile, SANDBOX_HOLDING_COPY_PATH } = await import(
    "../../../../backend/config-service/src/generateSandboxProfile.js"
  )
  const { erc20Abi } = await import("viem")
  const l1 = createPublicClient({ transport: viemHttp(PLACEHOLDERS.l1) })
  const placeholderProfile = await buildSandboxProfile({
    envelope: JSON.parse(readFileSync(join(out, "obsidion-envelope.json"), "utf8")),
    manifest: JSON.parse(readFileSync(manifestPath, "utf8")),
    endpoints: {
      nodeUrl: PLACEHOLDERS.node,
      l1RpcUrl: PLACEHOLDERS.l1,
      accountServiceUrl: PLACEHOLDERS.account,
      zkmoneyApiUrl: "http://analytics.e2e.invalid",
      paylinkDomain: "http://wallet.e2e.invalid",
      oxideManifestUrl: `${PLACEHOLDERS.config}/oxide/sandbox.json`,
    },
    readSymbol: (token: string) =>
      l1.readContract({ address: token as `0x${string}`, abi: erc20Abi, functionName: "symbol" }),
    holdingCopy: JSON.parse(readFileSync(SANDBOX_HOLDING_COPY_PATH, "utf8")),
    expires: false,
  })
  writeFileSync(join(out, "profile-placeholder.json"), JSON.stringify(placeholderProfile, null, 2))
  rmSync(join(out, "world"), { recursive: true, force: true })
  await world.snapshot(join(out, "world"))
  mkdirSync(join(out, "env"), { recursive: true })
  writeFileSync(join(out, "env", "operator.env"), `ADMIN_SECRET_KEY=${env.ADMIN_SECRET_KEY}\n`)
  for (const [name, from] of Object.entries({
    "account-service": ACCOUNT_SERVICE_ENV_PATH,
    "relayer": RELAYER_ENV_PATH,
    "resolver": RESOLVER_ENV_PATH,
    "mock-tee": MOCK_TEE_ENV_PATH,
  }))
    if (existsSync(from)) cpSync(from, join(out, "env", `${name}.env`))
  console.log(`[e2e-world] snapshot in ${out}`)
} catch (err) {
  console.error(err)
  process.exitCode = 1
} finally {
  await nodeBridge.close()
  await l1Bridge.close()
  unrouteChain()
  await world.stop()
  process.exit(process.exitCode ?? 0)
}
