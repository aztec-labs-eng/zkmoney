/**
 * Node-side Aztec sandbox wallet bootstrap.
 *
 * Mirrors the bootstrap pattern from `packages/backend/bridge-relayer/src/createRelayerBackend.ts`
 * and the deploy-script's sponsor-FPC handling in `packages/backend/src/deploy.ts`:
 *   - in-process PXE via `ObsidionWalletBackend.create(node)` (`@aztec/pxe/server`)
 *   - sponsor FPC: prefer the deployed sandbox SponsorFPC fetched via
 *     `ContractService` from `address-registry`; fall back to Aztec Labs'
 *     default `SponsoredFPC` only if the registry has no entry
 *   - deterministic Schnorr admin account derived from the CLI's Aztec secret
 *
 * Funding goes through `obsidionTokenBridge.drip_to_private(amountAtomic)` —
 * same code path the mobile wallet's `useFaucet` hook uses. Token transfers
 * use the standard Aztec `TokenContract.transfer_in_private`.
 */

import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { GasSettings } from "@aztec/stdlib/gas"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  ObsidionFeeJuicePaymentMethod,
  ObsidionTokenBridgeContract,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  type NetworkType,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { Identity } from "./identity.ts"
import { updatePersistedIdentity } from "./identity.ts"
import { log } from "./log.ts"

export interface AztecWallet {
  /** L2 address of the CLI account on the sandbox. */
  l2Address: string
  /** Token addresses fetched from the address registry (USDC for now). */
  defaultTokenAddress: string | null
  /**
   * Top up the CLI's L2 account by calling `obsidionTokenBridge.drip_to_private`
   * — the same path the mobile wallet's faucet uses. No-op if the bridge
   * address isn't in the registry.
   */
  drip(amountAtomic: bigint): Promise<{ txHash: string } | null>
  /**
   * Perform a private tag-to-tag token transfer. Returns the L2 transaction
   * hash so the caller can populate `noteHash` in the XMTP metadata payload.
   */
  transferToTag(args: {
    recipientL2Address: string
    tokenAddress: string
    amountAtomic: bigint
  }): Promise<{ txHash: string }>
}

export interface GetOrCreateWalletOptions {
  identity: Identity
  nodeUrl: string
  network: string
  addressRegistryUrl: string
}

/**
 * Resolve the fee payment method for sandbox txs.
 *
 * Priority (matches deploy.ts setupFeePaymentMethod):
 *   1. Our deployed `sponsorFPC` from the address registry, wrapped in
 *      `ObsidionFeeJuicePaymentMethod` (the FPC the wallet uses in production).
 *   2. Aztec Labs' default `SponsoredFPC` registered manually on the PXE.
 */
async function resolveFeePaymentMethod(
  backend: ObsidionWalletBackend,
  contractService: ContractService,
): Promise<FeePaymentMethod> {
  const ourFpc = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (ourFpc) {
    try {
      const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
      const instance = await backend.node.getContract(ourFpc)
      if (instance) {
        await backend.pxe.registerContract({ instance, artifact })
        backend.setOwnSponsorFPCAddress(ourFpc)
        const gasSettings = GasSettings.default({
          maxFeesPerGas: await backend.node.getCurrentMinFees(),
        })
        log.info("using deployed sponsor FPC", { address: ourFpc.toString() })
        return new ObsidionFeeJuicePaymentMethod(ourFpc, gasSettings)
      }
      log.warn("sponsor FPC address in registry but contract instance not on chain", {
        address: ourFpc.toString(),
      })
    } catch (err) {
      log.warn("failed to register deployed sponsor FPC, falling back to Aztec default", {
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  log.info("using Aztec Labs default SponsoredFPC")
  const instance = await getSponsoredFPCInstance()
  await backend.pxe.registerContract({ instance, artifact: SponsoredFPCContractArtifact })
  return getSponsoredFeePaymentMethod(backend.pxe)
}

export async function getOrCreateWallet(opts: GetOrCreateWalletOptions): Promise<AztecWallet> {
  const { identity, nodeUrl, network, addressRegistryUrl } = opts

  log.info("connecting to Aztec node", { nodeUrl })
  const aztecNode = createAztecNodeClient(nodeUrl)

  // proverEnabled: false on sandbox matches the relayer pattern.
  const backend = await ObsidionWalletBackend.create(aztecNode, { proverEnabled: false })
  log.info("PXE created (prover disabled)")

  // Fresh ContractService scoped to this run. The mobile path uses a singleton;
  // ours is local so we don't pollute global state if multiple wallets share a
  // process.
  ContractService.resetInstance()
  const networkType: NetworkType = network as NetworkType
  const csStorage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, networkType)
  const contractService = ContractService.getInstance(
    csStorage,
    aztecNode,
    backend.pxe,
    networkType,
    { useHardcodedArtifact: true, useLocalArtifactForToken: true },
    addressRegistryUrl,
  )
  await contractService.fetchAddressesForRegistry()

  const sponsoredFeePaymentMethod = await resolveFeePaymentMethod(backend, contractService)

  // Deterministic salt = Fr.ONE matches the relayer; same secret → same L2
  // address across runs.
  const salt = Fr.ONE
  const { account } = await backend.createAdminAccount(
    identity.secretFr,
    salt,
    undefined,
    sponsoredFeePaymentMethod,
  )
  const l2Address = account.getAddress().toString()
  log.info("admin account ready", { l2Address })

  if (identity.persisted.l2Address !== l2Address) {
    updatePersistedIdentity(identity, { l2Address })
  }

  const bridgeAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.obsidionTokenBridge)
  const usdcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)

  // Register bridge + USDC artifacts on the PXE so we can call them.
  if (bridgeAddress) {
    try {
      const artifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionTokenBridge,
      )
      const instance = await aztecNode.getContract(bridgeAddress)
      if (instance) await backend.pxe.registerContract({ instance, artifact })
    } catch (err) {
      log.warn("could not register obsidionTokenBridge artifact", {
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }
  if (usdcAddress) {
    try {
      const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
      const instance = await aztecNode.getContract(usdcAddress)
      if (instance) await backend.pxe.registerContract({ instance, artifact })
    } catch (err) {
      log.warn("could not register USDC artifact", {
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return {
    l2Address,
    defaultTokenAddress: usdcAddress?.toString() ?? null,
    async drip(amountAtomic) {
      if (!bridgeAddress) {
        log.warn("drip skipped: obsidionTokenBridge not in address registry")
        return null
      }
      const bridgeArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionTokenBridge,
      )
      const bridge = await ObsidionTokenBridgeContract.at(bridgeAddress, bridgeArtifact, backend)
      log.info("dripping from bridge", {
        bridge: bridgeAddress.toString(),
        amountAtomic: amountAtomic.toString(),
      })
      const tx = await bridge.methods
        .drip_to_private(amountAtomic)
        .send({
          from: account.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })
      if (!tx.receipt.txHash) throw new Error("drip_to_private receipt missing txHash")
      const txHash = tx.receipt.txHash.toString()
      log.info("drip landed", { txHash, status: tx.receipt.status })
      return { txHash }
    },
    async transferToTag(args) {
      const tokenContract = await TokenContract.at(
        AztecAddress.fromString(args.tokenAddress),
        backend,
      )

      log.info("submitting transfer_in_private", {
        from: l2Address,
        to: args.recipientL2Address,
        token: args.tokenAddress,
        amountAtomic: args.amountAtomic.toString(),
      })

      const tx = await tokenContract.methods
        .transfer_in_private(
          account.getAddress(),
          AztecAddress.fromString(args.recipientL2Address),
          args.amountAtomic,
          0,
        )
        .send({
          from: account.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })

      if (!tx.receipt.txHash) {
        throw new Error("transfer_in_private receipt missing txHash")
      }
      const txHash = tx.receipt.txHash.toString()
      log.info("transfer landed", {
        txHash,
        status: tx.receipt.status,
        blockNumber: tx.receipt.blockNumber,
      })
      return { txHash }
    },
  }
}

export interface EnsureFundedOptions {
  wallet: AztecWallet
  /** Atomic amount to drip in if the wallet might be underfunded. */
  amountAtomic: bigint
}

/**
 * Top up the wallet by dripping from the bridge — same faucet flow the mobile
 * wallet uses (`bridgeService.dripToken` → `drip_to_private`). Idempotent in
 * the sense that "already funded" still works fine, since drip just adds more.
 *
 * No balance check yet — the bridge accepts dripping freely on sandbox, and
 * the alternative requires registering and decrypting private notes for the
 * specific token. Worth adding once we want strict idempotence.
 */
export async function ensureFunded(opts: EnsureFundedOptions): Promise<void> {
  const result = await opts.wallet.drip(opts.amountAtomic)
  if (!result) {
    log.warn(
      "ensureFunded: bridge address missing from registry. " +
        "Cannot auto-fund — faucet from the mobile wallet to the CLI's L2 address.",
    )
  }
}
