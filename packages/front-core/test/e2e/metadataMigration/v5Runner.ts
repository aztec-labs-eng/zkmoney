/**
 * The Oxide v5 release as a migration source: the pinned source-runner artifact runs its own Aztec 5.2.0 rollup and
 * portals on the sandbox's anvil, and a mock enclave from the same artifact signs its refunds. The sandbox rollup is
 * the destination. Only L1 addresses, chain data and public keys cross from the runner, as in production.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { copyFile, mkdir, mkdtemp } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { FrozenDepositDescriptor, OxideEnvTuple } from "@obsidion/core/types"
import { fetchArtifact, runnerSpawnArgs, unpackArtifact } from "@oxide/migration-lib/artifact.js"
import { RunnerClient } from "@oxide/migration-lib/runner_client.js"
import {
  isFromCheckout,
  readSourceList,
  type PinnedSource,
} from "@oxide/migration-lib/source_list.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  erc20Abi,
  http,
  parseAbi,
  parseEventLogs,
  publicActions,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"
import { foundry } from "viem/chains"
import { mintTestTokens } from "../../../../sdk/test/utils/tee/oxidePortalHarness.js"

/** The pinned Oxide v5 release in vendor/oxide's source list. */
const SOURCE_ID = "oxide-v1-aztec-v5"
const SOURCE_LIST = fileURLToPath(
  new URL("../../../../../vendor/oxide/migration/sources.json", import.meta.url),
)
const ENCLAVE = fileURLToPath(new URL("./v5Enclave.mjs", import.meta.url))
const RUNNER_CALL = { timeoutMs: 20 * 60_000 }

const REGISTRY_ABI = parseAbi([
  "function owner() view returns (address)",
  "function addRollup(address rollup)",
])
const PORTAL_ABI = parseAbi([
  "function deposit(bytes32 recipientCommitment, uint256 amount) returns (bytes32, uint256, uint256)",
  "event Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)",
  "function $frozen() view returns (bool)",
])

async function pinnedSource(): Promise<PinnedSource> {
  const source = (await readSourceList(SOURCE_LIST)).sources.find((s) => s.id === SOURCE_ID)
  if (!source || isFromCheckout(source))
    throw new Error(`${SOURCE_LIST} pins no ${SOURCE_ID} artifact`)
  return source
}

/**
 * The artifact archive. `MIGRATION_SOURCE_ARTIFACTS` names a copy of the release (an http(s) or file URL). Without it,
 * `gh` downloads the asset from the private Oxide release, with the caller's `GH_TOKEN` or login.
 */
async function artifactArchive(source: PinnedSource, cacheDir: string) {
  let baseUrl = process.env.MIGRATION_SOURCE_ARTIFACTS
  if (!baseUrl) {
    const dir = join(cacheDir, "download")
    if (!existsSync(join(dir, source.artifact.file)))
      execFileSync("gh", [
        "release",
        "download",
        "migration-sources",
        "--repo",
        "aztec-labs-eng/oxide",
        "--pattern",
        source.artifact.file,
        "--dir",
        dir,
      ])
    baseUrl = pathToFileURL(`${dir}/`).href
  }
  return fetchArtifact(source, { baseUrl, cacheDir })
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
    server.once("error", reject)
  })

/** The artifact's enclave code with fresh keys. It serves only once `bind` names the portal it signs for. */
async function startEnclave(root: string, homeDir: string) {
  const port = await freePort()
  // The enclave's own CRS cache, seeded from the artifact's points so it downloads nothing.
  const crs = join(homeDir, "crs")
  await mkdir(crs)
  for (const file of ["bn254_g1_compressed.dat", "bn254_g2.dat"])
    await copyFile(join(root, "crs", file), join(crs, file))
  const child: ChildProcess = spawn(join(root, "bin/node"), [ENCLAVE, root, String(port)], {
    cwd: root,
    env: { PATH: "/usr/bin:/bin", HOME: homeDir, TMPDIR: homeDir, CRS_PATH: crs },
    stdio: ["pipe", "pipe", "inherit"],
  })
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  const next = async () => {
    const { value, done } = await lines.next()
    if (done) throw new Error("The v5 enclave exited")
    return value as string
  }
  let line = await next()
  while (!line.startsWith('{"publicKey"')) line = await next()
  const keys = JSON.parse(line) as {
    publicKey: { x: string; y: string }
    encryptionPublicKey: { x: string; y: string }
  }
  return {
    keys,
    url: `http://127.0.0.1:${port}/rpc`,
    bind: async (portal: {
      l1Portal: string
      l1ChainId: string
      l2Portal: string
      rollupVersion: string
    }) => {
      child.stdin!.write(`${JSON.stringify(portal)}\n`)
      while ((await next()) !== "ready");
    },
    stop: () => child.kill(),
  }
}

/** One deposit the test makes into the source portal for `owner`, with a salt only the test and the owner know. */
async function deposit(
  { l1, client }: { l1: WalletClient; client: PublicClient },
  portal: Address,
  token: Address,
  owner: AztecAddress,
  amount: bigint,
): Promise<FrozenDepositDescriptor> {
  await mintTestTokens(l1, client, token, l1.account!.address, amount)
  const approve = await l1.writeContract({
    account: l1.account!,
    chain: foundry,
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [portal, amount],
  })
  await client.waitForTransactionReceipt({ hash: approve })
  const salt = Fr.random()
  const commitment = await computeRecipientCommitment(salt, owner)
  const hash = await l1.writeContract({
    account: l1.account!,
    chain: foundry,
    address: portal,
    abi: PORTAL_ABI,
    functionName: "deposit",
    args: [commitment.toString() as Hex, amount],
  })
  const receipt = await client.waitForTransactionReceipt({ hash })
  const [event] = parseEventLogs({ abi: PORTAL_ABI, logs: receipt.logs, eventName: "Deposit" })
  if (receipt.status !== "success" || !event) throw new Error(`The source deposit ${hash} failed`)
  return {
    messageKey: event.args.key,
    messageLeafIndex: String(event.args.index),
    l1BlockNumber: String(receipt.blockNumber),
    sharedSecretSalt: salt.toString(),
    amount: String(event.args.amount),
  }
}

/** The deposits the test makes for the account. The freeze archive holds each one. */
export const V5_DEPOSITS = [50n * 10n ** 18n, 20n * 10n ** 18n] as const

/**
 * Starts the pinned v5 source on `l1RpcUrl`, with one DAI-like portal on `underlying`. Its enclave holds the keys the
 * runner registers on the portal.
 */
export async function startV5Source(o: { l1RpcUrl: string; underlying: Address }) {
  const source = await pinnedSource()
  const cacheDir = join(tmpdir(), "oxide-runner-artifacts")
  const artifact = await unpackArtifact(source, await artifactArchive(source, cacheDir), {
    cacheDir,
  })
  // Native Aztec services put Unix sockets in the runner's temp directory, so its path stays short.
  const homeDir = await mkdtemp("/tmp/oxide-runner-")
  const logFile = join(homeDir, "runner.log")
  console.log(`v5 runner log: ${logFile}`)
  const runner = await RunnerClient.spawn(
    runnerSpawnArgs(artifact, { label: source.id, logFile, homeDir }),
  )
  const enclave = await startEnclave(artifact.root, homeDir).catch(async (error) => {
    await runner.kill()
    throw error
  })
  const stop = async () => {
    enclave.stop()
    await runner.shutdown(RUNNER_CALL).catch(async (error) => {
      await runner.kill()
      throw error
    })
  }
  try {
    const hello = await runner.call("hello", {}, RUNNER_CALL)
    if (hello.aztecVersion !== source.aztecVersion)
      throw new Error(`The runner runs Aztec ${hello.aztecVersion}`)
    const start = await runner.call(
      "start",
      {
        l1RpcUrl: o.l1RpcUrl,
        l1ChainId: String(foundry.id),
        portals: [
          {
            label: source.portals[0]!,
            underlying: o.underlying.toLowerCase(),
            teeSigners: [enclave.keys],
          },
        ],
      },
      RUNNER_CALL,
    )
    const [entry] = start.portals
    await enclave.bind({
      l1Portal: entry!.portal,
      l1ChainId: String(foundry.id),
      l2Portal: entry!.l2Token,
      rollupVersion: start.rollupVersion,
    })
    const tuple = {
      portal: entry!.portal,
      token: entry!.underlying,
      l2Token: entry!.l2Token,
      plainWithdrawalExecutor: entry!.plainWithdrawalExecutor,
      rollupVersion: start.rollupVersion,
      enclaveUrl: enclave.url,
    } as OxideEnvTuple
    return { runner, start, tuple, nodeUrl: start.nodeUrl!, stop }
  } catch (error) {
    await stop().catch(() => {})
    throw error
  }
}

export type V5Source = Awaited<ReturnType<typeof startV5Source>>

/**
 * Funds `owner`'s v5 address and freezes the source: the test deposits each `V5_DEPOSITS` amount, and a runner
 * scenario of its own carries them into a proven block. Then `destinationRollup` becomes canonical in the source
 * Registry, the runner freezes the portal as a non-owner, and the source node keeps serving the frozen chain.
 */
export async function fundAndFreezeV5Source(
  v5: V5Source,
  o: { l1RpcUrl: string; l1: WalletClient; owner: AztecAddress; destinationRollup: Address },
) {
  const portal = v5.tuple.portal as Address
  const token = v5.tuple.token as Address
  const transport = http(o.l1RpcUrl)
  const funder = { l1: o.l1, client: createPublicClient({ chain: foundry, transport }) }
  const descriptors: FrozenDepositDescriptor[] = []
  for (const amount of V5_DEPOSITS)
    descriptors.push(await deposit(funder, portal, token, o.owner, amount))
  // The runner proves the block that inserts its own deposit, and every message before it.
  await v5.runner.call(
    "seed",
    {
      scenarios: [
        {
          id: "carrier",
          portal: v5.start.portals[0]!.label,
          recovery: "frozen-deposit",
          amount: String(10n ** 18n),
        },
      ],
    },
    RUNNER_CALL,
  )

  const l1 = createWalletClient({ chain: foundry, transport }).extend(publicActions)
  const anvil = createTestClient({ mode: "anvil", chain: foundry, transport })
  const registry = v5.start.registry as Address
  const owner = await l1.readContract({
    address: registry,
    abi: REGISTRY_ABI,
    functionName: "owner",
  })
  await anvil.setBalance({ address: owner, value: 10n ** 18n })
  await anvil.impersonateAccount({ address: owner })
  try {
    const hash = await l1.writeContract({
      account: owner,
      address: registry,
      abi: REGISTRY_ABI,
      functionName: "addRollup",
      args: [o.destinationRollup],
    })
    if ((await l1.waitForTransactionReceipt({ hash })).status !== "success")
      throw new Error(`addRollup(${o.destinationRollup}) reverted in ${hash}`)
  } finally {
    await anvil.stopImpersonatingAccount({ address: owner })
  }
  await v5.runner.call("freeze", { portal: v5.start.portals[0]!.label }, RUNNER_CALL)
  await v5.runner.call("capture", { readFrom: "live-node" }, RUNNER_CALL)
  return {
    descriptors,
    total: descriptors.reduce((sum, d) => sum + BigInt(d.amount), 0n),
    portal: {
      isFrozen: () =>
        l1.readContract({ address: portal, abi: PORTAL_ABI, functionName: "$frozen" }),
    },
  }
}
