/**
 * The host side of an oxide source runner on the sandbox's anvil: the pinned artifact, its spawn, `start`, and the
 * cutover that freezes the source. The sandbox rollup is the destination. Only public keys of a TEE signer cross.
 */
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import type { Result } from "@oxide/migration-lib/protocol.js"
import { fetchArtifact, runnerSpawnArgs, unpackArtifact } from "@oxide/migration-lib/artifact.js"
import { RunnerClient } from "@oxide/migration-lib/runner_client.js"
import {
  type PinnedSource,
  isFromCheckout,
  parseSourceList,
} from "@oxide/migration-lib/source_list.js"
import { priceFeedForChainId } from "@oxide/oxide-client/eth_usd_price_feed.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  numberToHex,
  parseAbi,
  publicActions,
} from "viem"
import { foundry } from "viem/chains"
import { SANDBOX_ENV_ROOT } from "../scripts/sandboxPaths.js"

export const RUNNER_CALL = { timeoutMs: 15 * 60_000 }

const REGISTRY_ABI = parseAbi([
  "function owner() view returns (address)",
  "function addRollup(address rollup)",
])
const TOKEN_ABI = parseAbi([
  "event MinterAdded(address indexed minter)",
  "function owner() view returns (address)",
  "function minters(address minter) view returns (bool)",
  "function removeMinter(address minter)",
])

export interface RunnerSource {
  runner: RunnerClient
  source: PinnedSource
  logFile: string
  homeDir: string
  /** Removes each minter of the host's token that the runner added. `startRunnerSource` sets it. */
  revokeMinters?: () => Promise<void>
}

async function pinnedSource(): Promise<PinnedSource> {
  const list = parseSourceList(
    JSON.parse(await readFile(join(SANDBOX_ENV_ROOT, "oxide-runner-sources.json"), "utf8")),
  )
  const [source] = list.sources
  if (!source || isFromCheckout(source))
    throw new Error("oxide-runner-sources.json pins no artifact")
  return source
}

/** Fetches the pinned artifact from `artifacts` (a file:// or https base URL), unpacks it and spawns its runner. */
export async function spawnRunnerSource(artifacts: string): Promise<RunnerSource> {
  const source = await pinnedSource()
  const cacheDir = join(tmpdir(), "oxide-runner-artifacts")
  const archive = await fetchArtifact(source, { baseUrl: artifacts, cacheDir })
  const artifact = await unpackArtifact(source, archive, { cacheDir })
  // Native Aztec services put Unix sockets in the runner's temp directory, so it stays short.
  const homeDir = await mkdtemp("/tmp/oxide-runner-")
  const logFile = join(homeDir, "runner.log")
  console.log(`runner log: ${logFile}`)
  const runner = await RunnerClient.spawn(
    runnerSpawnArgs(artifact, { label: source.id, logFile, homeDir }),
  )
  return { runner, source, logFile, homeDir }
}

/** A TEE signer of the host. Its keys do not depend on the portal, so `start` can register them first. */
export function hostTeeSigner(): LocalTeeSigner {
  return LocalTeeSigner.random({
    l1Portal: EthAddress.ZERO,
    l1ChainId: BigInt(foundry.id),
    l2Portal: AztecAddress.ZERO,
    rollupVersion: 0n,
  })
}

/** The feed slots a MockV3Aggregator stub writes: decimals, answer, updatedAt override. */
const FEED_SLOTS = [0n, 1n, 2n].map((slot) => numberToHex(slot, { size: 32 }))

/**
 * Starts the source with one portal on `underlying`, and registers `signer`'s public keys on it. The runner installs
 * its own ETH/USD stub at the feed address that relayers read, so the host's feed comes back after `start`, also
 * when `start` fails. The runner also makes its L1 account a minter of `underlying`. `stopRunnerSource` removes it.
 */
export async function startRunnerSource(
  runnerSource: RunnerSource,
  {
    l1RpcUrl,
    underlying,
    signer,
  }: { l1RpcUrl: string; underlying: Address; signer: LocalTeeSigner },
): Promise<Result<"start">> {
  const point = ({ x, y }: { x: { toString(): string }; y: { toString(): string } }) => ({
    x: x.toString(),
    y: y.toString(),
  })
  const transport = http(l1RpcUrl)
  const l1 = createPublicClient({ chain: foundry, transport })
  const anvil = createTestClient({ mode: "anvil", chain: foundry, transport })
  const feed = priceFeedForChainId(BigInt(foundry.id)).toString() as Address
  const code = await l1.getCode({ address: feed })
  const slots = await Promise.all(
    FEED_SLOTS.map((slot) => l1.getStorageAt({ address: feed, slot })),
  )
  const { runner, source } = runnerSource
  const startBlock = await l1.getBlockNumber()
  runnerSource.revokeMinters = () => revokeMintersAddedAfter(l1RpcUrl, underlying, startBlock)
  try {
    return await runner.call(
      "start",
      {
        l1RpcUrl,
        l1ChainId: String(foundry.id),
        portals: [
          {
            label: source.portals[0]!,
            underlying: underlying.toLowerCase(),
            teeSigners: [
              {
                publicKey: point(signer.publicKey),
                encryptionPublicKey: point(signer.encryptionPublicKey),
              },
            ],
          },
        ],
      },
      RUNNER_CALL,
    )
  } finally {
    if (code) {
      await anvil.setCode({ address: feed, bytecode: code })
      for (const [i, slot] of FEED_SLOTS.entries())
        await anvil.setStorageAt({
          address: feed,
          index: slot,
          value: slots[i] ?? numberToHex(0, { size: 32 }),
        })
    }
  }
}

/** Removes each minter of `token` that was added after `block`, as the token's owner on anvil. */
async function revokeMintersAddedAfter(l1RpcUrl: string, token: Address, block: bigint) {
  const transport = http(l1RpcUrl)
  const l1 = createWalletClient({ chain: foundry, transport }).extend(publicActions)
  const anvil = createTestClient({ mode: "anvil", chain: foundry, transport })
  const added = await l1.getContractEvents({
    address: token,
    abi: TOKEN_ABI,
    eventName: "MinterAdded",
    fromBlock: block + 1n,
  })
  const owner = await l1.readContract({ address: token, abi: TOKEN_ABI, functionName: "owner" })
  await anvil.impersonateAccount({ address: owner })
  try {
    for (const { args } of added) {
      const wasMinter = await l1.readContract({
        address: token,
        abi: TOKEN_ABI,
        functionName: "minters",
        args: [args.minter!],
        blockNumber: block,
      })
      if (wasMinter) continue
      const hash = await l1.writeContract({
        account: owner,
        address: token,
        abi: TOKEN_ABI,
        functionName: "removeMinter",
        args: [args.minter!],
      })
      const { status } = await l1.waitForTransactionReceipt({ hash })
      if (status !== "success") throw new Error(`removeMinter(${args.minter}) reverted in ${hash}`)
    }
  } finally {
    await anvil.stopImpersonatingAccount({ address: owner })
  }
}

/** Shuts the runner down, or kills it and rethrows when shutdown fails. Then removes the minters it added. */
export async function stopRunnerSource(runnerSource: RunnerSource | undefined) {
  try {
    await runnerSource?.runner.shutdown(RUNNER_CALL).catch(async (error) => {
      await runnerSource.runner.kill()
      throw error
    })
  } finally {
    await runnerSource?.revokeMinters?.()
  }
}

/** `signer` bound to the source portal that `start` deployed. */
export function sourcePortalSigner(signer: LocalTeeSigner, start: Result<"start">): LocalTeeSigner {
  const [entry] = start.portals
  return signer.withPortalContext({
    l1Portal: EthAddress.fromString(entry!.portal),
    l1ChainId: BigInt(foundry.id),
    l2Portal: AztecAddress.fromStringUnsafe(entry!.l2Token),
    rollupVersion: BigInt(start.rollupVersion),
  })
}

/**
 * The cutover: the source Registry's owner makes `destinationRollup` canonical, so anyone can freeze the source
 * portal. Then the runner freezes it and keeps its node running for every later read.
 */
export async function cutOverRunnerSource(
  { runner }: RunnerSource,
  {
    l1RpcUrl,
    start,
    destinationRollup,
  }: { l1RpcUrl: string; start: Result<"start">; destinationRollup: Address },
): Promise<Result<"capture">> {
  const l1 = createWalletClient({ chain: foundry, transport: http(l1RpcUrl) }).extend(publicActions)
  const anvil = createTestClient({ mode: "anvil", chain: foundry, transport: http(l1RpcUrl) })
  const registry = start.registry as Address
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
      args: [destinationRollup],
    })
    const { status } = await l1.waitForTransactionReceipt({ hash })
    if (status !== "success") throw new Error(`addRollup(${destinationRollup}) reverted in ${hash}`)
  } finally {
    await anvil.stopImpersonatingAccount({ address: owner })
  }
  await runner.call("freeze", { portal: start.portals[0]!.label }, RUNNER_CALL)
  return runner.call("capture", { readFrom: "live-node" }, RUNNER_CALL)
}
