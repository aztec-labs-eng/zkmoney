/**
 * An inter-rollup migration whose source is the oxide v5 release, run by its own source runner on the sandbox's
 * anvil. The sandbox is the destination. A wallet user on the source rollup holds frozen notes, and the wallet's own
 * refund path pays them out on L1.
 *
 * Opt-in: needs `pnpm sandbox:up` and OXIDE_RUNNER_ARTIFACTS, the base URL (file:// or https) of the runner artifact
 * that oxide-runner-sources.json pins. See docs/sandbox-e2e-runbook.md.
 */
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { ViemClient } from "@aztec/ethereum/types"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { AZTEC_NODE_URL, DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import {
  FrozenNotesMigrationRuntime,
  getSponsoredFPCInstance,
  passkeyRefundOwner,
  TokenService,
  WebAuthnAlphaAuthProvider,
} from "@obsidion/sdk"
import { ContractService, NodeContractServiceStorage } from "@obsidion/sdk/backend"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import { OxidePortalContract } from "@oxide/l1-contracts"
import { priceFeedForChainId } from "@oxide/oxide-client/eth_usd_price_feed.js"
import { fetchArtifact, runnerSpawnArgs, unpackArtifact } from "@oxide/migration-lib/artifact.js"
import { RunnerClient } from "@oxide/migration-lib/runner_client.js"
import {
  type PinnedSource,
  isFromCheckout,
  parseSourceList,
} from "@oxide/migration-lib/source_list.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  type Address,
  createTestClient,
  createWalletClient,
  erc20Abi,
  http,
  numberToHex,
  parseAbi,
  publicActions,
} from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { afterAll, describe, expect, it } from "vitest"
import { SoftwareWebauthnKey } from "../../../sdk/test/utils/softwareWebauthn.js"
import { readSandboxManifest } from "../scripts/sandboxManifest.js"
import { SANDBOX_ENV_ROOT, SANDBOX_MANIFEST_PATH } from "../scripts/sandboxPaths.js"

const ARTIFACTS = process.env.OXIDE_RUNNER_ARTIFACTS
const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const CALL = { timeoutMs: 15 * 60_000 }
const AMOUNT = 3_000_000n
const TIP = 1n
// The sandbox signs with anvil keys 0, 2, 3, 4, 6 and 9, the second rollup with 8, the runner with 1 and 7.
const L1_ACCOUNT = mnemonicToAccount(
  "test test test test test test test test test test test junk",
  {
    addressIndex: 5,
  },
)
/** The feed slots a MockV3Aggregator stub writes: decimals, answer, updatedAt override. */
const FEED_SLOTS = [0n, 1n, 2n].map((slot) => numberToHex(slot, { size: 32 }))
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

/** The production passkey account over a Node PXE; the test class verifies only K256 keys. */
class PasskeyAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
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

describe.runIf(ARTIFACTS)("oxide v5 runner as a migration source", () => {
  let runner: RunnerClient | undefined
  let revokeMinters: (() => Promise<void>) | undefined

  afterAll(async () => {
    try {
      await runner?.shutdown(CALL).catch(async (error) => {
        await runner?.kill()
        throw error
      })
    } finally {
      await revokeMinters?.()
    }
  })

  it("refunds a wallet user's frozen v5 notes on L1", { timeout: 30 * 60_000 }, async () => {
    const source = await pinnedSource()
    const cacheDir = join(tmpdir(), "oxide-runner-artifacts")
    const archive = await fetchArtifact(source, { baseUrl: ARTIFACTS!, cacheDir })
    const artifact = await unpackArtifact(source, archive, { cacheDir })
    // Native Aztec services put Unix sockets in the runner's temp directory, so it stays short.
    const homeDir = await mkdtemp("/tmp/oxide-runner-")
    const logFile = join(homeDir, "runner.log")
    console.log(`runner log: ${logFile}`)
    runner = await RunnerClient.spawn(
      runnerSpawnArgs(artifact, { label: source.id, logFile, homeDir }),
    )

    const l1 = createWalletClient({
      account: L1_ACCOUNT,
      chain: foundry,
      transport: http(L1_RPC_URL),
    }).extend(publicActions)
    const anvil = createTestClient({ mode: "anvil", chain: foundry, transport: http(L1_RPC_URL) })
    const destination = readSandboxManifest(SANDBOX_MANIFEST_PATH).deployments.at(-1)!
    const destinationPortal = new OxidePortalContract(
      l1 as unknown as ViemClient,
      destination.portal as Address,
    )
    const fundingToken = (await destinationPortal.getUnderlying()).toString() as Address

    // The test holds the source portal's co-signer. The sandbox enclave signs only for the portal it booted for, so it
    // cannot sign the source's refunds. Only the signer's public keys cross to the runner.
    const draftSigner = LocalTeeSigner.random({
      l1Portal: EthAddress.ZERO,
      l1ChainId: BigInt(foundry.id),
      l2Portal: AztecAddress.ZERO,
      rollupVersion: 0n,
    })
    const point = ({ x, y }: { x: { toString(): string }; y: { toString(): string } }) => ({
      x: x.toString(),
      y: y.toString(),
    })
    // The runner installs its own ETH/USD stub at the feed address that the sandbox relayer reads. The sandbox's
    // feed comes back after `start`, also when `start` fails.
    const feed = priceFeedForChainId(BigInt(foundry.id)).toString() as Address
    const feedCode = await l1.getCode({ address: feed })
    const feedSlots = await Promise.all(
      FEED_SLOTS.map((slot) => l1.getStorageAt({ address: feed, slot })),
    )
    const restoreFeed = async () => {
      if (!feedCode) return
      await anvil.setCode({ address: feed, bytecode: feedCode })
      for (const [i, slot] of FEED_SLOTS.entries())
        await anvil.setStorageAt({
          address: feed,
          index: slot,
          value: feedSlots[i] ?? numberToHex(0, { size: 32 }),
        })
    }
    // The runner makes its L1 account a minter of the sandbox token. The test removes that minter at the end.
    const startBlock = await l1.getBlockNumber()
    revokeMinters = async () => {
      const added = await l1.getContractEvents({
        address: fundingToken,
        abi: TOKEN_ABI,
        eventName: "MinterAdded",
        fromBlock: startBlock + 1n,
      })
      const owner = await l1.readContract({
        address: fundingToken,
        abi: TOKEN_ABI,
        functionName: "owner",
      })
      await anvil.impersonateAccount({ address: owner })
      try {
        for (const { args } of added) {
          const wasMinter = await l1.readContract({
            address: fundingToken,
            abi: TOKEN_ABI,
            functionName: "minters",
            args: [args.minter!],
            blockNumber: startBlock,
          })
          if (wasMinter) continue
          const hash = await l1.writeContract({
            account: owner,
            address: fundingToken,
            abi: TOKEN_ABI,
            functionName: "removeMinter",
            args: [args.minter!],
          })
          expect((await l1.waitForTransactionReceipt({ hash })).status).toBe("success")
        }
      } finally {
        await anvil.stopImpersonatingAccount({ address: owner })
      }
    }
    const start = await runner
      .call(
        "start",
        {
          l1RpcUrl: L1_RPC_URL,
          l1ChainId: String(foundry.id),
          portals: [
            {
              label: source.portals[0]!,
              underlying: fundingToken.toLowerCase(),
              teeSigners: [
                {
                  publicKey: point(draftSigner.publicKey),
                  encryptionPublicKey: point(draftSigner.encryptionPublicKey),
                },
              ],
            },
          ],
        },
        CALL,
      )
      .finally(restoreFeed)
    const [entry] = start.portals
    expect(entry!.underlying).toBe(fundingToken.toLowerCase())

    // The user's wallet on the source rollup, the node a cutover leaves behind.
    const node = createAztecNodeClient(start.nodeUrl!)
    // ObsidionWalletTest.create returns the base class, so wrap its PXE in the passkey wallet.
    const { pxe } = await ObsidionWalletTest.create(node, { dataDirectory: join(homeDir, "pxe") })
    const wallet = new PasskeyAccountWallet(pxe, node)
    ContractService.resetInstance()
    ContractService.getInstance(
      new NodeContractServiceStorage(Network.SANDBOX),
      node,
      wallet.pxe,
      Network.SANDBOX,
      { source: "local-ledger", oxideEnvProfile: null },
    )
    // ObsidionWalletTest pays for its simulations with the canonical SponsoredFPC.
    await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
    await wallet.pxe.registerContract(await getSponsoredFPCInstance())
    // The provider class must be the SDK build's: the refund owner checks the account's provider by class.
    const key = new SoftwareWebauthnKey()
    const user = await wallet.createObsidionAccount(
      Fr.random(),
      new WebAuthnAlphaAuthProvider(key.pubkeyX, key.pubkeyY, (challenge) => key.sign(challenge)),
    )
    await wallet.setAccounts([user], "alpha")

    const seed = await runner.call(
      "seed",
      {
        scenarios: [
          {
            id: "wallet-notes",
            portal: entry!.label,
            recovery: "frozen-notes",
            amount: String(AMOUNT),
            notes: 2,
            owner: user.getAddress().toString(),
          },
        ],
      },
      CALL,
    )
    await wallet.registerSender(AztecAddress.fromStringUnsafe(seed.scenarios[0]!.sender!))
    const tokenService = await TokenService.create(
      wallet,
      user,
      AztecAddress.fromStringUnsafe(entry!.l2Token),
    )
    expect(await tokenService.getBalance()).toBe(AMOUNT)

    // The cutover: the source Registry's owner makes the sandbox rollup canonical, so anyone can freeze the portal.
    const sandboxRollup = (
      await createAztecNodeClient(AZTEC_NODE_URL).getNodeInfo()
    ).l1ContractAddresses.rollupAddress.toString() as Address
    const registryOwner = await l1.readContract({
      address: start.registry as Address,
      abi: REGISTRY_ABI,
      functionName: "owner",
    })
    await anvil.setBalance({ address: registryOwner, value: 10n ** 18n })
    await anvil.impersonateAccount({ address: registryOwner })
    const addRollup = await l1
      .writeContract({
        account: registryOwner,
        address: start.registry as Address,
        abi: REGISTRY_ABI,
        functionName: "addRollup",
        args: [sandboxRollup],
      })
      .finally(() => anvil.stopImpersonatingAccount({ address: registryOwner }))
    expect((await l1.waitForTransactionReceipt({ hash: addRollup })).status).toBe("success")
    await runner.call("freeze", { portal: entry!.label }, CALL)
    const capture = await runner.call("capture", { readFrom: "live-node" }, CALL)
    expect(capture.frozenChain.url).toBe(start.nodeUrl)

    const sourcePortal = new OxidePortalContract(
      l1 as unknown as ViemClient,
      entry!.portal as Address,
    )
    const info = await node.getNodeInfo()
    const runtime = new FrozenNotesMigrationRuntime({
      node,
      token: await tokenService.getTokenContract(),
      portal: sourcePortal,
      rollup: info.l1ContractAddresses.rollupAddress.toString() as Address,
      rollupVersion: BigInt(info.rollupVersion),
      owner: await passkeyRefundOwner(wallet, user),
      resolveSpendMetadata: await user.makeSpendMetadataResolver(),
      teeSigner: draftSigner.withPortalContext({
        l1Portal: EthAddress.fromString(entry!.portal),
        l1ChainId: BigInt(foundry.id),
        l2Portal: AztecAddress.fromStringUnsafe(entry!.l2Token),
        rollupVersion: BigInt(start.rollupVersion),
      }),
      executor: EthAddress.fromString(entry!.plainWithdrawalExecutor!),
      tipRecipient: EthAddress.fromString(destination.operationExecutor as string),
    })
    await runtime.validate(fundingToken)
    const { notes } = await runtime.candidates()
    expect(notes).toHaveLength(2)
    const selection = notes.map((note) => note.id)
    const recipient = EthAddress.random().toString() as Address
    const { amount, operation } = await runtime.build(selection, recipient, TIP)
    expect(amount).toBe(AMOUNT)

    const hash = await l1.sendTransaction({
      to: operation.target.toString() as Address,
      data: `0x${operation.calldata.toString("hex")}`,
    })
    expect((await l1.waitForTransactionReceipt({ hash })).status).toBe("success")
    expect(
      await l1.readContract({
        address: fundingToken,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [recipient],
      }),
    ).toBe(AMOUNT - TIP)
    expect(await runtime.refunded(selection)).toBe(true)
  })
})
