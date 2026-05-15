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
  TokenBridgeService,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  type NetworkType,
  type TokenTransferEventMessage,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { Identity } from "./identity.ts"
import { updatePersistedIdentity } from "./identity.ts"
import { log } from "./log.ts"
import type { OffchainMessage } from "@aztec/aztec.js/contracts"

export interface AztecWallet {
  /** L2 address of the CLI account on the sandbox. */
  l2Address: string
  /** Default token (USDC) address resolved from the address registry. */
  defaultTokenAddress: string
  tokenSymbol: string
  tokenDecimals: number
  /**
   * Top up the CLI's L2 account by calling `bridgeService.dripToken` — the
   * same path the mobile wallet's faucet uses. Amount is human-readable
   * (e.g. "10" for 10 USDC).
   */
  drip(amount: string): Promise<{ txHash: string }>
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
  const { identity, nodeUrl, network, addressRegistryUrl } = opts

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

  // TokenService + TokenBridgeService own contract registration, artifact
  // lookup, and decimal handling. The mobile wallet uses the same services,
  // so the bot stays in lock-step with the deployed token's actual ABI
  // (avoids the stock-TokenContract selector mismatch that broke earlier).
  const tokenService = await TokenService.create(backend, account, "USDC")
  const bridgeService = await TokenBridgeService.create(backend, account, tokenService)
  const tokenInfo = await tokenService.fetchTokenInformation()

  return {
    l2Address,
    defaultTokenAddress: tokenInfo.address,
    tokenSymbol: tokenInfo.symbol,
    tokenDecimals: tokenInfo.decimals,
    async drip(amount) {
      log.info("dripping from bridge", { amount, token: tokenInfo.symbol })
      const result = await bridgeService.dripToken(amount, {
        sendOptions: {
          from: account.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      })
      const settled = await result.txPromise
      log.info("drip landed", { txHash: settled.txHash })
      return { txHash: settled.txHash }
    },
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

export interface EnsureFundedOptions {
  wallet: AztecWallet
  /** Human-readable amount to drip (e.g. "10" for 10 USDC). */
  amount: string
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
  await opts.wallet.drip(opts.amount)
}
