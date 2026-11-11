// One web wallet E2E world, entirely in this process: the generated snapshot (generate.ts) restored into a light
// node and L1, and the sandbox's services (config-service, account-service on PGlite, mock enclave, resolver, relayer)
// with a fixture coordinator speaking the shared stack's protocol (packages/sdk/test/shared-stack/server.ts). Every one
// sits at its placeholder origin (`*.e2e.invalid`): no port is opened and no process started. In-process clients reach
// them through `fetch`, a browser through its context's routes. One world runs in a process at a time.
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { dispatch, routeOrigin } from "../../../../sdk/test/lightnode/fetchRoutes.js"
import { accountServiceDatabase } from "./pglite.js"
import { PLACEHOLDERS } from "./placeholders.js"
import {
  readEnv,
  routeMockEnclave,
  routeSdnFixture,
  runServiceLoops,
  startRelayer,
  startResolver,
  withEnv,
  type Service,
} from "./services.js"
import type { E2EWorld } from "./types.js"
import { installVirtualListen, nodeHandler } from "./virtualNet.js"

export type { E2EWorld }

/** Anvil #8, the relayer's key in the shared stack: not the deployer, so the two never race on a nonce. */
const RELAYER_KEY = "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97"
/** Anvil's first dev key: the sandbox deployer, which owns the test token's mint. */
const DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
/** The account-service blocklist's domain: the sandbox deploy's ENS domain. */
const ENS_DOMAIN = "sandbox.oxide"

let running = false

export async function startE2EWorld(snapshotDir: string): Promise<E2EWorld> {
  if (running)
    throw new Error(
      "one E2E world at a time in a process: its services hold the placeholder origins",
    )
  running = true
  installVirtualListen()
  const dir = mkdtempSync(join(tmpdir(), "e2e-world-"))
  const unroutes: (() => void)[] = []
  const services: Service[] = []
  // A service's own state (an invite, the coordinator's transfers) changes outside any block: a request that may
  // write signals a change as a new block does.
  const serviceListeners = new Set<() => void>()
  let servicePending = false
  const serviceChanged = () => {
    if (servicePending || serviceListeners.size === 0) return
    servicePending = true
    setTimeout(() => {
      servicePending = false
      serviceListeners.forEach((listener) => listener())
    })
  }
  const signalling =
    (handler: (request: Request) => Promise<Response>) => async (request: Request) => {
      const response = await handler(request)
      if (request.method !== "GET" && request.method !== "OPTIONS") serviceChanged()
      return response
    }

  // ---- the chain: light node and L1, at their placeholders ----
  const { startWorld } = await import("../../../../sdk/test/lightnode/world.js")
  // A sequencer takes a moment to include a tx, and the wallet shows a sent tx in that gap: kept as
  // short as a spec polling for it still sees it.
  const world = await startWorld({ inclusionDelayMs: 250 })
  await world.restore(join(snapshotDir, "world"))
  unroutes.push(world.routeAt({ node: PLACEHOLDERS.node, l1: PLACEHOLDERS.l1 }))
  unroutes.push(
    routeOrigin(
      PLACEHOLDERS.nodeAlias,
      async (request) =>
        dispatch(
          new Request(request.url.replace(PLACEHOLDERS.nodeAlias, PLACEHOLDERS.node), {
            method: request.method,
            headers: request.headers,
            body: request.method === "GET" ? undefined : await request.text(),
          }),
        )!,
    ),
  )

  // ---- what the manifest names: the SDN list and the mock enclave ----
  unroutes.push(routeSdnFixture())
  unroutes.push(await routeMockEnclave(join(snapshotDir, "env", "mock-tee.env")))

  // ---- config-service: the snapshot's manifest, and a profile minted now (profiles expire) ----
  const manifestPath = join(snapshotDir, "oxide-sandbox.json")
  const { buildSandboxProfile, writeProfileFile, SANDBOX_HOLDING_COPY_PATH } = await import(
    "../../../../backend/config-service/src/generateSandboxProfile.js"
  )
  const { createPublicClient, createWalletClient, erc20Abi, http, parseAbi } = await import("viem")
  const l1 = createPublicClient({ transport: http(PLACEHOLDERS.l1) })
  const profile = await buildSandboxProfile({
    envelope: JSON.parse(readFileSync(join(snapshotDir, "obsidion-envelope.json"), "utf8")),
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
  })
  mkdirSync(join(dir, "profiles"))
  writeProfileFile(join(dir, "profiles", "sandbox.json"), profile)
  const { createConfigServiceApp } = await import("../../../../backend/config-service/src/serve.js")
  const config = createConfigServiceApp({
    profilesDir: join(dir, "profiles"),
    oxideSandboxManifestPath: manifestPath,
  })
  unroutes.push(routeOrigin(PLACEHOLDERS.config, nodeHandler(config as never)))

  // ---- account-service on its own PGlite database ----
  const accountDb = await accountServiceDatabase(ENS_DOMAIN)
  const accountEnv = {
    ...readEnv(join(snapshotDir, "env", "account-service.env")),
    CONFIG_PROFILE_URL: `${PLACEHOLDERS.config}/profiles/sandbox.json`,
    OXIDE_ACCOUNT_L1_RPC_URL: PLACEHOLDERS.l1,
  }
  // Its config and secrets read process.env while it boots; it has its env for that long only.
  const account = await withEnv(accountEnv, async () => {
    const { createApp, resolveBootConfig } = await import(
      "../../../../backend/account-service/app.js"
    )
    const { config: accountConfig } = await resolveBootConfig(accountEnv)
    return createApp(accountConfig, {
      pools: { ledger: accountDb as never, limiter: accountDb as never },
    })
  })
  unroutes.push(routeOrigin(PLACEHOLDERS.account, signalling(nodeHandler(account.app as never))))
  services.push({ name: "account-service", stop: () => account.shutdown() })

  // ---- the resolver (watcher, CCIP gateway, sweeps) and the relayer (l1-operations) ----
  services.push(
    await startResolver({
      envFile: join(snapshotDir, "env", "resolver.env"),
      dataDir: join(dir, "resolver"),
    }),
  )
  services.push(
    await startRelayer({
      envFile: join(snapshotDir, "env", "relayer.env"),
      stateDir: dir,
      privateKey: RELAYER_KEY,
    }),
  )
  // The services' loops keep their production intervals as a backstop; a new block runs them at once.
  unroutes.push(world.onChange(runServiceLoops))

  // ---- the mock OHTTP relay and gateway, for the build that pins OHTTP (mock-ohttp-relay/pins) ----
  const { relayHandler, sandboxGateway } = await import("../../mock-ohttp-relay/mockOhttp.js")
  const relayedOrigins = new Set<string>()
  const gateway = await sandboxGateway(
    {
      node: PLACEHOLDERS.node,
      l1: PLACEHOLDERS.l1,
      account: PLACEHOLDERS.account,
      resolver: PLACEHOLDERS.resolver,
    },
    (input, init) => {
      relayedOrigins.add(new URL(String(input)).origin)
      return fetch(input, init)
    },
  )
  unroutes.push(routeOrigin(PLACEHOLDERS.relay, relayHandler(nodeHandler(gateway as never))))

  // ---- the suite's own L1 key and withdrawal recipient, as the shared coordinator's `activate` hands out ----
  const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts")
  const { foundry } = await import("viem/chains")
  const suiteKey = generatePrivateKey()
  const recipient = privateKeyToAccount(generatePrivateKey()).address
  await world.l1.chain.setBalance(privateKeyToAccount(suiteKey).address, 10n ** 20n)

  // ---- the coordinator: the shared stack's fixture protocol, for this world alone ----
  const node = world.node as unknown as {
    mineBlock(): Promise<void>
    warpL2TimeAtLeastBy(seconds: number): Promise<void>
    getBlockNumber(): Promise<number>
  }
  const { oxideManifestEntries } = await import("@obsidion/core/oxide")
  const deployment = (
    oxideManifestEntries(JSON.parse(readFileSync(manifestPath, "utf8"))) as {
      token: `0x${string}`
      portal: `0x${string}`
    }[]
  ).at(-1)!
  const tokenAbi = parseAbi([
    "function mint(address to, uint256 amount)",
    "function transfer(address to, uint256 amount) returns (bool)",
  ])
  /** Sends `functionName` on the token as `key` and waits for its receipt. */
  const sendAs = async (key: `0x${string}`, functionName: "mint" | "transfer", args: unknown[]) => {
    const wallet = createWalletClient({
      account: privateKeyToAccount(key),
      chain: foundry,
      transport: http(PLACEHOLDERS.l1),
    })
    const hash = await wallet.writeContract({
      address: deployment.token,
      abi: tokenAbi,
      functionName,
      args,
    } as never)
    const receipt = await l1.waitForTransactionReceipt({ hash, pollingInterval: 50 })
    if (receipt.status !== "success") throw new Error(`${functionName} reverted: ${hash}`)
    return hash
  }
  // The shared coordinator pays out of a treasury because suites share its nonce; a world mints to its one suite.
  const mintToSuite = (amount: bigint) =>
    sendAs(DEPLOYER_KEY, "mint", [privateKeyToAccount(suiteKey).address, amount])
  const operations: Record<string, (body: Record<string, unknown>) => Promise<unknown>> = {
    health: async () => ({ ok: true }),
    activate: async () => ({ privateKey: suiteKey, recipient }),
    progress: async (body) => {
      const count = Math.min(Number(body.count ?? 1), 10)
      const target = Number(body.after ?? (await node.getBlockNumber())) + count
      while ((await node.getBlockNumber()) < target) await node.mineBlock()
      return { block: await node.getBlockNumber() }
    },
    warp: async (body) => {
      await node.warpL2TimeAtLeastBy(Number(body.seconds))
      return { ok: true }
    },
    sipa: async (body) => {
      const to = String(body.to)
      if (!/^0x[a-fA-F0-9]{40}$/.test(to)) throw new Error("Invalid SIPA address")
      const amount = BigInt(String(body.amount))
      await mintToSuite(amount)
      return { transaction: await sendAs(suiteKey, "transfer", [to, amount]) }
    },
    deposit: async (body) => {
      const amount = BigInt(String(body.amount))
      await mintToSuite(amount)
      const { depositThroughPortal } = await import("../../../../sdk/src/sandbox/depositRail.js")
      const { AztecAddress } = await import("@aztec-labs/aztec.js/addresses")
      return depositThroughPortal({
        l1RpcUrl: PLACEHOLDERS.l1,
        node: world.node as never,
        token: deployment.token,
        portal: deployment.portal,
        depositorKey: suiteKey,
        recipient: AztecAddress.fromStringUnsafe(String(body.to)),
        amount,
        advance: () => node.mineBlock(),
        log: () => {},
      })
    },
  }
  unroutes.push(
    routeOrigin(
      PLACEHOLDERS.coordinator,
      signalling(async (request) => {
        const operation = new URL(request.url).pathname.slice(1)
        const handler = operations[operation]
        try {
          if (!handler) throw new Error(`no operation ${operation} in this world`)
          const text = await request.text()
          return Response.json(await handler(text ? JSON.parse(text) : {}))
        } catch (err) {
          return Response.json(
            { error: err instanceof Error ? err.message : String(err) },
            { status: 500 },
          )
        }
      }),
    ),
  )

  const suite = `world-${randomUUID().slice(0, 8)}`
  return {
    env: {
      AZTEC_NODE_URL: PLACEHOLDERS.node,
      E2E_L1_RPC: PLACEHOLDERS.l1,
      L1_RPC_URL: PLACEHOLDERS.l1,
      OXIDE_MANIFEST_URL: `${PLACEHOLDERS.config}/oxide/sandbox.json`,
      E2E_PROFILE_URL: `${PLACEHOLDERS.config}/profiles/sandbox.json`,
      E2E_COORDINATOR_URL: `${PLACEHOLDERS.coordinator}/`,
      E2E_SUITE_ID: suite,
      E2E_RUN_KEY: suite,
      E2E_L1_PRIVATE_KEY: suiteKey,
      E2E_L1_RECIPIENT: recipient,
    },
    accountDb,
    relayedOrigins: () => [...relayedOrigins],
    onChange: (listener) => {
      serviceListeners.add(listener)
      const offChains = world.onChange(listener)
      return () => {
        serviceListeners.delete(listener)
        offChains()
      }
    },
    async stop() {
      try {
        await Promise.all(services.map((service) => service.stop()))
        for (const unroute of unroutes) unroute()
        await world.stop()
        await accountDb.db.close()
        rmSync(dir, { recursive: true, force: true })
      } finally {
        running = false
      }
    },
  }
}
