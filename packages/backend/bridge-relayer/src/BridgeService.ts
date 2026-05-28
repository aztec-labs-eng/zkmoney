/**
 * Bridge Service - Orchestrates the full L1→L2 bridging flow
 *
 * Uses SweepManager (CREATE2 stealth deposits) for L1 operations
 * and L2Claimer for claiming tokens on L2.
 */

import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { createLogger, type Logger } from "@aztec/foundation/log"
import {
  SweepManager,
  NothingToSweepError,
  type SweepManagerConfig,
  BALANCE_OF_ABI,
} from "@obsidion/l1-bridge"
import { L2Claimer, type ClaimParams } from "./L2Claimer.js"
import { L1Withdrawer } from "./L1Withdrawer.js"
import { ServiceContractBase, AssertedTokenContract, type NetworkType } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { TxReceipt } from "@aztec/stdlib/tx"
import { createPublicClient, http, type PublicClient } from "viem"
import type { Address, Chain, Hex } from "viem"
import type { BridgeResult } from "./types.js"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { CLAIM_TIMEOUT_MS } from "./constants.js"
import { withTimeout } from "./utils.js"
import { classifyClaimError, MessageAlreadyNullifiedError } from "./errors.js"
import type { JobPhase } from "./JobQueue.js"
import type { ITEESigner } from "./tee/index.js"

/**
 * Configuration for BridgeService
 */
export interface BridgeServiceConfig {
  /** L1 bridge configuration */
  l1Config: SweepManagerConfig
  /** Relayer private key (for sponsoring L1 txs). Optional in sandbox mode. */
  relayerPrivateKey?: Hex
  /** L1 chain definition */
  l1Chain: Chain
  /** L1 chain ID (for bridge deployment) */
  l1ChainId: bigint
  /** Timeout for L2 operations (in seconds) */
  l2TimeoutSeconds?: number
  /** Whether running in sandbox mode */
  network: NetworkType
  /** StealthDepositFactory address (required for sweep operations) */
  factoryAddress?: Address
  /** Block window size for historical log scans (default 10, override for paid RPC tiers) */
  logScanChunkBlocks?: number
  /** Total blocks to look back when recovering historical events (default 100k) */
  logScanLookbackBlocks?: number
  /** Fee payment method for sponsored claims */
  feePaymentMethod?: FeePaymentMethod
}

/**
 * Parameters for deploying the L2 bridge.
 *
 * The L2 bridge is the vendored `AssertedToken` contract; its constructor is
 * `(portal_address, name, symbol, decimals, minter, admin)` — matching the
 * shape `TokenService.deployBridge` uses on the SDK side. Token metadata
 * (`name`, `symbol`, `decimals`) and the two roles (`minterAddress`,
 * `adminAddress`) must be supplied; `tokenAddress` remains on the interface as
 * an ignored field so out-of-tree callers don't break.
 */
export interface DeployL2BridgeParams {
  portalAddress: Address
  /** Token display name baked into the constructor (max 31 chars). */
  name: string
  /** Token symbol baked into the constructor (max 31 chars). */
  symbol: string
  /** Token decimals baked into the constructor. */
  decimals: number
  /** L2 address with mint authority (typically the relayer/admin account). */
  minterAddress: AztecAddress
  /** L2 admin address baked into the constructor. */
  adminAddress: AztecAddress
  /** @deprecated bridge consolidated balances; no separate token contract. */
  tokenAddress?: AztecAddress
}

export class BridgeService extends ServiceContractBase {
  private publicClient: PublicClient
  private sweepManager?: SweepManager
  private l2Claimer?: L2Claimer
  private l1Withdrawer?: L1Withdrawer
  private serviceLogger: Logger
  private serviceConfig: BridgeServiceConfig
  private adminAccount: BaseAccount
  private relayerAccount: BaseAccount
  private teeSigner: ITEESigner
  private tokenAddress?: AztecAddress

  constructor(
    config: BridgeServiceConfig,
    wallet: ObsidionWalletBackend,
    adminAccount: BaseAccount,
    teeSigner: ITEESigner,
    relayerAccount?: BaseAccount,
  ) {
    super("assertedToken", wallet, undefined, adminAccount)

    this.serviceConfig = config
    this.adminAccount = adminAccount
    this.teeSigner = teeSigner
    this.relayerAccount = relayerAccount ?? adminAccount
    this.serviceLogger = createLogger("BridgeService")
    this.publicClient = createPublicClient({
      transport: http(config.l1Config.l1RpcUrl),
    })

    // CREATE2 stealth sweep flow
    const factoryAddress = config.l1Config.factoryAddress
    if (factoryAddress) {
      const sweepConfig: SweepManagerConfig = {
        l1RpcUrl: config.l1Config.l1RpcUrl,
        chainId: config.l1Config.chainId,
        factoryAddress,
        portalAddress: config.l1Config.portalAddress,
        tokenAddress: config.l1Config.tokenAddress,
        l2BridgeAddress: config.l1Config.l2BridgeAddress,
        logScanChunkBlocks: config.logScanChunkBlocks,
        logScanLookbackBlocks: config.logScanLookbackBlocks,
      }
      this.sweepManager = new SweepManager(sweepConfig)
      if (config.relayerPrivateKey) {
        this.sweepManager.setRelayer(config.relayerPrivateKey, config.l1Chain as any)
      }
    }
  }

  // ===========================================================================
  // L2 Bridge Deployment & Config
  // ===========================================================================

  async deployL2Bridge(
    params: DeployL2BridgeParams,
    sendOptions?: SendInteractionOptions,
  ): Promise<AssertedTokenContract> {
    this.serviceLogger.info("Deploying L2 bridge contract...")

    // AssertedToken constructor signature (oxide 4.3.0 stable):
    //   (portal_address, name, symbol, decimals)
    // `minter` + `admin` constructor args were dropped in oxide commit
    // ade5dbd (Update to 4.3.0 stable). `params.minterAddress` /
    // `params.adminAddress` remain on `DeployL2BridgeParams` for now to
    // avoid touching every caller in this diff; they are intentionally
    // unused here. Follow-up cleanup tracked separately.
    const deployed = await this.deployContract(
      [
        EthAddress.fromString(params.portalAddress),
        params.name,
        params.symbol,
        params.decimals,
      ],
      sendOptions,
    )

    if (!deployed) {
      throw new Error("Failed to deploy L2 bridge contract")
    }

    this.serviceLogger.info(`L2 bridge deployed at: ${deployed.address.toString()}`)
    await this.initializeL2Claimer()
    return deployed as AssertedTokenContract
  }

  /**
   * Balance state lives on the consolidated bridge itself: there is no separate
   * token contract, and the bridge has no `set_token` method. This call is now
   * a relayer-local bookkeeping step — it records the L2 token address so
   * `initializeL2Claimer` can fill in `L2ClaimerConfig.tokenAddress`. It is
   * kept as a method (rather than inlined into `initializeL2ClaimerWithToken`)
   * so existing call sites in `setup-local.ts` and `deploy.ts` stay green.
   *
   * @deprecated Use `initializeL2ClaimerWithToken` for new code.
   */
  async setToken(tokenAddress: AztecAddress, _sendOptions?: SendInteractionOptions): Promise<void> {
    this.serviceLogger.info(
      `Setting token address on relayer (no on-chain call post-consolidation): ${tokenAddress.toString()}`,
    )
    this.tokenAddress = tokenAddress
    await this.initializeL2Claimer()
  }

  async initializeL2ClaimerWithToken(tokenAddress: AztecAddress): Promise<void> {
    this.tokenAddress = tokenAddress
    await this.initializeL2Claimer()
  }

  private async initializeL2Claimer(): Promise<void> {
    if (!this.tokenAddress) {
      this.serviceLogger.warn("L2Claimer not initialized - tokenAddress not set")
      return
    }

    const bridgeAddress = await this.getContractAddress()
    const bridgeArtifact = await this.contractService.getArtifactForContract(this.contractName)

    // Hybrid: oxide's 4-arg constructor (with teeSigner positional) +
    // alpha's #305 config shape (no portalAddress / l1ChainId, because
    // L2Claimer no longer re-derives messageHash — it reads it from
    // the L1 log via params.messageHash).
    this.l2Claimer = new L2Claimer(
      this.wallet as ObsidionWalletBackend,
      this.relayerAccount,
      this.teeSigner,
      {
        bridgeAddress,
        bridgeArtifact,
        tokenAddress: this.tokenAddress,
        timeoutSeconds: this.serviceConfig.l2TimeoutSeconds ?? 300,
        network: this.serviceConfig.network,
        feePaymentMethod: this.serviceConfig.feePaymentMethod,
      },
    )
  }

  private async initializeL1Withdrawer(): Promise<void> {
    const nodeInfo = await (this.wallet as ObsidionWalletBackend).node.getNodeInfo()

    this.l1Withdrawer = new L1Withdrawer(
      (this.wallet as ObsidionWalletBackend).node,
      this.wallet as ObsidionWalletBackend,
      this.adminAccount,
      this.teeSigner,
      {
        portalAddress: this.serviceConfig.l1Config.portalAddress,
        tokenAddress: this.serviceConfig.l1Config.tokenAddress,
        outboxAddress: nodeInfo.l1ContractAddresses.outboxAddress.toString() as Address,
        rollupAddress: nodeInfo.l1ContractAddresses.rollupAddress.toString() as Address,
        l1RpcUrl: this.serviceConfig.l1Config.l1RpcUrl,
        relayerPrivateKey: this.serviceConfig.relayerPrivateKey!,
        l1Chain: this.serviceConfig.l1Chain,
        timeoutSeconds: this.serviceConfig.l2TimeoutSeconds ?? 300,
        network: this.serviceConfig.network,
        feePaymentMethod: this.serviceConfig.feePaymentMethod,
      },
    )
  }

  async registerBridgeContracts(): Promise<void> {
    const bridgeAddress = await this.getContractAddress()
    await this.contractService.registerContractWithAddress(bridgeAddress, "assertedToken")

    if (this.tokenAddress) {
      await this.contractService.registerContractWithAddress(this.tokenAddress, "USDC")
    }
  }

  // ===========================================================================
  // Accessors
  // ===========================================================================

  async getBridgeAddress(): Promise<AztecAddress> {
    return this.getContractAddress()
  }

  async getBridgeContract(): Promise<AssertedTokenContract> {
    return (await this.getContract()) as AssertedTokenContract
  }

  getSweepManager(): SweepManager {
    if (!this.sweepManager) {
      throw new Error("SweepManager not configured. Set factoryAddress in config.")
    }
    return this.sweepManager
  }

  getL2Claimer(): L2Claimer {
    if (!this.l2Claimer) {
      throw new Error("L2 claimer not initialized. Deploy the bridge first with deployL2Bridge()")
    }
    return this.l2Claimer
  }

  getRelayerAddress(): string {
    return this.relayerAccount.getAddress().toString()
  }

  /** TEE signer used for L2 note attestation + L1 exit ECDSA. Wired through
   *  L2Claimer (claim) and L1Withdrawer (withdraw). Setup scripts use this
   *  to invoke `registerTeeSigner` once the L2 bridge address is known. */
  getTeeSigner(): ITEESigner {
    return this.teeSigner
  }

  /** Override the TEE signer. Useful after bridge deployment to swap in a
   *  signer bound to the freshly-known `BridgeContext` (l1Portal + l2Bridge
   *  +rollupVersion). Re-initializes the claimer to pick up the new signer. */
  async setTeeSigner(signer: ITEESigner): Promise<void> {
    this.teeSigner = signer
    if (this.tokenAddress) {
      await this.initializeL2Claimer()
    }
  }

  // ===========================================================================
  // L1 Operations
  // ===========================================================================

  async getDepositBalance(eoaAddress: Address): Promise<bigint> {
    const balance = await this.publicClient.readContract({
      address: this.serviceConfig.l1Config.tokenAddress,
      abi: BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [eoaAddress],
    })
    return balance as bigint
  }

  // ===========================================================================
  // L2 Operations
  // ===========================================================================

  async claimOnL2(params: ClaimParams, feePaymentMethod?: FeePaymentMethod): Promise<TxReceipt> {
    return this.getL2Claimer().claimPrivate(params, feePaymentMethod)
  }

  // ===========================================================================
  // L2→L1 Withdrawal
  // ===========================================================================

  async withdrawFromL1(params: {
    blockNumber: number
    amount: bigint
    recipient: Address
    l2TxHash: Hex
  }): Promise<Hex> {
    if (!this.l1Withdrawer) {
      await this.initializeL1Withdrawer()
    }

    return this.l1Withdrawer!.withdrawToL1({
      blockNumber: params.blockNumber,
      amount: params.amount,
      recipient: params.recipient,
      l2BridgeAddress: await this.getContractAddress(),
      l2TxHash: params.l2TxHash,
    })
  }

  // ===========================================================================
  // Full Flow: Stealth Sweep + L2 Claim
  // ===========================================================================

  async processDeposit(
    salt: Hex,
    recipientHash: Hex,
    recoveryAddress: Address,
    recipient: AztecAddress,
    claimParams: Omit<ClaimParams, "amount" | "messageLeafIndex" | "messageHash" | "recipientHash">,
    feePaymentMethod?: FeePaymentMethod,
    onPhase?: (phase: JobPhase, partialResult?: { sweepTxHash?: Hex }) => void | Promise<void>,
  ): Promise<BridgeResult> {
    this.serviceLogger.info(`Processing stealth deposit for ${recipient.toString()}`)

    // Step 1: Deploy stealth contract + sweep via factory.
    //
    // If a previous attempt actually completed the sweep on-chain but the
    // relayer/gateway crashed before recording it, the StealthDeposit
    // address already has bytecode at it and CREATE2 will revert. We catch
    // that specific case and recover the historical `Deposit` event so we
    // can still run the L2 claim — otherwise the user's funds are bridged
    // on L1 forever with nobody to claim them.
    await onPhase?.("sweeping")
    const sweepManager = this.getSweepManager()
    let sweep: Awaited<ReturnType<typeof sweepManager.submitSweep>>
    try {
      sweep = await sweepManager.submitSweep(salt, recipientHash, recoveryAddress)
      this.serviceLogger.info(`Sweep complete: ${sweep.txHash}`)
      this.serviceLogger.info(`  Amount: ${sweep.amount}, Message leaf: ${sweep.messageLeafIndex}`)
    } catch (sweepErr) {
      const depositAddress = sweepManager.getStealthDepositAddress(recipientHash, recoveryAddress)
      const alreadyDeployed = await sweepManager.isAlreadyDeployed(depositAddress)

      if (!alreadyDeployed) {
        // Genuine revert — propagate so the gateway sees a failed job and
        // retries on its next reconcile tick.
        throw sweepErr
      }

      this.serviceLogger.warn(
        `Sweep reverted but ${depositAddress} already has bytecode — recovering historical Deposit event for ${recipientHash}`,
      )
      sweep = await sweepManager.findHistoricalDepositEvent(recipientHash)
      // Patch in the deposit address so callers / logs are coherent.
      sweep = { ...sweep, depositAddress }
      this.serviceLogger.info(
        `Recovered prior sweep: amount=${sweep.amount}, messageLeaf=${sweep.messageLeafIndex}, originalTx=${sweep.txHash}`,
      )
    }

    // Step 2: Claim on L2
    await onPhase?.("claiming", { sweepTxHash: sweep.txHash })
    const fullClaimParams: ClaimParams = {
      ...claimParams,
      amount: sweep.amount,
      messageLeafIndex: sweep.messageLeafIndex,
      messageHash: sweep.messageKey,
      recipientHash: sweep.recipientHash,
    }

    let claimReceipt: TxReceipt | undefined
    let claimAlreadyNullified = false
    try {
      claimReceipt = await withTimeout(
        this.claimOnL2(fullClaimParams, feePaymentMethod),
        CLAIM_TIMEOUT_MS,
        "claimOnL2",
      )
    } catch (claimErr) {
      // If the L1→L2 message has already been nullified, the previous run
      // (the one whose sweep we recovered) had already finished the L2
      // claim before crashing. The deposit is fully complete on both
      // chains — re-claiming is impossible by design (nullifiers are
      // single-use). Treat this as success rather than failing the job
      // and looping forever via the gateway's reconcile loop.
      const classified = classifyClaimError(claimErr)
      if (classified instanceof MessageAlreadyNullifiedError) {
        this.serviceLogger.warn(
          `L1→L2 message for ${recipientHash} already nullified — claim was processed in a previous run, treating as complete`,
        )
        claimAlreadyNullified = true
      } else {
        throw claimErr
      }
    }

    if (claimAlreadyNullified) {
      this.serviceLogger.info(`Deposit processed: sweep=${sweep.txHash}, claim=(already-nullified)`)
    } else if (claimReceipt) {
      this.serviceLogger.info(
        `Deposit processed: sweep=${sweep.txHash}, claim=${claimReceipt.txHash}`,
      )
    }

    return {
      sweep,
      claimReceipt,
      claimAlreadyNullified,
      recipient,
      amount: sweep.amount,
    }
  }

  /**
   * Re-sweep an already-deployed StealthDeposit contract. Skips the
   * factory.deploy branch entirely — calls `StealthDeposit.sweep()` directly,
   * then claims the resulting L1→L2 message on L2 with the per-sweep nonce
   * returned by the portal event.
   *
   * If `sweep()` reverts with `NothingToSweep` (zero balance race —
   * someone else triggered the sweep first, or the listener fired on a
   * Transfer that was already consumed by a chained tx), the job resolves
   * as a no-op with `claimReceipt: undefined` and `amount: 0n`. The gateway
   * sees this as `done` and the record settles into `swept`.
   */
  async processResweep(
    depositAddress: Address,
    recipient: AztecAddress,
    claimParams: Omit<ClaimParams, "amount" | "messageLeafIndex" | "recipientHash" | "sweepNonce">,
    feePaymentMethod?: FeePaymentMethod,
    onPhase?: (phase: JobPhase, partialResult?: { sweepTxHash?: Hex }) => void | Promise<void>,
  ): Promise<BridgeResult> {
    this.serviceLogger.info(
      `Processing re-sweep for deposit ${depositAddress} → ${recipient.toString()}`,
    )

    await onPhase?.("sweeping")
    const sweepManager = this.getSweepManager()
    let sweep: Awaited<ReturnType<typeof sweepManager.submitResweep>>
    try {
      sweep = await sweepManager.submitResweep(depositAddress)
      this.serviceLogger.info(
        `Re-sweep complete: ${sweep.txHash} (nonce=${sweep.sweepNonce}, amount=${sweep.amount}, leaf=${sweep.messageLeafIndex})`,
      )
    } catch (err) {
      if (err instanceof NothingToSweepError) {
        // Benign race: front-run by another sweep, or chained tx already
        // pulled the balance. Surface as a no-op success so the gateway
        // doesn't loop on retry.
        this.serviceLogger.info(
          `Re-sweep no-op for ${depositAddress}: nothing to sweep (race / front-run, expected)`,
        )
        return {
          sweep: {
            depositAddress,
            amount: 0n,
            recipientHash: "0x" as Hex,
            sweepNonce: 0n,
            messageLeafIndex: 0n,
            messageKey: "0x" as Hex,
            txHash: "0x" as Hex,
          },
          claimReceipt: undefined,
          claimAlreadyNullified: false,
          recipient,
          amount: 0n,
        }
      }
      throw err
    }

    await onPhase?.("claiming", { sweepTxHash: sweep.txHash })
    const fullClaimParams: ClaimParams = {
      ...claimParams,
      amount: sweep.amount,
      messageLeafIndex: sweep.messageLeafIndex,
      recipientHash: sweep.recipientHash,
      sweepNonce: sweep.sweepNonce,
    }

    let claimReceipt: TxReceipt | undefined
    let claimAlreadyNullified = false
    try {
      claimReceipt = await withTimeout(
        this.claimOnL2(fullClaimParams, feePaymentMethod),
        CLAIM_TIMEOUT_MS,
        "claimOnL2 (resweep)",
      )
    } catch (claimErr) {
      const classified = classifyClaimError(claimErr)
      if (classified instanceof MessageAlreadyNullifiedError) {
        this.serviceLogger.warn(
          `L1→L2 message for resweep ${sweep.txHash} already nullified — treating as complete`,
        )
        claimAlreadyNullified = true
      } else {
        throw claimErr
      }
    }

    return {
      sweep,
      claimReceipt,
      claimAlreadyNullified,
      recipient,
      amount: sweep.amount,
    }
  }
}
