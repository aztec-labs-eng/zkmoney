import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ValidationMode } from "./authenticators/ValidationMode.js"
import { ObsidionAccountInterface } from "./ObsidionAccount.js"
import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import { ObsidionAccountContractClass } from "./ObsidionAccountContractClass.js"
import { computeAddressSecret, deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { createTxFromPublicCalls } from "../utils/simulatePublic.js"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import { ObsidionWallet } from "./ObsidionWallet.js"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/foundation/fields"
import { AztecNode } from "@aztec/aztec.js/node"
import { ContractArtifact, FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { DeployMethod, SendInteractionOptions, toSendOptions } from "@aztec/aztec.js/contracts"
import { TxHash, TxReceipt, TxStatus } from "@aztec/stdlib/tx"
import { SentTx } from "@aztec/aztec.js/contracts"
import { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/entrypoints/payload"
import { padDeploymentArgs } from "../utils/index.js"
import { EcdsaK256ModuleContract } from "../artifacts/EcdsaK256Module.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
// Import hardcoded artifact for EcdsaK256Module
// @ts-ignore
import EcdsaK256ModuleArtifactJson from "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json" with { type: "json" }
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { SendOptions } from "@aztec/aztec.js/wallet"

const EcdsaK256ModuleArtifact = loadContractArtifact(
  EcdsaK256ModuleArtifactJson as NoirCompiledContract,
)

/**
 * Extends {@link AccountWallet} with the encryption private key. Not required for
 * implementing the wallet interface but useful for testing purposes or exporting
 * an account to another pxe.
 */
export class ObsidionAccountWithSecretKey extends BaseAccount {
  // Mutable reference to allow authenticator switching after install/reinstall
  private currentAuthenticator: ObsidionAuthenticatorInterface
  // Store account reference to update it when switching authenticators
  private obsidionAccount: ObsidionAccountInterface

  constructor(
    private wallet: ObsidionWallet,
    account: ObsidionAccountInterface,
    private secretKey: Fr,
    private aztecNode: AztecNode,
    private obsidionContractArtifact: ContractArtifact,
    /** Deployment salt for this account contract. */
    public readonly salt: Salt,
  ) {
    super(account)
    this.obsidionAccount = account
    this.currentAuthenticator = account.getAuthenticator()
  }

  //put the new simulate tx in here

  /** Returns the encryption private key associated with this account. */
  public getSecretKey() {
    return this.secretKey
  }

  /** Returns the encryption secret, the secret of the encryption point—the point that others use to encrypt messages to this account
   * note - this ensures that the address secret always corresponds to an address point with y being positive
   * dev - this is also referred to as the address secret, which decrypts payloads encrypted to an address point
   */
  public async getEncryptionSecret() {
    return computeAddressSecret(
      await this.getCompleteAddress().getPreaddress(),
      deriveMasterIncomingViewingSecretKey(this.getSecretKey()),
    )
  }

  public getAuthType() {
    return this.currentAuthenticator.getAuthType()
  }

  public getAuthenticator(): ObsidionAuthenticatorInterface {
    return this.currentAuthenticator
  }

  public setAuthenticator(authenticator: ObsidionAuthenticatorInterface): void {
    this.currentAuthenticator = authenticator
  }

  /**
   * Create setup payload for non-lazy validation.
   * Includes: deploy account, enable authenticator, install pubkey as needed.
   */
  private async createSetupPayload(
    authenticator: ObsidionAuthenticatorInterface,
  ): Promise<ExecutionPayload | undefined> {
    const validationMode = authenticator.getValidationMode()
    console.log("createSetupPayload: ", validationMode)
    const calls: ExecutionPayload[] = []

    // 1. Deploy account if needed - check using the ACTUAL account address
    // Important: Use this.getAddress() to check, NOT a new contract class with the new authenticator
    // because the new authenticator has a different salt and would compute a different address
    const contractInstanceFromNode = await this.wallet.node.getContract(this.getAddress())
    
    if (!contractInstanceFromNode) {
      // Account not deployed yet - use the ORIGINAL authenticator to get correct deploy payload
      const contractClass = await ObsidionAccountContractClass.create(
        this.currentAuthenticator,
        this.secretKey,
      )
      const deployPayload = await this.wallet.getDeployPayloadPromise(
        this.secretKey,
        this.salt,
        contractClass,
      )
      if (deployPayload) {
        calls.push(deployPayload)
      }
    }

    // Get the account contract for enable/install calls
    const obsidionAccountContract = await ObsidionAccountContract.at(
      this.getAddress(),
      this.obsidionContractArtifact,
      this.wallet,
    )

    // 2. Enable authenticator if needed
    if (validationMode.needsEnableAuthenticator) {
      console.log("Setup: Adding enable_authenticator call")
      const enableCall = obsidionAccountContract.methods.enable_authenticator(
        authenticator.getAddress(),
      )
      calls.push(await enableCall.request())
    }

    // 3. Install pubkey on authenticator if needed
    if (validationMode.needsInstallPubkey) {
      console.log(
        "Setup: Adding install call for pubkey index",
        validationMode.pubkeyIndex.toString(),
      )

      // Get pubkeys and prepare install params
      const pubkeys = await authenticator.getPubkeys()
      const pubkeyX = Array.from(new Uint8Array(pubkeys.subarray(0, 32))).map(
        (x) => new Fr(BigInt(x)),
      )
      const pubkeyY = Array.from(new Uint8Array(pubkeys.subarray(32, 64))).map(
        (x) => new Fr(BigInt(x)),
      )

      const installParams = padDeploymentArgs([...pubkeyX, ...pubkeyY, validationMode.pubkeyIndex])

      // Note: This requires access to the authenticator contract
      // The authenticator module contract needs to be available
      // For now, we'll create the call manually
      const installCall = new FunctionCall(
        "install",
        authenticator.getAddress(),
        await FunctionSelector.fromSignature("install([Field;500])"),
        FunctionType.PRIVATE,
        false,
        false,
        installParams,
        [],
      )
      calls.push({ calls: [installCall], authWitnesses: [], capsules: [], extraHashedArgs: [] })
    }

    if (calls.length > 0) {
      return mergeExecutionPayloads(calls)
    }

    return undefined
  }

  /**
   * Switch to a different authenticator.
   * Automatically determines validation mode by comparing salts.
   * - If salt matches: lazy validation (pubkeys from witness)
   * - If salt differs: non-lazy validation (queries chain for setup requirements)
   *
   * For non-lazy mode, executes a setup transaction to:
   * - Deploy account contract if needed
   * - Enable authenticator if needed
   * - Install pubkey on authenticator module if needed
   *
   * @param authenticator - The new authenticator to switch to
   * @returns TxReceipt if a setup transaction was executed, undefined otherwise
   */
  public async switchAuthenticator(
    authenticator: ObsidionAuthenticatorInterface,
    options:  SendInteractionOptions,
  ): Promise<TxHash | undefined> {
    // Get the original salt from this account
    const originalSalt = this.salt
    const candidateSalt = await authenticator.getSalt()

    console.log("switchAuthenticator - originalSalt:", originalSalt.toString())
    console.log("switchAuthenticator - candidateSalt:", candidateSalt.toString())

    // Compare salts to determine if lazy mode
    const isLazy = Number(candidateSalt) === Number(originalSalt)
    console.log("switchAuthenticator - isLazy:", isLazy)

    let txHash: TxHash | undefined
    if (isLazy) {
      // Lazy mode: original authenticator + original pubkey, no setup needed
      const contractClass = await ObsidionAccountContractClass.create(authenticator)
      const classId = await contractClass.getContractClassId(this.secretKey)
      console.log("switchAuthenticator - classId:", classId.toString())

      // Initialize authenticator with lazy validation mode
      authenticator.setValidationMode(ValidationMode.lazy(classId))
    } else {
      // Non-lazy mode: query chain state and potentially execute setup transaction
      console.log("switchAuthenticator - Non-lazy mode: querying chain state...")

      // Query if authenticator is valid (enabled and not disabled)
      const authenticatorValid = await this.isAuthenticatorValid(authenticator.getAddress())
      console.log("switchAuthenticator - authenticatorValid:", authenticatorValid)

      // Get pubkeys for this authenticator
      const pubkeys = await authenticator.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

      // Check if this specific pubkey is already installed
      const existingPubkeyIndex = await this.getPubkeyIndex(
        authenticator.getAddress(),
        pubkeyX,
        pubkeyY,
      )
      console.log(
        "switchAuthenticator - existingPubkeyIndex:",
        existingPubkeyIndex?.toString() ?? "not found",
      )

      let pubkeyIndex: Fr
      let needsInstallPubkey: boolean

      if (existingPubkeyIndex !== undefined) {
        // Pubkey already installed, use existing index
        pubkeyIndex = existingPubkeyIndex
        needsInstallPubkey = false
      } else {
        // Pubkey not installed, get next available index
        pubkeyIndex = await this.getLatestPubkeyIndex(authenticator.getAddress())
        needsInstallPubkey = true
      }

      const needsEnableAuthenticator = !authenticatorValid

      console.log("switchAuthenticator - pubkeyIndex:", pubkeyIndex.toString())
      console.log("switchAuthenticator - needsEnableAuthenticator:", needsEnableAuthenticator)
      console.log("switchAuthenticator - needsInstallPubkey:", needsInstallPubkey)

      // Set validation mode on authenticator
      const validationMode = ValidationMode.nonLazy({
        pubkeyIndex,
        needsEnableAuthenticator,
        needsInstallPubkey,
      })
      authenticator.setValidationMode(validationMode)

      // Execute setup transaction if any setup is needed
      if (needsEnableAuthenticator || needsInstallPubkey) {
        const setupPayload = await this.createSetupPayload(authenticator)
        if (setupPayload) {
          console.log(
            "switchAuthenticator - Executing setup transaction with calls:",
            setupPayload.calls.map((c) => c.name),
          )
  
          const feePaymentMethod = options.fee?.paymentMethod
          const feeExecutionPayload = feePaymentMethod
            ? await feePaymentMethod.getExecutionPayload()
            : null

          const finalPayload = feeExecutionPayload
          ? mergeExecutionPayloads([feeExecutionPayload, setupPayload])
          : setupPayload

          txHash = await this.wallet.sendTx(
            finalPayload,
            await toSendOptions(options)
          )

          // Wait for the transaction to be mined
          if (txHash) {
             console.log("Waiting for setup tx to be mined...")
            // TODO: figure out a way to wait for the transaction to be mined
             await new Promise((resolve) => setTimeout(resolve, 3000))
          }

          console.log("switchAuthenticator - Setup transaction hash:", txHash.toString())
      
        }
      }
    }

    // Update both the local reference AND the underlying account
    // This ensures the entrypoint uses the new authenticator's validation state
    this.currentAuthenticator = authenticator
    this.obsidionAccount.setAuthenticator(authenticator)

    return txHash
  }

  public async isAuthenticatorEnabled(): Promise<boolean> {
    try {
      const contract = await ObsidionAccountContract.at(
        this.getAddress(),
        this.obsidionContractArtifact,
        this.wallet,
      )

      return await contract.methods
        .is_authenticator_enabled(this.getAuthenticator().getAddress())
        .simulate({
          from: this.getAddress(),
        })
    } catch (error) {
      console.error("Error checking if authenticator is enabled in obsidion account: ", error)
      return false
    }
  }

  /**
   * Check if an authenticator is valid (enabled and not disabled) on the account contract.
   * Uses unconstrained simulation.
   *
   * Note: This currently uses is_authenticator_enabled as a fallback until the
   * contract artifacts are regenerated with is_authenticator_valid.
   *
   * @param authenticatorAddress - The authenticator module address to check
   * @returns true if authenticator is enabled and not disabled
   */
  public async isAuthenticatorValid(authenticatorAddress: AztecAddress): Promise<boolean> {
    try {
      const contract = await ObsidionAccountContract.at(
        this.getAddress(),
        this.obsidionContractArtifact,
        this.wallet,
      )

      return await contract.methods.is_authenticator_valid(authenticatorAddress).simulate({
        from: this.getAddress(),
      })
    } catch (error) {
      console.error("Error checking if authenticator is valid:", error)
      return false
    }
  }

  /**
   * Get the next available pubkey index from the authenticator module.
   * Scans indices 1-30 and returns the first uninitialized slot.
   *
   * @param authenticatorAddress - The authenticator module address
   * @returns The next available pubkey index (>= 1)
   */
  public async getLatestPubkeyIndex(authenticatorAddress: AztecAddress): Promise<Fr> {
    try {
      const contract = await EcdsaK256ModuleContract.at(
        authenticatorAddress,
        EcdsaK256ModuleArtifact,
        this.wallet,
      )

      const result = await contract.methods.get_latest_pubkey_index(this.getAddress()).simulate({
        from: this.getAddress(),
      })

      return new Fr(result)
    } catch (error) {
      console.error("Error getting latest pubkey index:", error)
      // Default to 1 if query fails
      return new Fr(1)
    }
  }

  /**
   * Find the index of a specific pubkey in the authenticator module.
   * Returns undefined if the pubkey is not installed.
   *
   * @param authenticatorAddress - The authenticator module address
   * @param pubkeyX - X coordinate of the pubkey (32 bytes)
   * @param pubkeyY - Y coordinate of the pubkey (32 bytes)
   * @returns The pubkey index if found, undefined if not installed
   */
  public async getPubkeyIndex(
    authenticatorAddress: AztecAddress,
    pubkeyX: Buffer,
    pubkeyY: Buffer,
  ): Promise<Fr | undefined> {
    try {
      const contract = await EcdsaK256ModuleContract.at(
        authenticatorAddress,
        EcdsaK256ModuleArtifact,
        this.wallet,
      )

      // Convert pubkey bytes to number arrays
      const xArray = Array.from(pubkeyX).map((b) => BigInt(b))
      const yArray = Array.from(pubkeyY).map((b) => BigInt(b))

      const result = await contract.methods
        .get_pubkey_index(this.getAddress(), xArray, yArray)
        .simulate({
          from: this.getAddress(),
        })

      const resultFr = new Fr(result)
      // Returns 0 if not found (0 is reserved for lazy, so 0 = not installed)
      if (resultFr.isZero()) {
        return undefined
      }

      return resultFr
    } catch (error) {
      console.error("Error getting pubkey index:", error)
      return undefined
    }
  }

  public async getCurrentAuthenticatorEnabledDelay() {
    try {
      const functionName = "get_current_authenticator_enabled_delay"
      const args = [this.getAuthenticator().getAddress().toField()]

      const funcCall = new FunctionCall(
        functionName,
        this.getAddress(),
        await FunctionSelector.fromSignature(functionName + "((Field))"),
        FunctionType.PUBLIC,
        false,
        true,
        args,
        ObsidionAccountContract.artifact.functions.find((f) => f.name === functionName)
          ?.returnTypes ?? [],
      )

      return await this.simulatePublicCalls([funcCall])
    } catch (error) {
      console.error("Error checking if authenticator is enabled in obsidion account: ", error)
      return false
    }
  }

  async simulatePublicCalls(calls: FunctionCall[]): Promise<Fr[][]> {
    // avoid unnecessary calls to node
    if (calls.length === 0) {
      return []
    }

    const tx = await createTxFromPublicCalls(await this._nodeInfo(), calls)
    const result = await this.aztecNode.simulatePublicCalls(tx)
    const returnValues = result.publicReturnValues.map((x) => x.values ?? [])
    return returnValues
  }

  private _nodeInfo = lazyValue(async () => {
    const info = await this.aztecNode.getNodeInfo()
    const blockHeader = (await this.aztecNode.getBlockHeader())!
    return { info, blockHeader }
  })
}
