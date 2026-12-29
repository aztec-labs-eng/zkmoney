/**
 * The Oxide v5 release as a migration source: the pinned source-runner artifact runs its own Aztec 5.2.0 rollup and
 * portals on the sandbox's anvil, and a mock enclave from the same artifact signs its refunds. The sandbox rollup is
 * the destination. Only L1 addresses, chain data and public keys cross from the runner, as in production.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { createWriteStream, existsSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, rename } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ReadableStream } from "node:stream/web"
import { createInterface } from "node:readline"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { FrozenDepositDescriptor, OxideEnvTuple } from "@obsidion/core/types"
import { fetchArtifact, runnerSpawnArgs, unpackArtifact } from "@obsidion/migration-lib/artifact.js"
import { RunnerClient } from "@obsidion/migration-lib/runner_client.js"
import { sourceProtocol } from "@obsidion/migration-lib/scenarios.js"
import {
  isFromCheckout,
  readSourceList,
  type PinnedSource,
} from "@obsidion/migration-lib/source_list.js"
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

/** The pinned Oxide v5 release in migration-lib's source list. */
const SOURCE_ID = "oxide-v1-aztec-v5"
const SOURCE_LIST = fileURLToPath(
  new URL("../../../../migration-lib/migration/sources.json", import.meta.url),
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

const RELEASE_REPO = "aztec-labs-eng/oxide"
const RELEASE_TAG = "migration-sources"

/** Downloads `file` from the private Oxide release through the GitHub REST API into `dir`. */
async function downloadReleaseAsset(file: string, dir: string) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (!token)
    throw new Error(`Set GH_TOKEN or GITHUB_TOKEN to download ${file} from ${RELEASE_REPO}`)
  const get = async (url: string, accept = "application/vnd.github+json") => {
    const response = await fetch(url, {
      headers: {
        "Accept": accept,
        "Authorization": `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    })
    if (!response.ok) throw new Error(`GET ${url}: ${response.status} ${await response.text()}`)
    return response
  }
  const api = `https://api.github.com/repos/${RELEASE_REPO}/releases`
  const { id } = (await (await get(`${api}/tags/${RELEASE_TAG}`)).json()) as { id: number }
  let asset: { name: string; url: string } | undefined
  for (let page = 1; !asset; page++) {
    const assets = (await (await get(`${api}/${id}/assets?per_page=100&page=${page}`)).json()) as {
      name: string
      url: string
    }[]
    if (assets.length === 0)
      throw new Error(`The ${RELEASE_TAG} release of ${RELEASE_REPO} has no ${file}`)
    asset = assets.find((entry) => entry.name === file)
  }
  const download = await get(asset.url, "application/octet-stream")
  await mkdir(dir, { recursive: true })
  const partial = join(dir, `${file}.partial`)
  await pipeline(Readable.fromWeb(download.body as ReadableStream), createWriteStream(partial))
  await rename(partial, join(dir, file))
}

/**
 * Downloads the pinned runner artifact into `dir`, for `MIGRATION_SOURCE_ARTIFACTS` to name: CI fetches it before the
 * suite's isolated container starts, which holds no token.
 */
export async function downloadPinnedV5Runner(dir: string) {
  await downloadReleaseAsset((await pinnedSource()).artifact.file, dir)
}

/**
 * The artifact archive. `MIGRATION_SOURCE_ARTIFACTS` names a copy of the release (an http(s) or file URL). Without it,
 * the asset comes from the private Oxide release through the GitHub REST API, with the caller's `GH_TOKEN` or
 * `GITHUB_TOKEN`. `fetchArtifact` checks the archive against the pinned sha256.
 */
async function artifactArchive(source: PinnedSource, cacheDir: string) {
  let baseUrl = process.env.MIGRATION_SOURCE_ARTIFACTS
  if (!baseUrl) {
    const dir = join(cacheDir, "download")
    if (!existsSync(join(dir, source.artifact.file)))
      await downloadReleaseAsset(source.artifact.file, dir)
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
  // The pinned source entry sets the protocol every request speaks.
  const runner = await RunnerClient.spawn(
    runnerSpawnArgs(artifact, { label: source.id, logFile, homeDir }),
    sourceProtocol(source),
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
    await stop().catch((cleanup: unknown) =>
      console.error("Stopping the v5 source failed", cleanup),
    )
    throw error
  }
}

export type V5Source = Awaited<ReturnType<typeof startV5Source>>

/**
 * Funds `owner`'s v5 address and freezes the source: the test deposits each `V5_DEPOSITS` amount, and a runner
 * scenario of its own carries them into a proven block. Then `destinationRollup` becomes canonical in the source
 * Registry and the runner freezes the portal as a non-owner. With `readFrom: "live-node"` the source node keeps
 * serving the frozen chain. With `"snapshot"` the runner captures the chain, stops the node and serves the snapshot.
 */
export async function fundAndFreezeV5Source(
  v5: V5Source,
  o: {
    l1RpcUrl: string
    l1: WalletClient
    owner: AztecAddress
    destinationRollup: Address
    readFrom: "live-node" | "snapshot"
    /** The owner's deposits. `V5_DEPOSITS` by default. */
    deposits?: readonly bigint[]
    /** Settled notes the runner sends to outside owners before the freeze, `amount` split in `notes`. */
    notes?: { owner: AztecAddress; amount: bigint; notes: number }[]
  },
) {
  const portal = v5.tuple.portal as Address
  const token = v5.tuple.token as Address
  const transport = http(o.l1RpcUrl)
  const funder = { l1: o.l1, client: createPublicClient({ chain: foundry, transport }) }
  const descriptors: FrozenDepositDescriptor[] = []
  for (const amount of o.deposits ?? V5_DEPOSITS)
    descriptors.push(await deposit(funder, portal, token, o.owner, amount))
  const label = v5.start.portals[0]!.label
  const notes = o.notes ?? []
  // The runner seeds once, at most 12 scenarios. It proves the block that inserts the carrier
  // deposit, and every message before it.
  if (notes.length > 11) throw new Error("The pinned v5 runner seeds at most 11 note owners")
  const { scenarios } = await v5.runner.call(
    "seed",
    {
      scenarios: [
        ...notes.map((n, i) => ({
          id: `notes-${i}`,
          portal: label,
          recovery: "frozen-notes" as const,
          amount: String(n.amount),
          notes: n.notes,
          owner: n.owner.toString(),
        })),
        {
          id: "carrier",
          portal: label,
          recovery: "frozen-deposit" as const,
          amount: String(10n ** 18n),
        },
      ],
    },
    RUNNER_CALL,
  )
  const senders = new Set(scenarios.flatMap(({ sender }) => (sender ? [sender] : [])))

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
  const { frozenChain } = await v5.runner.call("capture", { readFrom: o.readFrom }, RUNNER_CALL)
  const nodeUrl = frozenChain.url ?? v5.nodeUrl
  if (o.readFrom === "snapshot") {
    if (nodeUrl === v5.nodeUrl) throw new Error("The v5 runner returned no snapshot URL")
    const answered = await fetch(v5.nodeUrl, { signal: AbortSignal.timeout(5_000) }).then(
      () => true,
      // fetch rejects with a TypeError when nothing listens, and a TimeoutError when nothing replies.
      (error: unknown) => {
        if (error instanceof TypeError) return false
        if (error instanceof DOMException && error.name === "TimeoutError") return false
        throw error
      },
    )
    if (answered) throw new Error("The v5 source node still answers after the snapshot capture")
  }
  return {
    /** Where a wallet reads the frozen chain. */
    nodeUrl,
    descriptors,
    /** Who sent the seeded notes: the owners' wallets find them only with these as senders. */
    senders: [...senders],
    total:
      descriptors.reduce((sum, d) => sum + BigInt(d.amount), 0n) +
      notes.reduce((sum, n) => sum + n.amount, 0n),
    portal: {
      isFrozen: () =>
        l1.readContract({ address: portal, abi: PORTAL_ABI, functionName: "$frozen" }),
    },
  }
}
