import { type AztecAddress, type EthAddress, Fr } from "@aztec/aztec.js";
import { type Wallet } from "@aztec/aztec.js/wallet";
import { Contract, ContractArtifact } from "@aztec/aztec.js/contract";

// Import the compiled artifact (will be generated after `nargo compile`)
// For now, we'll define types manually

/**
 * Configuration for the ObsidionTokenBridge
 */
export interface TokenBridgeConfig {
  token: AztecAddress;
  portal: EthAddress;
  l1ChainId: bigint;
}

/**
 * TypeScript wrapper for the ObsidionTokenBridge L2 contract
 */
export class ObsidionTokenBridge {
  private constructor(
    private contract: Contract,
    private wallet: Wallet
  ) {}

  /**
   * Get the contract address
   */
  get address(): AztecAddress {
    return this.contract.address;
  }

  /**
   * Deploy a new ObsidionTokenBridge
   *
   * @param wallet The wallet to use for deployment
   * @param tokenAddress The L2 token contract address
   * @param portalAddress The L1 portal contract address
   * @param l1ChainId The L1 chain ID
   * @returns The deployed bridge instance
   */
  static async deploy(
    wallet: Wallet,
    tokenAddress: AztecAddress,
    portalAddress: EthAddress,
    l1ChainId: bigint
  ): Promise<ObsidionTokenBridge> {
    // This will use the compiled artifact
    // const artifact = await import("./target/obsidion_token_bridge.json");
    // const contract = await Contract.deploy(wallet, artifact, [tokenAddress, portalAddress, l1ChainId]).send().deployed();
    // return new ObsidionTokenBridge(contract, wallet);

    throw new Error("Deploy not implemented - compile the Noir contract first");
  }

  /**
   * Connect to an existing ObsidionTokenBridge
   *
   * @param wallet The wallet to use
   * @param address The bridge contract address
   * @returns The bridge instance
   */
  static async at(wallet: Wallet, address: AztecAddress): Promise<ObsidionTokenBridge> {
    // const artifact = await import("./target/obsidion_token_bridge.json");
    // const contract = await Contract.at(address, artifact, wallet);
    // return new ObsidionTokenBridge(contract, wallet);

    throw new Error("at() not implemented - compile the Noir contract first");
  }

  /**
   * Get the bridge configuration
   */
  async getConfig(): Promise<TokenBridgeConfig> {
    const result = await this.contract.methods.get_config().simulate();
    return {
      token: result.token,
      portal: result.portal,
      l1ChainId: result.l1_chain_id,
    };
  }

  /**
   * Claim bridged tokens to a private balance
   *
   * @param recipient The Aztec address to mint tokens to
   * @param amount The amount of tokens to mint
   * @param derivationIndex The EOA derivation index
   * @param messageLeafIndex The L1→L2 message leaf index
   * @returns The transaction receipt
   */
  async claimPrivate(
    recipient: AztecAddress,
    amount: bigint,
    derivationIndex: bigint,
    messageLeafIndex: bigint
  ) {
    return this.contract.methods
      .claim_private(recipient, amount, derivationIndex, messageLeafIndex)
      .send()
      .wait();
  }

  /**
   * Claim bridged tokens to a public balance
   *
   * @param recipient The Aztec address to mint tokens to
   * @param amount The amount of tokens to mint
   * @param derivationIndex The EOA derivation index
   * @param messageLeafIndex The L1→L2 message leaf index
   * @returns The transaction receipt
   */
  async claimPublic(
    recipient: AztecAddress,
    amount: bigint,
    derivationIndex: bigint,
    messageLeafIndex: bigint
  ) {
    return this.contract.methods
      .claim_public(recipient, amount, derivationIndex, messageLeafIndex)
      .send()
      .wait();
  }
}
