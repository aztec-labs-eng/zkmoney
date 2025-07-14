import {
  AccountWallet,
  Fr,
  TxReceipt,
  type PXE,
  TxStatus,
  Salt,
  SendMethodOptions,
  deriveMasterIncomingViewingSecretKey,
  AztecNode,
  FunctionCall,
  ContractArtifact,
} from "@aztec/aztec.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ObsidionAccountInterface } from "./ObsidionAccount.js"
// import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import { ObsidionAccount2Contract } from "../artifacts/ObsidionAccount2.js"
import { computeAddressSecret } from "@aztec/stdlib/keys"
import { createTxFromPublicCalls, simulatePublicCall } from "../utils/simulatePublic.js"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import { isValidBool } from "../utils/index.js"

/**
 * Extends {@link AccountWallet} with the encryption private key. Not required for
 * implementing the wallet interface but useful for testing purposes or exporting
 * an account to another pxe.
 */
export class ObsidionAccountWalletWithKey extends AccountWallet {
  constructor(
    pxe: PXE,
    account: ObsidionAccountInterface,
    private secretKey: Fr,
    private aztecNode: AztecNode,
    private obsidionContractArtifact: ContractArtifact,
    /** Deployment salt for this account contract. */
    public readonly salt?: Salt,
  ) {
    super(pxe, account)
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
    return (this.account as ObsidionAccountInterface).getAuthWitnessProvider().getAuthType()
  }

  public getAuthenticator(): ObsidionAuthenticatorInterface {
    return (this.account as ObsidionAccountInterface).getAuthWitnessProvider().getAuthenticator()
  }

  public getAuthWitnessProvider() {
    return (this.account as ObsidionAccountInterface).getAuthWitnessProvider()
  }

  public async installAuthenticator(
    authenticator: ObsidionAuthenticatorInterface,
    switchToAuthenticator: boolean = false,
    options?: SendMethodOptions,
  ): Promise<TxReceipt | undefined> {
    try {
      const obsidionAccountContract = await ObsidionAccount2Contract.at(
        this.getAddress(),
        // this.obsidionContractArtifact,
        this,
      )
      const tx = await obsidionAccountContract.methods
        .install_authenticator(
          authenticator.getAddress(),
          (
            await authenticator.getDeploymentFunctionAndArgs()
          ).constructorArgs,
        )
        .send()
        .wait()
      console.log("Install tx: ", tx.txHash.toString())
      if (tx.status === TxStatus.SUCCESS) {
        if (switchToAuthenticator) {
          this.getAuthWitnessProvider().setAuthenticator(authenticator)
        }
        return tx
      } else {
        throw new Error("Install failed")
      }
    } catch (error) {
      console.error("Error installing authenticator in obsidion account: ", error)
      return undefined
    }
  }

  public async uninstallAuthenticator(options?: SendMethodOptions): Promise<TxReceipt | undefined> {
    try {
      const authenticator = this.getAuthWitnessProvider().getAuthenticator()
      const obsidionAccountContract = await ObsidionAccount2Contract.at(
        this.getAddress(),
        // this.obsidionContractArtifact,
        this,
      )
      const tx = await obsidionAccountContract.methods
        .uninstall_authenticator(authenticator.getAddress())
        .send(options)
        .wait()
      console.log("Uninstall tx: ", tx.txHash.toString())
      if (tx.status === TxStatus.SUCCESS) {
        authenticator.uninstall()
        return tx
      } else {
        throw new Error("Uninstall failed")
      }
    } catch (error) {
      console.error("Error uninstalling authenticator in obsidion account: ", error)
      return undefined
    }
  }

  public async isAuthenticatorEnabled(wallet: ObsidionAccountWalletWithKey) {
    try {
      //TODO: Public simulation version
      const args = [this.getAuthenticator().getAddress().toField()]
      const functionSignature = "is_authenticator_enabled()"
      const response = await simulatePublicCall(
        wallet,
        this.obsidionContractArtifact,
        functionSignature,
        this.getAddress(),
        args,
      )
      const isEnabled = isValidBool(response)

      return isEnabled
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
