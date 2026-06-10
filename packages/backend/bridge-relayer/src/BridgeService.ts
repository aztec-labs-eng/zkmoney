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
  type SweepManagerConfig,
  type StealthSweepResult,
  BALANCE_OF_ABI,
} from "@obsidion/l1-bridge"
import { L2Claimer, type ClaimParams } from "./L2Claimer.js"
import type { PasswordFpcSource } from "../../src/fpc/resolvePasswordFpc.js"
import { L1Withdrawer } from "./L1Withdrawer.js"
import { ServiceContractBase, AssertedTokenContract, type NetworkType } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { TxReceipt } from "@aztec/stdlib/tx"
import { createPublicClient, http, type PublicClient } from "viem"
import type { Address, Chain, Hex, LocalAccount } from "viem"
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
  /**
   * Relayer signer for L1 txs. Exactly one of `relayerPrivateKey` (dev)
   * or `relayerAccount` (staging/prod KMS) must be set when L1 signing
   * is required; both are optional in sandbox mode.
   */
  relayerPrivateKey?: Hex
  relayerAccount?: LocalAccount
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
  /** Fee payment method for sponsored claims (sandbox only — testnet+ uses `passwordFpc`) */
  feePaymentMethod?: FeePaymentMethod
  /** PasswordFPC source for testnet+ claim fees (address + secret); forwarded to L2Claimer */
  passwordFpc?: PasswordFpcSource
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
      // Wire the relayer signer — staging passes a pre-built KMS LocalAccount,
      // dev passes a raw private key. Either populates the same WalletClient
      // inside SweepManager. Account cast through `any` because viem +
      // @aztec/viem fork each other's type defs and the structural overlap
      // isn't enough for TS — at runtime they're identical (same source).
      if (config.relayerAccount) {
        this.sweepManager.setRelayerAccount(
          config.relayerAccount as any,
          config.l1Chain as any,
        )
      } else if (config.relayerPrivateKey) {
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
      [EthAddress.fromString(params.portalAddress), params.name, params.symbol, params.decimals],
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
        passwordFpc: this.serviceConfig.passwordFpc,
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
        relayerPrivateKey: this.serviceConfig.relayerPrivateKey,
        relayerAccount: this.serviceConfig.relayerAccount,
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
    refundAddress: Address,
    recipient: AztecAddress,
    claimParams: Omit<ClaimParams, "amount" | "messageLeafIndex" | "messageHash" | "recipientHash">,
    feePaymentMethod?: FeePaymentMethod,
    onPhase?: (phase: JobPhase, partialResult?: { sweepTxHash?: Hex }) => void | Promise<void>,
  ): Promise<BridgeResult> {
    this.serviceLogger.info(`Processing stealth deposit for ${recipient.toString()}`)

    // Two legs, one job (today). They are split into standalone methods so a
    // future deployment can run the L1 sweep on autonomous, privacy-blind
    // relayers and the L2 claim on a separate claimer triggered by the
    // on-chain Deposit event — see docs/proposals/decentralized-relayer.md.
    // `processDeposit` keeps the legs glued and in-process for the current
    // single-instance deployment.
    await onPhase?.("sweeping")
    const sweep = await this.sweepStealthDeposit(salt, recipientHash, refundAddress)

    await onPhase?.("claiming", { sweepTxHash: sweep.txHash })
    const { claimReceipt, claimAlreadyNullified } = await this.claimSweptDeposit(
      sweep,
      claimParams,
      feePaymentMethod,
    )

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
   * Leg 1 — the L1 sweep, in isolation.
   *
   * Deploys the StealthDeposit contract via the permissionless factory; its
   * constructor atomically sweeps the funded balance into the portal, which
   * emits the L1→L2 message. Needs only the public sweep params
   * `(salt, recipientHash, refundAddress)` — no recipient, no shared secret —
   * which is exactly what lets this leg run on a privacy-blind relayer.
   *
   * If a prior attempt already completed the sweep on-chain but crashed
   * before recording it, CREATE2 reverts (bytecode already present). We
   * detect that and recover the message coordinates from the historical
   * Deposit event so the claim leg can still proceed — otherwise the funds
   * are bridged on L1 with nobody to claim them.
   */
  async sweepStealthDeposit(
    salt: Hex,
    recipientHash: Hex,
    refundAddress: Address,
  ): Promise<StealthSweepResult> {
    const sweepManager = this.getSweepManager()
    try {
      const sweep = await sweepManager.submitSweep(salt, recipientHash, refundAddress)
      this.serviceLogger.info(`Sweep complete: ${sweep.txHash}`)
      this.serviceLogger.info(`  Amount: ${sweep.amount}, Message leaf: ${sweep.messageLeafIndex}`)
      return sweep
    } catch (sweepErr) {
      const depositAddress = sweepManager.getStealthDepositAddress(recipientHash, refundAddress)
      const alreadyDeployed = await sweepManager.isAlreadyDeployed(depositAddress)

      if (!alreadyDeployed) {
        // Genuine revert — propagate so the caller sees a failed job and
        // retries on its next reconcile tick.
        throw sweepErr
      }

      this.serviceLogger.warn(
        `Sweep reverted but ${depositAddress} already has bytecode — recovering historical Deposit event for ${recipientHash}`,
      )
      const sweep = await this.resolveSweptDeposit(recipientHash, refundAddress)
      this.serviceLogger.info(
        `Recovered prior sweep: amount=${sweep.amount}, messageLeaf=${sweep.messageLeafIndex}, originalTx=${sweep.txHash}`,
      )
      return sweep
    }
  }

  /**
   * Recover an already-swept deposit's L1→L2 message coordinates from chain
   * logs, keyed by `recipientHash` (plus `refundAddress`, which only patches
   * the deposit address back in for log/caller coherence). This is the
   * chain-driven entry point a separate claimer uses when it did not perform
   * the sweep itself — the seam that decouples the claim leg from an
   * in-process sweep handoff.
   */
  async resolveSweptDeposit(
    recipientHash: Hex,
    refundAddress: Address,
  ): Promise<StealthSweepResult> {
    const sweepManager = this.getSweepManager()
    const depositAddress = sweepManager.getStealthDepositAddress(recipientHash, refundAddress)
    const sweep = await sweepManager.findHistoricalDepositEvent(recipientHash)
    return { ...sweep, depositAddress }
  }

  /**
   * Leg 2 — the L2 claim, in isolation. Takes the message coordinates from a
   * sweep result (whether freshly swept here or resolved from chain via
   * {@link resolveSweptDeposit}) plus the privacy-sensitive claim params
   * `(recipient, sharedSecret)`, and claims on L2.
   *
   * If the L1→L2 message is already nullified, a prior run finished this
   * claim before crashing; re-claiming is impossible by design (nullifiers
   * are single-use), so we surface it as success rather than failing the job
   * and looping forever via the reconcile loop.
   */
  async claimSweptDeposit(
    sweep: StealthSweepResult,
    claimParams: Omit<ClaimParams, "amount" | "messageLeafIndex" | "messageHash" | "recipientHash">,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<{ claimReceipt?: TxReceipt; claimAlreadyNullified: boolean }> {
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
      const classified = classifyClaimError(claimErr)
      if (classified instanceof MessageAlreadyNullifiedError) {
        this.serviceLogger.warn(
          `L1→L2 message for ${sweep.recipientHash} already nullified — claim was processed in a previous run, treating as complete`,
        )
        claimAlreadyNullified = true
      } else {
        throw claimErr
      }
    }

    return { claimReceipt, claimAlreadyNullified }
  }
}
