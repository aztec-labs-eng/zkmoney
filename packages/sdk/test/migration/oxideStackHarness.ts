/**
 * Shared bring-up for the phase-2 (exit-and-reclaim) migration specs. This file is
 * source-compatible with BOTH trees — the current one and the v4 (alpha) worktree the
 * wrapper copies it into — because every runtime import below is identical on both
 * branches. The sandbox-helper import is type-only, so alpha's differing spelling of
 * that file (`assertedTokenOxideSandbox.ts`) is erased before either tree runs this.
 *
 * Differs from the sandbox helpers it mirrors in that the L1 relayer/deployer key is a
 * parameter (anvil acct0 is the harness sequencers' publisher; sharing its nonce space
 * silently drops txs — report §8). The user-perspective migration steps themselves
 * (exit proof + withdrawal, deposit + claim) live in `src/services/MigrationService.ts`.
 */
import type { AztecNode } from "@aztec/aztec.js/node"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { L1_RPC_URL } from "@obsidion/core/constants"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { P256PublicKey } from "@oxide/oxide-lib/encryption.js"
import { createPublicClient, createWalletClient, http } from "viem"
import type { Address, Hex, PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

import {
  ContractService,
  NodeContractServiceStorage,
  Network,
  getSponsoredFPCInstance,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { SANDBOX_URL } from "../utils/constants.js"
import type { SandboxTeePortalStack } from "../utils/oxideTokenSandbox.js"
import { deploySandboxOxidePortalStack, aztecL1WiringFromNodeInfo } from "../utils/tee/oxidePortalHarness.js"

/**
 * Spread into the ContractService options below so the property is not part of a fresh object
 * literal — the canonical `ContractServiceOptions` has no such field, and the v4 snapshot needs it.
 */
const v4ArtifactCompat = { useHardcodedArtifact: true }

/** Anvil acct3 — dedicated L1 deployer/relayer for migration specs (acct0 belongs to the sequencers). */
export const MIGRATION_RELAYER_KEY =
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6" as const
/** Anvil acct4 — the frozen-notes exit's L1 recipient; its key funds the v5 re-deposit. */
export const EXIT_RECIPIENT_KEY =
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a" as const
export const EXIT_RECIPIENT_ADDRESS = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" as const

export const erc20Abi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const

/** setupTest minus genesis schnorr accounts (the harness funds but never deploys them). */
export async function setupHarnessWallet(opts: {
  proverEnabled: boolean
  dataDirectory?: string
}): Promise<{ node: AztecNode; wallet: ObsidionWalletTest; contractService: ContractService }> {
  const node = createAztecNodeClient(SANDBOX_URL)
  const wallet = await ObsidionWalletTest.create(node, {
    proverEnabled: opts.proverEnabled,
    ...(opts.dataDirectory ? { dataDirectory: opts.dataDirectory } : {}),
  })

  ContractService.resetInstance()
  const contractService = ContractService.getInstance(
    new NodeContractServiceStorage(Network.SANDBOX),
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    // 5.x always resolves the bundled artifact and ignores the flag; the v4 snapshot's service
    // gates on it, and without it the seed/exit run has only its cold PXE cache to read from.
    { source: "local-ledger", oxideEnvProfile: null, ...v4ArtifactCompat },
  )

  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  // 5.x registerContract takes a bare instance; the v4 snapshot's takes { artifact, instance }.
  const sponsoredFpc = await getSponsoredFPCInstance()
  try {
    await wallet.pxe.registerContract(sponsoredFpc)
  } catch (e) {
    if (!(e instanceof TypeError)) throw e
    await (wallet.pxe as any).registerContract({
      artifact: SponsoredFPCContractArtifact,
      instance: sponsoredFpc,
    })
  }

  return { node, wallet, contractService }
}

/**
 * P-256 enclave-encryption keypair derived from a persisted 32-byte seed (HPKE DeriveKeyPair).
 * The seed registers this public key on the portal's TEE binding; the exit's in-process enclave
 * re-derives the private half so `RemoteTeeSigner`'s HPKE-sealed RPCs open. `@hpke/core` is
 * imported lazily — it is only installed in the v4 snapshot realm, and only v4-realm specs call
 * this (the root-tree specs merely import this module).
 */
export async function deriveEnclaveEncryptionKeypair(
  seed: Buffer,
): Promise<{ publicKey: P256PublicKey; privateKey: unknown }> {
  const { DhkemP256HkdfSha256 } = (await import("@hpke/core")) as any
  const kem = new DhkemP256HkdfSha256()
  const kp = await kem.deriveKeyPair(Uint8Array.from(seed).buffer)
  const rawPub = Buffer.from(await kem.serializePublicKey(kp.publicKey))
  return { publicKey: P256PublicKey.fromSec1Uncompressed(rawPub), privateKey: kp.privateKey }
}

/**
 * `tryDeploySandboxTeePortalStack` with the relayer key parameterized and (on trees whose
 * `deploySandboxOxidePortalStack` supports it) an existing underlying ERC20 reused
 * instead of a fresh test-token deploy. `encryptionPublicKey` overrides the signer's
 * placeholder P-256 key in the attestation fixture (LocalTeeSigner publishes zeros, which a
 * `RemoteTeeSigner` cannot seal to).
 */
export async function deployHarnessTeePortalStack(
  node: AztecNode,
  teeSigner: LocalTeeSigner,
  relayerPrivateKey: Hex,
  existingTestToken?: Address,
  encryptionPublicKey?: P256PublicKey,
): Promise<SandboxTeePortalStack> {
  const httpUrl = L1_RPC_URL.LOCAL
  const nodeInfo = await node.getNodeInfo()
  // The v4 helper tree predates aztecL1WiringFromNodeInfo; derive its (smaller) wiring inline.
  const l1Wiring =
    typeof aztecL1WiringFromNodeInfo === "function"
      ? aztecL1WiringFromNodeInfo(nodeInfo)
      : ({
          registry: nodeInfo.l1ContractAddresses.registryAddress!.toString(),
          rollup: nodeInfo.l1ContractAddresses.rollupAddress!.toString(),
          rollupVersion: BigInt(nodeInfo.rollupVersion),
        } as any)

  const publicClient = createPublicClient({ chain: foundry, transport: http(httpUrl) })
  const relayerWallet = createWalletClient({
    account: privateKeyToAccount(relayerPrivateKey),
    chain: foundry,
    transport: http(httpUrl),
  })

  const l1Block = await publicClient.getBlock()
  const l1Deployment = await deploySandboxOxidePortalStack(
    relayerWallet,
    publicClient,
    l1Wiring,
    {
      pubKeyX: teeSigner.publicKey.x,
      pubKeyY: teeSigner.publicKey.y,
      ethAddress: teeSigner.ethAddress,
      encryptionPublicKey: encryptionPublicKey ?? teeSigner.encryptionPublicKey,
    },
    {
      relayerPrivateKey,
      l1Chain: foundry,
      l1RpcUrl: httpUrl,
      // registerTeeSigner warps a lagging sandbox chain forward to wall clock; stamp against the
      // later of the two so the attestation is fresh under either clock.
      l1ChainTimestampMillis: Math.max(Number(l1Block.timestamp) * 1000, Date.now()),
      // Ignored by trees whose deploy helper predates the option (v4/alpha).
      existingTestToken,
    } as any,
  )

  return { l1Deployment, publicClient, relayerWallet }
}

/** ERC20 balance via the stack's public client. */
export async function erc20BalanceOf(
  publicClient: PublicClient,
  token: Address,
  owner: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [owner],
  })) as bigint
}
