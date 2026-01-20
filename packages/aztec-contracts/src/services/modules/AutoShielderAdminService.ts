import { BaseAccount, AccountWithSecretKey } from "@aztec/aztec.js/account"
import { type ContractInstanceWithAddress, DeployOptions } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { NoteDao } from "@aztec/stdlib/note"
import { poseidon2HashWithSeparator, poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { ContractService, DEFAULT_CONTRACTS } from "../contractService/index.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { AutoShielderContract } from "../../artifacts/AutoShielder.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"

/**
 * Domain separator for token shielder key computation.
 * Must match the contract constant TOKEN_SHIELDER_KEY_DOMAIN_SEPARATOR.
 */
const TOKEN_SHIELDER_KEY_DOMAIN_SEPARATOR = 0x6c513c0a // keccak256("AutoShielder")[0:4]

/**
 * Storage slot constants from ObsidionAccount contract.
 */
const ENABLED_MODULES_SLOT = new Fr(1n)
const IS_INITIALIZED_SLOT = new Fr(2n)

let contractRegistrationInProgress = false

/**
 * Request payload for auto-shield execution.
 */
export interface AutoShieldRequest {
  userAddress: string
  tokenAddress: string
  moduleAddress: string
  amount: string
  isInitializedNote: string
  enabledModuleNote: string
  userAccountInstance: SerializedContractInstance
  tokenInstance: SerializedContractInstance
  autoShielderInstance: SerializedContractInstance
}

/**
 * Response from auto-shield execution.
 */
export interface AutoShieldResponse {
  success: boolean
  txHash?: string
  error?: string
}

/**
 * Serialized NoteDao for transport over HTTP.
 */
export interface SerializedNoteDao {
  note: string[] // note content as hex strings
  contractAddress: string
  storageSlot: string
  noteTypeId: string
  txHash: string
  nonce: string
  index: string
  noteHash: string
}

/**
 * Serialized ContractInstance for transport over HTTP.
 */
export interface SerializedContractInstance {
  address: string
  version: number
  salt: string
  deployer: string
  originalContractClassId: string
  currentContractClassId: string
  initializationHash: string
  publicKeys: string
}

/**
 * Admin service for executing auto-shield operations from a backend server.
 *
 * This service is designed for admin/backend use where:
 * - The AutoShielder module is already deployed
 * - The admin operates on a different PXE than the user
 * - User notes are received from external sources (API, backup, etc.)
 *
 * Usage:
 * 1. Create service with admin wallet, deployer, module address and instance
 * 2. Call registerContracts() with contract instances
 * 3. Call importUserNotes() with user's notes
 * 4. Call executeAutoShield() to shield tokens
 */
export class AutoShielderAdminService {
  private contractService: ContractService = ContractService.getInstance()
  private moduleContract: AutoShielderContract | undefined
  private registrationPromise: Promise<void> | null = null

  constructor(
    private wallet: ObsidionWallet,
    private deployer: BaseAccount | AccountWithSecretKey,
    private moduleAddress: AztecAddress,
  ) {
    // Try to register contract with ContractService
    try {
      if (!contractRegistrationInProgress) {
        contractRegistrationInProgress = true
        this.registrationPromise = this.contractService
          .registerContractWithName(DEFAULT_CONTRACTS.autoShielder)
          .catch((error) => {
            console.error("Failed to register AutoShielder module during initialization:", error)
          })
      }
    } catch (error) {
      console.log("ContractService not yet initialized, will try to fetch later if needed")
    }
  }

  /**
   * Get the module address.
   */
  getModuleAddress(): AztecAddress {
    return this.moduleAddress
  }

  /**
   * Register all required contracts on the admin PXE.
   * Call this before executing auto-shield operations.
   *
   * @param tokenInstance - Token contract instance
   * @param userAccountInstance - User's ObsidionAccount instance
   */
  async registerContracts(
    tokenInstance: ContractInstanceWithAddress,
    userAccountInstance: ContractInstanceWithAddress,
  ): Promise<void> {
    // Register Token
    const tokenArtifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.DAI)
    await this.wallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })
    console.log("AutoShielderAdminService: Token registered")

    // Register User's ObsidionAccount
    const accountArtifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionAccount,
    )
    await this.wallet.pxe.registerContract({
      instance: userAccountInstance,
      artifact: accountArtifact,
    })
    console.log("AutoShielderAdminService: User account registered")
  }

  /**
   * Import user notes required for auto-shield execution.
   * These notes prove the user has the module enabled.
   *
   * @param userAddress - User's account address
   * @param isInitializedNote - User's is_initialized note
   * @param enabledModuleNote - User's enabled_modules note for this module
   */
  async importUserNotes(
    userAddress: AztecAddress,
    isInitializedNote: NoteDao,
    enabledModuleNote: NoteDao,
  ): Promise<void> {
    console.log("AutoShielderAdminService: importing user notes...")
    await this.wallet.pxe.addNoteFromBackup(isInitializedNote, userAddress)
    console.log("AutoShielderAdminService: is_initialized note imported")

    await this.wallet.pxe.addNoteFromBackup(enabledModuleNote, userAddress)
    console.log("AutoShielderAdminService: enabled_modules note imported")
  }

  /**
   * Get the module contract instance (lazy loaded).
   */
  async getModuleContract(): Promise<AutoShielderContract> {
    if (this.moduleContract) return this.moduleContract

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.autoShielder,
    )
    this.moduleContract = AutoShielderContract.at(this.moduleAddress, artifact, this.wallet)
    return this.moduleContract
  }

  /**
   * Execute auto-shield for a user.
   *
   * Prerequisites:
   * - registerContracts() has been called
   * - importUserNotes() has been called with user's notes
   * - Admin is authorized to execute auto-shield
   *
   * @param userAddress - User's account address
   * @param tokenAddress - Token contract address
   * @param amount - Amount to shield
   * @param options - Transaction options
   */
  async executeAutoShield(
    userAddress: AztecAddress,
    tokenAddress: AztecAddress,
    amount: bigint,
    options?: DeployOptions,
  ): Promise<{ txHash: string; status: string }> {
    const sendOpts =
      options ?? (await this.wallet.getDefaultSendOptions(this.deployer.getAddress()))

    const mod = await this.getModuleContract()
    const tx = await mod.methods
      .execute_auto_shield(userAddress, tokenAddress, amount)
      .send(sendOpts)
      .wait()

    return {
      txHash: tx.txHash.toString(),
      status: tx.status,
    }
  }

  /**
   * Check if auto-shield is enabled for a user and token.
   * Useful for validation before attempting execution.
   *
   * @param userAddress - User's account address
   * @param tokenAddress - Token contract address
   */
  async isTokenShieldEnabled(
    userAddress: AztecAddress,
    tokenAddress: AztecAddress,
  ): Promise<boolean> {
    const mod = await this.getModuleContract()
    const key = await this.computeKey(userAddress, tokenAddress)
    return await mod.methods.is_nullified(key).simulate({ from: userAddress })
  }

  /**
   * Compute the storage key for a (module, account, token) tuple.
   * This matches the contract's compute_key function.
   */
  async computeKey(account: AztecAddress, token: AztecAddress): Promise<Fr> {
    return await poseidon2HashWithSeparator(
      [
        this.moduleAddress.toField().toBigInt(),
        account.toField().toBigInt(),
        token.toField().toBigInt(),
      ],
      TOKEN_SHIELDER_KEY_DOMAIN_SEPARATOR,
    )
  }

  /**
   * Compute the storage slot for enabled_modules map entry.
   */
  static async computeEnabledModulesSlot(moduleAddress: AztecAddress): Promise<Fr> {
    return await poseidon2Hash([
      ENABLED_MODULES_SLOT.toBigInt(),
      moduleAddress.toField().toBigInt(),
    ])
  }

  /**
   * Get the is_initialized storage slot.
   */
  static getIsInitializedSlot(): Fr {
    return IS_INITIALIZED_SLOT
  }

  // ============================================
  // Serialization helpers for HTTP transport
  // ============================================

  /**
   * Serialize a NoteDao for transport.
   */
  static serializeNoteDao(note: NoteDao): string {
    return note.toString()
  }

  /**
   * Deserialize a NoteDao from transport.
   */
  static deserializeNoteDao(data: string): NoteDao {
    return NoteDao.fromString(data)
  }

  /**
   * Serialize a ContractInstance for transport.
   */
  static serializeContractInstance(
    instance: ContractInstanceWithAddress,
  ): SerializedContractInstance {
    return {
      address: instance.address.toString(),
      version: instance.version,
      salt: instance.salt.toString(),
      deployer: instance.deployer.toString(),
      originalContractClassId: instance.originalContractClassId.toString(),
      currentContractClassId: instance.currentContractClassId.toString(),
      initializationHash: instance.initializationHash.toString(),
      publicKeys: instance.publicKeys.toString(),
    }
  }

  /**
   * Process an auto-shield request from HTTP payload.
   * This is a convenience method for server handlers.
   *
   * @param request - The auto-shield request
   * @param options - Transaction options
   */
  async processAutoShieldRequest(
    request: AutoShieldRequest,
    options?: DeployOptions,
  ): Promise<AutoShieldResponse> {
    try {
      const userAddress = AztecAddress.fromString(request.userAddress)
      const tokenAddress = AztecAddress.fromString(request.tokenAddress)
      const amount = BigInt(request.amount)

      // Deserialize contract instances
      const tokenInstance = await this.deserializeContractInstance(request.tokenInstance)
      const userAccountInstance = await this.deserializeContractInstance(
        request.userAccountInstance,
      )

      // Deserialize notes
      const isInitializedNote = AutoShielderAdminService.deserializeNoteDao(
        request.isInitializedNote,
      )
      const enabledModuleNote = AutoShielderAdminService.deserializeNoteDao(
        request.enabledModuleNote,
      )

      // Register contracts (module is already registered in constructor)
      await this.registerContracts(tokenInstance, userAccountInstance)

      if (this.registrationPromise) {
        await this.registrationPromise
        this.registrationPromise = null
      }

      // Import notes
      await this.importUserNotes(userAddress, isInitializedNote, enabledModuleNote)

      // Execute auto-shield
      const result = await this.executeAutoShield(userAddress, tokenAddress, amount, options)

      return {
        success: result.status === "success",
        txHash: result.txHash,
      }
    } catch (error) {
      console.error("AutoShielderAdminService: Error processing request", error)
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Deserialize a ContractInstance from transport.
   */
  private async deserializeContractInstance(
    data: SerializedContractInstance,
  ): Promise<ContractInstanceWithAddress> {
    const { PublicKeys } = await import("@aztec/stdlib/keys")

    return {
      address: AztecAddress.fromString(data.address),
      version: 1,
      salt: Fr.fromString(data.salt),
      deployer: AztecAddress.fromString(data.deployer),
      originalContractClassId: Fr.fromString(data.originalContractClassId),
      currentContractClassId: Fr.fromString(data.currentContractClassId),
      initializationHash: Fr.fromString(data.initializationHash),
      publicKeys: PublicKeys.fromString(data.publicKeys),
    }
  }
}
