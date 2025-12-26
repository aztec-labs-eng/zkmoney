import { SchnorrAccountContract } from "@aztec/accounts/schnorr"
import { EcdsaKAccountContract, EcdsaRAccountContract } from "@aztec/accounts/ecdsa"
import { AccountManager, SendOptions } from "@aztec/aztec.js/wallet"
import { type AccountContract, type Salt } from "@aztec/aztec.js/account"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { ExecutionPayload, OffchainEffect, ProvingStats, Tx } from "@aztec/stdlib/tx"
import { NoteDao, NotesFilter } from "@aztec/stdlib/note"
import { ObsidionWallet } from "./ObsidionWallet.js"
import { AztecNode } from "@aztec/aztec.js/node"
import { SentTx } from "@aztec/aztec.js/contracts"
import { createPXE, getPXEConfig, PXE, PXEConfig, PXECreationOptions } from "@aztec/pxe/server"

/**
 * Test-only wallet extension with unsafe utilities.
 *
 * WARNING: DO NOT USE IN PRODUCTION.
 *
 * This class extends ObsidionWallet with additional methods that are only
 * suitable for testing and development:
 * - createSchnorrAccount / createECDSAKAccount / createECDSARAccount: Create standard Aztec accounts
 * - proveTx: Prove transactions without sending (privacy risk)
 * - getNotes: Access internal note data (exposes contract internals)
 * - enableSimulatedSimulations: Toggle simulation mode
 */
export class ObsidionWalletTest extends ObsidionWallet {
  private simulatedSimulations = false

  constructor(pxe: PXE, node: AztecNode) {
    super(pxe, node)
  }

  static async create(
    node: AztecNode,
    overridePXEConfig?: Partial<PXEConfig>,
    options: PXECreationOptions = { loggers: {} },
  ): Promise<ObsidionWalletTest> {
    const pxeConfig = Object.assign(getPXEConfig(), {
      proverEnabled: overridePXEConfig?.proverEnabled ?? false,
      ...overridePXEConfig,
    })
    const l1Contracts = await node.getL1ContractAddresses()
    const rollupAddress = l1Contracts.rollupAddress
    pxeConfig.dataDirectory = `pxe-${rollupAddress}`

    const pxe = await createPXE(node, pxeConfig, options)
    return new ObsidionWalletTest(pxe, node)
  }

  // -- Account Creation (TEST ONLY) --
  /**
   * Create a Schnorr account for testing purposes.
   * This creates a standard Aztec Schnorr account (not an Obsidion account).
   *
   * @param secret - The secret key for the account
   * @param salt - The salt for contract deployment
   * @param signingKey - Optional signing key (derived from secret if not provided)
   * @returns AccountManager for the created account
   */
  async createSchnorrAccount(secret: Fr, salt: Salt, signingKey?: Fq): Promise<AccountManager> {
    const sk = signingKey ?? deriveMasterIncomingViewingSecretKey(secret)
    const contract = new SchnorrAccountContract(sk)
    return await this.createTestAccountInternal(secret, salt, contract)
  }

  /**
   * Create an ECDSA K256 (secp256k1) account for testing purposes.
   * This creates a standard Aztec ECDSA account (not an Obsidion account).
   *
   * @param secret - The secret key for the account
   * @param salt - The salt for contract deployment
   * @param signingKey - The ECDSA signing key buffer
   * @returns AccountManager for the created account
   */
  async createECDSAKAccount(secret: Fr, salt: Salt, signingKey: Buffer): Promise<AccountManager> {
    const contract = new EcdsaKAccountContract(signingKey)
    return await this.createTestAccountInternal(secret, salt, contract)
  }

  /**
   * Create an ECDSA R256 (secp256r1) account for testing purposes.
   * This creates a standard Aztec ECDSA account (not an Obsidion account).
   *
   * @param secret - The secret key for the account
   * @param salt - The salt for contract deployment
   * @param signingKey - The ECDSA signing key buffer
   * @returns AccountManager for the created account
   */
  async createECDSARAccount(secret: Fr, salt: Salt, signingKey: Buffer): Promise<AccountManager> {
    const contract = new EcdsaRAccountContract(signingKey)
    return await this.createTestAccountInternal(secret, salt, contract)
  }

  /**
   * Internal helper to create test accounts.
   */
  private async createTestAccountInternal(
    secret: Fr,
    salt: Salt,
    contract: AccountContract,
  ): Promise<AccountManager> {
    const accountManager = await AccountManager.create(this, secret, contract, salt)
    const instance = await accountManager.getInstance()
    const artifact = await accountManager.getAccountContract().getContractArtifact()
    await this.registerContract(instance, artifact, accountManager.getSecretKey())
    this.addAccount(accountManager.address, await accountManager.getAccount())
    return accountManager
  }

  // -- Simulated Simulations Toggle --

  /**
   * Enable the "simulated simulation" path for simulateTx.
   * When enabled, simulations use TypeScript emulation instead of actual circuit execution.
   *
   * WARNING: Not cryptographically sound - only for testing speed.
   */
  enableSimulatedSimulations(): void {
    this.simulatedSimulations = true
  }

  /**
   * Disable the "simulated simulation" path for simulateTx.
   */
  disableSimulatedSimulations(): void {
    this.simulatedSimulations = false
  }

  /**
   * Check if simulated simulations are enabled.
   */
  isSimulatedSimulationsEnabled(): boolean {
    return this.simulatedSimulations
  }

  // -- Unsafe Testing Utilities --

  /**
   * Prove a transaction without sending it.
   *
   * WARNING: DO NOT USE IN PRODUCTION.
   * Proven transactions can be intercepted and tracked by malicious nodes.
   * This also makes it difficult for the wallet to track the interaction.
   *
   * @param exec - The execution payload to prove
   * @param opts - The options to configure the interaction
   * @returns A proven transaction ready to be sent
   */
  async proveTx(exec: ExecutionPayload, opts: SendOptions): Promise<ProvenTx> {
    const fee = await this.completeFeeOptions(opts.from, exec.feePayer, opts.fee?.gasSettings)
    const txRequest = await this.createTxExecutionRequestFromPayloadAndFee(exec, opts.from, fee)
    const txProvingResult = await this.pxe.proveTx(txRequest)
    return new ProvenTx(
      this.aztecNode,
      await txProvingResult.toTx(),
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
    )
  }

  /**
   * Get notes based on the provided filter.
   *
   * WARNING: DO NOT USE IN PRODUCTION.
   * This exposes contract internal implementation details.
   * Use contract-specific getter functions instead (e.g., get_balance on Token contract).
   *
   * @param filter - The filter to apply to the notes
   * @returns The requested notes
   */
  getNotes(filter: NotesFilter): Promise<NoteDao[]> {
    return this.pxe.getNotes(filter)
  }

  /**
   * Stop the PXE service.
   * Useful for cleanup in tests.
   */
  async stop(): Promise<void> {
    await this.pxe.stop()
  }
}

/**
 * A proven transaction that can be sent to the network. Returned by the `prove` method of the test wallet
 */
export class ProvenTx extends Tx {
  constructor(
    private node: AztecNode,
    tx: Tx,
    /** The offchain effects emitted during the execution of the transaction. */
    public offchainEffects: OffchainEffect[],
    // eslint-disable-next-line jsdoc/require-jsdoc
    public stats?: ProvingStats,
  ) {
    super(
      tx.getTxHash(),
      tx.data,
      tx.chonkProof,
      tx.contractClassLogFields,
      tx.publicFunctionCalldata,
    )
  }

  send() {
    const sendTx = async () => {
      await this.node.sendTx(this)
      return this.getTxHash()
    }
    return new SentTx(this.node, sendTx)
  }
}
