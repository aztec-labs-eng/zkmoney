import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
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
import { DeployMethod, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { TxReceipt, TxStatus } from "@aztec/stdlib/tx"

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

  public async deployAccountContract(): Promise<void> {
    const publicClass = await ObsidionAccountContract.deploy(
      this.wallet,
      this.obsidionContractArtifact,
    )
      .send({
        from: this.getAddress(),
        skipClassPublication: false,
        skipInstancePublication: true,
      })
      .wait()
  }

  // private async getDeployPayloadPromise(
  //   accContractClass: ObsidionAccountContractClass,
  // ): Promise<ExecutionPayload> {
  //   const artifact = await accContractClass.getContractArtifact()
  //   const deployMethod = new DeployMethod(
  //     (await accContractClass.getContractInstance(this.secretKey)).publicKeys,
  //     this,
  //     artifact,
  //     (address) => ObsidionAccountContract.at(address, artifact, this),
  //   )

  //   const contractClassMetadata = await this.pxe.getContractClassMetadata(
  //     accountManager.getInstance().currentContractClassId,
  //   )

  //   const instance = await deployMethod.getInstance({
  //     skipInitialization: true,
  //     skipInstancePublication: false,
  //     // class already published -> skip class publication and vice versa
  //     skipClassPublication: contractClassMetadata.isContractClassPubliclyRegistered,
  //     contractAddressSalt: new Fr(accountManager.salt),
  //   })

  //   const calls: ExecutionPayload[] = []

  //   /// In testnet where l1 chain id is 11155111, class has already been registered so we can skip this.
  //   if ((await this.aztecNode.getChainId()) === 31337) {
  //     const classRegister = await publishContractClass(this, artifact)
  //     calls.push(await classRegister.request())
  //   }

  //   const publicDeploy = await publishInstance(this, instance)
  //   calls.push(await publicDeploy.request())

  //   return mergeExecutionPayloads(calls)
  // }

  /**
   * Switch to a different authenticator.
   * Automatically determines if lazy validation is possible by comparing salts.
   * If the new authenticator's salt matches the account's original salt, lazy validation is enabled.
   *
   * @param authenticator - The new authenticator to switch to
   */
  public async switchAuthenticator(authenticator: ObsidionAuthenticatorInterface): Promise<void> {
    // Get the original salt from this account
    const originalSalt = this.salt ? new Fr(this.salt) : Fr.ZERO

    console.log("switchAuthenticator - originalSalt:", originalSalt.toString())

    // Initialize lazy validation - this will compare salts internally
    // and only enable lazy validation if the new authenticator's salt matches
    await authenticator.initializeLazyValidation(originalSalt, async () => {
      // Create a temp contract class to get the class ID
      // Class ID is artifact-based, so we can use any authenticator
      const contractClass = await ObsidionAccountContractClass.create(authenticator)
      return contractClass.getContractClassId(this.secretKey)
    })

    // Update both the local reference AND the underlying account
    // This ensures the entrypoint uses the new authenticator's lazy validation state
    this.currentAuthenticator = authenticator
    this.obsidionAccount.setAuthenticator(authenticator)
  }

  // public async installAuthenticator(
  //   authenticator: ObsidionAuthenticatorInterface,
  //   switchToAuthenticator: boolean = false,
  //   options?: SendInteractionOptions,
  // ): Promise<TxReceipt | undefined> {
  //   try {
  //     const obsidionAccountContract = await ObsidionAccountContract.at(
  //       this.getAddress(),
  //       this.obsidionContractArtifact,
  //       this.wallet,
  //     )
  //     const tx = await obsidionAccountContract.methods
  //       .install_authenticator(authenticator.getAddress(), await authenticator.getInstallKeys())
  //       .send({ ...options, from: this.getAddress() })
  //       .wait()
  //     console.log("Install tx: ", tx.txHash.toString())
  //     if (tx.status === TxStatus.SUCCESS) {
  //       if (switchToAuthenticator) {
  //         this.setAuthenticator(authenticator)
  //       }
  //       return tx
  //     } else {
  //       throw new Error("Install failed")
  //     }
  //   } catch (error) {
  //     console.error("Error installing authenticator in obsidion account: ", error)
  //     return undefined
  //   }
  // }

  // public async uninstallAuthenticator(
  //   options?: SendInteractionOptions,
  // ): Promise<TxReceipt | undefined> {
  //   try {
  //     const authenticator = this.getAuthenticator()
  //     const obsidionAccountContract = await ObsidionAccountContract.at(
  //       this.getAddress(),
  //       this.obsidionContractArtifact,
  //       this.wallet,
  //     )
  //     const tx = await obsidionAccountContract.methods
  //       .uninstall_authenticator(authenticator.getAddress())
  //       .send({ ...options, from: this.getAddress() })
  //       .wait()
  //     console.log("Uninstall tx: ", tx.txHash.toString())
  //     if (tx.status === TxStatus.SUCCESS) {
  //       return tx
  //     } else {
  //       throw new Error("Uninstall failed")
  //     }
  //   } catch (error) {
  //     console.error("Error uninstalling authenticator in obsidion account: ", error)
  //     return undefined
  //   }
  // }

  // public async rotateKey(
  //   authenticatorWithNewKey: ObsidionAuthenticatorInterface,
  //   options?: SendInteractionOptions,
  // ): Promise<TxReceipt | undefined> {
  //   try {
  //     const obsidionAccountContract = await ObsidionAccountContract.at(
  //       this.getAddress(),
  //       this.obsidionContractArtifact,
  //       this.wallet,
  //     )

  //     const pubkeys = await authenticatorWithNewKey.getPubkeys()
  //     const pubkeyBufferX = Array.from(new Uint8Array(pubkeys.subarray(0, 32)))
  //     const pubkeyBufferY = Array.from(new Uint8Array(pubkeys.subarray(32, 64)))

  //     const tx = await obsidionAccountContract.methods
  //       .rotate(authenticatorWithNewKey.getAddress(), pubkeyBufferX, pubkeyBufferY)
  //       .send({ ...options, from: this.getAddress() })
  //       .wait()
  //     console.log("Rotate tx: ", tx.txHash.toString())

  //     authenticatorWithNewKey.rotate(authenticatorWithNewKey.getAuthKey())

  //     if (tx.status === TxStatus.SUCCESS) {
  //       return tx
  //     } else {
  //       throw new Error("Rotate failed")
  //     }
  //   } catch (error) {
  //     console.error("Error rotating authenticator in obsidion account: ", error)
  //     return undefined
  //   }
  // }

  public async isAuthenticatorEnabled(): Promise<boolean> {
    try {
      const contract = await ObsidionAccountContract.at(
        this.getAddress(),
        this.obsidionContractArtifact,
        this.wallet,
      )

      // const contract = await ObsidionAccountContract.at(this.getAddress(), this)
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

  public async getCurrentAuthenticatorEnabledDelay() {
    try {
      //TODO: Public simulation version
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
        // this.obsidionContractArtifact.functions.find((f) => f.name === functionName)
        // ?.returnTypes ?? [],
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
