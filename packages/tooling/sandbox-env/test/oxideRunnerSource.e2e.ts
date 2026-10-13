/**
 * An inter-rollup migration whose source is the oxide v5 release, run by its own source runner on the sandbox's
 * anvil. The sandbox is the destination. A wallet user on the source rollup holds frozen notes, and the wallet's own
 * refund path pays them out on L1.
 *
 * Opt-in: needs `pnpm sandbox:up` and OXIDE_RUNNER_ARTIFACTS, the base URL (file:// or https) of the runner artifact
 * that oxide-runner-sources.json pins. See docs/sandbox-e2e-runbook.md.
 */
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
import { type Address, createWalletClient, erc20Abi, http, numberToHex, publicActions } from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { afterAll, describe, expect, it } from "vitest"
import { SoftwareWebauthnKey } from "../../../sdk/test/utils/softwareWebauthn.js"
import { readSandboxManifest } from "../scripts/sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "../scripts/sandboxPaths.js"
import {
  RUNNER_CALL,
  type RunnerSource,
  cutOverRunnerSource,
  hostTeeSigner,
  sourcePortalSigner,
  spawnRunnerSource,
  startRunnerSource,
  stopRunnerSource,
} from "./oxideRunner.js"

const ARTIFACTS = process.env.OXIDE_RUNNER_ARTIFACTS
const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const AMOUNT = 3_000_000n
const TIP = 1n
// The sandbox signs with anvil keys 0, 2, 3, 4, 6 and 9, the second rollup with 8, the runner with 1 and 7.
const L1_ACCOUNT = mnemonicToAccount(
  "test test test test test test test test test test test junk",
  {
    addressIndex: 5,
  },
)

/** The slot of a MockV3Aggregator's answer. */
const FEED_ANSWER_SLOT = numberToHex(1n, { size: 32 })

/** The production passkey account over a Node PXE; the test class verifies only K256 keys. */
class PasskeyAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
}

describe.runIf(ARTIFACTS)("oxide v5 runner as a migration source", () => {
  let source: RunnerSource | undefined

  afterAll(() => stopRunnerSource(source))

  it("refunds a wallet user's frozen v5 notes on L1", { timeout: 30 * 60_000 }, async () => {
    source = await spawnRunnerSource(ARTIFACTS!)
    const { runner, homeDir } = source

    const l1 = createWalletClient({
      account: L1_ACCOUNT,
      chain: foundry,
      transport: http(L1_RPC_URL),
    }).extend(publicActions)
    const destination = readSandboxManifest(SANDBOX_MANIFEST_PATH).deployments.at(-1)!
    const destinationPortal = new OxidePortalContract(
      l1 as unknown as ViemClient,
      destination.portal as Address,
    )
    const fundingToken = (await destinationPortal.getUnderlying()).toString() as Address

    // The test holds the source portal's co-signer. The sandbox enclave signs only for the portal it booted for, so it
    // cannot sign the source's refunds. Only the signer's public keys cross to the runner.
    const signer = hostTeeSigner()
    // The sandbox relayer reads the ETH/USD feed at this address. The runner keeps the sandbox's feed.
    const feed = priceFeedForChainId(BigInt(foundry.id)).toString() as Address
    const feedAnswer = () => l1.getStorageAt({ address: feed, slot: FEED_ANSWER_SLOT })
    const sandboxFeedAnswer = await feedAnswer()
    const start = await startRunnerSource(source, {
      l1RpcUrl: L1_RPC_URL,
      underlying: fundingToken,
      signer,
    })
    expect(await feedAnswer()).toBe(sandboxFeedAnswer)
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
      RUNNER_CALL,
    )
    await wallet.registerSender(AztecAddress.fromStringUnsafe(seed.scenarios[0]!.sender!))
    const tokenService = await TokenService.create(
      wallet,
      user,
      AztecAddress.fromStringUnsafe(entry!.l2Token),
    )
    expect(await tokenService.getBalance()).toBe(AMOUNT)

    const sandboxRollup = (
      await createAztecNodeClient(AZTEC_NODE_URL).getNodeInfo()
    ).l1ContractAddresses.rollupAddress.toString() as Address
    const capture = await cutOverRunnerSource(source, {
      l1RpcUrl: L1_RPC_URL,
      start,
      destinationRollup: sandboxRollup,
    })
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
      teeSigner: sourcePortalSigner(signer, start),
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
