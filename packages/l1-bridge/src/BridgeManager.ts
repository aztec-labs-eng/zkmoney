import {
  createWalletClient,
  createPublicClient,
  http,
  type WalletClient,
  type PublicClient,
  type Chain,
  type Account,
  type TransactionReceipt,
  encodeFunctionData,
  parseEventLogs,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Fr } from "@aztec/aztec.js/fields";
import type { AztecAddress } from "@aztec/stdlib/aztec-address";

import { deriveMnemonicFromSecretKey, deriveL1PrivateKey, deriveL1Address } from "./derivation.js";
import { computeRecipientHash } from "./hash.js";
import { createDepositEOASignatures, type DepositEOASetupParams } from "./authorization.js";
import {
  BridgePolicyAbi,
  ObsidionTokenPortalAbi,
  type BridgePolicyContract,
  type ObsidionTokenPortalContract,
} from "./contracts/index.js";

/**
 * Configuration for the BridgeManager
 */
export interface BridgeManagerConfig {
  /** L1 RPC URL */
  l1RpcUrl: string;
  /** L1 chain ID */
  chainId: bigint;
  /** BridgePolicy contract address */
  policyAddress: `0x${string}`;
  /** TokenPortal contract address */
  portalAddress: `0x${string}`;
  /** ERC20 token address */
  tokenAddress: `0x${string}`;
  /** L2 bridge contract address */
  l2BridgeAddress: `0x${string}`;
}

/**
 * Result of setting up a deposit EOA
 */
export interface SetupResult {
  /** The deposit EOA address */
  eoaAddress: `0x${string}`;
  /** The derivation index used */
  derivationIndex: number;
  /** The recipientHash committed on-chain */
  recipientHash: `0x${string}`;
  /** Transaction hash of the setup tx */
  txHash: `0x${string}`;
}

/**
 * Signatures required for setting up a deposit EOA
 */
export interface SetupSignatures {
  /** EIP-7702 authorization signature */
  authorization: Awaited<ReturnType<typeof createDepositEOASignatures>>["authorization"];
  /** Init params signature (signs over eoaAddress + recipientHash) */
  initSignature: `0x${string}`;
  /** The deposit EOA address */
  eoaAddress: `0x${string}`;
  /** The recipientHash (computed off-chain) */
  recipientHash: `0x${string}`;
  /** The derivation index for the EOA */
  derivationIndex: number;
}

/**
 * Result of a sweep operation
 */
export interface SweepResult {
  /** The deposit EOA that was swept */
  eoaAddress: `0x${string}`;
  /** Amount swept */
  amount: bigint;
  /** The recipientHash used */
  recipientHash: `0x${string}`;
  /** L1→L2 message leaf index (needed for L2 claim) */
  messageLeafIndex: bigint;
  /** The message hash (key) emitted by the inbox — use to verify L2 hash computation */
  messageKey: `0x${string}`;
  /** Transaction hash of the sweep tx */
  txHash: `0x${string}`;
}

/**
 * BridgeManager - Orchestrates the CEX-style deposit flow
 *
 * Usage:
 * 1. User creates an Aztec account (L2)
 * 2. BridgeManager derives L1 deposit addresses from the L2 secret key
 * 3. User signs EIP-7702 authorization + init params (offline)
 * 4. Relayer submits setup tx (sponsors gas)
 * 5. User deposits tokens to the L1 address
 * 6. Relayer sweeps tokens to Aztec (sponsors gas)
 * 7. User claims on L2 using recipientHash preimage
 */
export class BridgeManager {
  private config: BridgeManagerConfig;
  private relayerClient: WalletClient | null = null;
  private relayerAccount: Account | null = null;
  private relayerChain: Chain | null = null;
  private publicClient: PublicClient;

  constructor(config: BridgeManagerConfig) {
    this.config = config;
    this.publicClient = createPublicClient({
      transport: http(config.l1RpcUrl),
    });
  }

  /**
   * Set the relayer account for submitting transactions
   */
  setRelayer(privateKey: `0x${string}`, chain: Chain): void {
    const account = privateKeyToAccount(privateKey);
    this.relayerAccount = account;
    this.relayerChain = chain;
    this.relayerClient = createWalletClient({
      account,
      chain,
      transport: http(this.config.l1RpcUrl),
    });
  }

  /**
   * Update the L2 bridge address after deployment
   * 
   * Use this when the L2 bridge is deployed after BridgeManager is created.
   */
  setL2BridgeAddress(l2BridgeAddress: `0x${string}`): void {
    this.config.l2BridgeAddress = l2BridgeAddress;
  }

  /**
   * Get the deposit EOA address for a given index
   *
   * @param secretKey The Aztec secret key
   * @param index The derivation index
   * @returns The deposit EOA address
   */
  getDepositAddress(secretKey: Fr, index: number): `0x${string}` {
    const mnemonic = deriveMnemonicFromSecretKey(secretKey);
    return deriveL1Address(mnemonic, index);
  }

  /**
   * Compute the recipientHash for a given setup
   *
   * @param aztecRecipient The Aztec recipient address
   * @param derivationIndex The derivation index
   * @returns The recipientHash
   */
  getRecipientHash(aztecRecipient: AztecAddress, derivationIndex: number): `0x${string}` {
    return computeRecipientHash(
      this.config.portalAddress,
      aztecRecipient.toString() as `0x${string}`,
      BigInt(derivationIndex),
      this.config.chainId
    );
  }

  /**
   * Create setup signatures for a deposit EOA
   * This should be called by the wallet (client-side)
   *
   * PRIVACY: The recipientHash is computed here (off-chain) and only the hash
   * is signed and sent to the contract. The raw L2 address is NEVER on-chain.
   *
   * @param secretKey The Aztec secret key
   * @param aztecRecipient The Aztec recipient address
   * @param derivationIndex The derivation index
   * @returns Signatures needed for setup
   */
  async createSetupSignatures(
    secretKey: Fr,
    aztecRecipient: AztecAddress,
    derivationIndex: number
  ): Promise<SetupSignatures> {
    const mnemonic = deriveMnemonicFromSecretKey(secretKey);
    const privateKey = deriveL1PrivateKey(mnemonic, derivationIndex);
    const eoaAddress = deriveL1Address(mnemonic, derivationIndex);

    // Compute recipientHash OFF-CHAIN (this is the privacy-preserving part)
    const recipientHash = this.getRecipientHash(aztecRecipient, derivationIndex);

    // Get current nonce
    const nonce = await this.publicClient.getTransactionCount({
      address: eoaAddress,
    });

    const params: DepositEOASetupParams = {
      privateKey,
      eoaAddress,
      policyAddress: this.config.policyAddress,
      recipientHash, // Only the hash, not raw L2 address
      chainId: this.config.chainId,
      nonce: BigInt(nonce),
    };

    const { authorization, initSignature } = await createDepositEOASignatures(params);

    return { authorization, initSignature, eoaAddress, recipientHash, derivationIndex };
  }

  /**
   * Submit setup transaction (relayer)
   * Installs EIP-7702 delegation and initializes recipientHash
   *
   * PRIVACY: Only the recipientHash is sent on-chain in the calldata.
   * The raw L2 address is never exposed on L1.
   *
   * @param signatures The signatures from createSetupSignatures
   * @returns Setup result
   */
  async submitSetup(signatures: SetupSignatures): Promise<SetupResult> {
    if (!this.relayerClient || !this.relayerAccount || !this.relayerChain) {
      throw new Error("Relayer not configured");
    }

    // Build init calldata - ONLY recipientHash and signature (privacy-preserving)
    const initData = encodeFunctionData({
      abi: BridgePolicyAbi,
      functionName: "initRecipientHash",
      args: [
        signatures.recipientHash,
        signatures.initSignature,
      ],
    });

    // Submit EIP-7702 tx with authorization + init call
    const txHash = await this.relayerClient.sendTransaction({
      account: this.relayerAccount,
      chain: this.relayerChain,
      to: signatures.eoaAddress,
      data: initData,
      authorizationList: [signatures.authorization],
    });

    // Wait for confirmation
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
    });

    if (receipt.status !== "success") {
      throw new Error(`Setup transaction failed: ${txHash}`);
    }

    return {
      eoaAddress: signatures.eoaAddress,
      derivationIndex: signatures.derivationIndex,
      recipientHash: signatures.recipientHash,
      txHash,
    };
  }

  /**
   * Sweep tokens from deposit EOA to Aztec (relayer)
   *
   * @param eoaAddress The deposit EOA address
   * @returns Sweep result
   */
  async submitSweep(eoaAddress: `0x${string}`): Promise<SweepResult> {
    if (!this.relayerClient || !this.relayerAccount || !this.relayerChain) {
      throw new Error("Relayer not configured");
    }

    // Build sweep calldata
    const sweepData = encodeFunctionData({
      abi: BridgePolicyAbi,
      functionName: "sweepToAztec",
      args: [this.config.portalAddress],
    });

    // Submit tx (the EOA has delegation installed)
    const txHash = await this.relayerClient.sendTransaction({
      account: this.relayerAccount,
      chain: this.relayerChain,
      to: eoaAddress,
      data: sweepData,
    });

    // Wait for confirmation
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
    });

    if (receipt.status !== "success") {
      throw new Error(`Sweep transaction failed: ${txHash}`);
    }

    // Parse events to get amount, recipientHash, and messageLeafIndex
    const portalLogs = parseEventLogs({
      abi: ObsidionTokenPortalAbi,
      logs: receipt.logs,
      eventName: "DepositToAztec",
    });

    if (portalLogs.length === 0) {
      throw new Error("DepositToAztec event not found");
    }

    const event = portalLogs[0];

    console.log(`[BridgeManager] DepositToAztec raw args:`, JSON.stringify(event.args, (_, v) => typeof v === 'bigint' ? v.toString() : v))

    return {
      eoaAddress,
      amount: event.args.amount,
      recipientHash: event.args.recipientHash,
      messageLeafIndex: event.args.index,
      messageKey: event.args.key,
      txHash,
    };
  }

  /**
   * Check the token balance of a deposit EOA
   *
   * @param eoaAddress The deposit EOA address
   * @returns The token balance
   */
  async getDepositBalance(eoaAddress: `0x${string}`): Promise<bigint> {
    const balance = await this.publicClient.readContract({
      address: this.config.tokenAddress,
      abi: [
        {
          name: "balanceOf",
          type: "function",
          inputs: [{ name: "account", type: "address" }],
          outputs: [{ name: "", type: "uint256" }],
          stateMutability: "view",
        },
      ],
      functionName: "balanceOf",
      args: [eoaAddress],
    });

    return balance as bigint;
  }

  /**
   * Check if a deposit EOA is initialized
   *
   * @param eoaAddress The deposit EOA address
   * @returns True if initialized
   */
  async isEOAInitialized(eoaAddress: `0x${string}`): Promise<boolean> {
    try {
      const initialized = await this.publicClient.readContract({
        address: eoaAddress,
        abi: BridgePolicyAbi,
        functionName: "initialized",
      });
      return initialized as boolean;
    } catch {
      // If call fails, likely no code at address (not delegated)
      return false;
    }
  }
}
