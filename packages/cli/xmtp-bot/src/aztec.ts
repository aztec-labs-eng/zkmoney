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
 * Funding is handled by `fundViaBridge` (funding.ts): a direct L1 TEEPortal
 * deposit + L2 claim driven from this wallet's own PXE (the oxide bridging flow
 * the SDK asserted-token tests use), so the claimed note is discovered locally.
 */

import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { GasSettings } from "@aztec/stdlib/gas"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  Network,
  ObsidionFeeJuicePaymentMethod,
  TokenService,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  type NetworkType,
  type TeeSigner,
  type TokenTransferEventMessage,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { ResolvedConfig } from "./config.ts"
import { fundViaBridge as runFundViaBridge } from "./funding.ts"
import type { Identity } from "./identity.ts"
import { updatePersistedIdentity } from "./identity.ts"
import { log } from "./log.ts"
import { buildBotTeeSigner } from "./teeSigner.ts"
import type { OffchainMessage } from "@aztec/aztec.js/contracts"

export interface AztecWallet {
  /** L2 address of the CLI account on the sandbox. */
  l2Address: string
  /** Default token (USDC) address resolved from the address registry. */
  defaultTokenAddress: string
  tokenSymbol: string
  tokenDecimals: number
  /**
   * Tag-to-tag private transfer via TokenService. Amount is human-readable
   * (e.g. "10" for 10 USDC). Returns the L2 tx hash, the parsed atomic
   * amount, and the encrypted offchain transfer event (when the SDK emitted
   * one for this tx) so the XMTP metadata can carry the payload the recipient
   * needs to drive `offchain_receive` + verify on-chain inclusion.
   */
  transferToTag(args: { recipientL2Address: string; amount: string }): Promise<{
    txHash: string
    amountAtomic: bigint
    transferEventMessage: TokenTransferEventMessage | undefined
  }>
  /** Private balance in atomic units. */
  getBalance(): Promise<bigint>
  /**
   * Drive `TokenService.consumeTransferEventAndVerifyClaims` against a
   * hydrated `TokenTransferEventMessage` and bubble metadata. Returns
   * the boolean the SDK returns (true iff the on-chain `TransferEvent`
   * could be decrypted and matches the claimed sender/recipient/amount).
   *
   * Used by the `listen` command to exercise the full receive path —
   * the bot doesn't otherwise need this in production.
   */
  verifyOffchainEvent(args: {
    senderL2Address: string
    amountAtomic: string | bigint
    message: TokenTransferEventMessage
  }): Promise<boolean>
  /**
   * Self-fund the bot to at least `amount` (human-readable) via the oxide
   * bridge: L1 `TEEPortal.deposit` → L2 `claim` in this wallet's own PXE.
   * No-op if already funded. Requires `PORTAL_ADDRESS` + a TEE signer.
   */
  fundViaBridge(amount: string): Promise<void>
}

export interface GetOrCreateWalletOptions {
  identity: Identity
  config: ResolvedConfig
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
        const gasSettings = GasSettings.fallback({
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
  const { identity, config } = opts
  const { network, addressRegistryUrl, bridgeRelayerUrl } = config
  const nodeUrl = config.aztecNodeUrl

  log.info("connecting to Aztec node", { nodeUrl })
  const aztecNode = createAztecNodeClient(nodeUrl)

  // Prover off on sandbox (fast iteration), on for testnet/mainnet where the
  // network rejects unproven txs. Matches `bridge-relayer` (createRelayerBackend.ts:79).
  const proverEnabled = network !== Network.SANDBOX
  const backend = await ObsidionWalletBackend.create(aztecNode, { proverEnabled })
  log.info(`PXE created (prover: ${proverEnabled ? "enabled" : "disabled"})`)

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

  // TokenService now owns contract registration, artifact lookup, decimal
  // handling, AND the L1<->L2 bridge surface (post-U3 merge). The mobile
  // wallet uses the same service, so the bot stays in lock-step with the
  // deployed token's actual ABI.
  const tokenService = await TokenService.create(
    backend,
    account,
    "USDC",
    undefined,
    undefined,
    bridgeRelayerUrl,
  )
  const tokenInfo = await tokenService.fetchTokenInformation()

  // Build the TEE signer the L2 claim needs, bound to the deployed bridge, and
  // wire it into TokenService so self-funding (deposit → claim) AND transfers
  // run through the oxide pipeline. Skipped when PORTAL_ADDRESS isn't set —
  // read-only commands (balance/register) don't need it; funding/transfer then
  // fail with a clear error.
  let teeSigner: TeeSigner | undefined
  if (config.portalAddress) {
    const l2BridgeAddress = tokenService.tokenAddress
    const nodeInfo = await backend.node.getNodeInfo()
    const rollupVersion =
      typeof nodeInfo.rollupVersion === "bigint"
        ? nodeInfo.rollupVersion
        : BigInt(nodeInfo.rollupVersion)
    teeSigner = await buildBotTeeSigner({
      teeBackend: config.teeBackend,
      teeEnclaveUrl: config.teeEnclaveUrl,
      l1RpcUrl: config.l1RpcUrl,
      l1ChainId: config.l1ChainId,
      portalAddress: config.portalAddress,
      l2BridgeAddress,
      rollupVersion,
    })
    tokenService.setTeeSigner(teeSigner)
    log.info("TEE signer bound to bridge", {
      backend: config.teeBackend,
      l2Bridge: l2BridgeAddress.toString(),
    })
  } else {
    log.warn("PORTAL_ADDRESS not set — self-funding and transfers are unavailable")
  }

  return {
    l2Address,
    defaultTokenAddress: tokenInfo.address,
    tokenSymbol: tokenInfo.symbol,
    tokenDecimals: tokenInfo.decimals,
    async transferToTag(args) {
      log.info("submitting transfer", {
        from: l2Address,
        to: args.recipientL2Address,
        token: tokenInfo.address,
        amount: args.amount,
      })
      const recipientAddress = AztecAddress.fromString(args.recipientL2Address)
      const result = await tokenService.sendToken(recipientAddress, args.amount, {
        sendOptions: {
          from: account.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      })

      // Early-broadcast mode: we now send the message as soon as the tx is submitted.
      const txHashString = await result.txHash
      const sentTxEffects = (await result.sentTx) as {
        offchainMessages?: unknown[]
        amount?: bigint
      }
      const offchainMessages = sentTxEffects?.offchainMessages ?? []
      const amountAtomic = sentTxEffects?.amount ?? 0n
      const currentHead = await backend.node.getBlockNumber()
      const transferEventMessage = tokenService.buildPreMineTransferEventMessage({
        offchainMessages: offchainMessages as OffchainMessage[],
        recipient: recipientAddress,
        txHash: TxHash.fromString(txHashString),
        blockNumber: Number(currentHead),
      })

      log.info("transfer submitted (early broadcast)", {
        txHash: txHashString,
        amountAtomic: amountAtomic.toString(),
        blockNumberHint: Number(currentHead),
        hasOffchainEvent: transferEventMessage !== undefined,
      })

      // Fire-and-forget
      void result.txPromise
        .then((settled) => {
          log.info("transfer landed", {
            txHash: settled.txHash,
            amountAtomic: settled.amount.toString(),
          })
        })
        .catch((err) => {
          log.warn("transfer txPromise rejected", { txHash: txHashString, err })
        })

      return {
        txHash: txHashString,
        amountAtomic,
        transferEventMessage,
      }
    },
    async getBalance() {
      return tokenService.getBalance()
    },
    async fundViaBridge(amount) {
      if (!teeSigner) {
        throw new Error(
          "Cannot self-fund: PORTAL_ADDRESS / TEE signer not configured for this run.",
        )
      }
      const bridgeContract = await tokenService.getTokenContract()
      await runFundViaBridge({
        wallet: backend,
        account,
        bridgeContract,
        teeSigner,
        feePaymentMethod: sponsoredFeePaymentMethod,
        getBalance: () => tokenService.getBalance(),
        amount,
        tokenDecimals: tokenInfo.decimals,
        config,
      })
    },
    async verifyOffchainEvent(args) {
      return tokenService.consumeTransferEventAndVerifyClaims(args.message, {
        sender: AztecAddress.fromString(args.senderL2Address),
        recipient: account.getAddress(),
        amount: args.amountAtomic,
        blockNumber: args.message.blockNumber,
        txHash: args.message.txHash,
        recipientAccount: account,
        // Bubble amount is already atomic (`m.content.amount` is a stringified
        // atomic bigint per the codec schema), so skip TokenService's
        // human-readable parse.
        useRawAmount: true,
      })
    },
  }
}
