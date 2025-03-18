import {
  AccountWallet,
  Fr,
  TxReceipt,
  type PXE,
  TxStatus,
  TxExecutionRequest,
  Salt,
  SendMethodOptions,
} from "@aztec/aztec.js"
import { ExecutionRequestInit } from "@aztec/aztec.js/entrypoint"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { KernelAccountInterface } from "./KernelAccount.js"
import { KernelAccountContract } from "../artifacts/KernelAccount.js"

/**
 * Extends {@link AccountWallet} with the encryption private key. Not required for
 * implementing the wallet interface but useful for testing purposes or exporting
 * an account to another pxe.
 */
export class KernelAccountWalletWithKey extends AccountWallet {
  constructor(
    pxe: PXE,
    account: KernelAccountInterface,
    private secretKey: Fr,
    /** Deployment salt for this account contract. */
    public readonly salt?: Salt,
  ) {
    super(pxe, account)
  }

  /** Returns the encryption private key associated with this account. */
  public getSecretKey() {
    return this.secretKey
  }

  public getAuthType() {
    return (this.account as KernelAccountInterface).getAuthWitnessProvider().getAuthType()
  }

  public getAuthenticator(): KernelAuthenticatorInterface {
    return (this.account as KernelAccountInterface).getAuthWitnessProvider().getAuthenticator()
  }

  public getAuthWitnessProvider() {
    return (this.account as KernelAccountInterface).getAuthWitnessProvider()
  }

  public async installAuthenticator(
    authenticator: KernelAuthenticatorInterface,
    switchToAuthenticator: boolean = false,
    options?: SendMethodOptions,
  ): Promise<TxReceipt | undefined> {
    try {
      const kernelAccountContract = await KernelAccountContract.at(this.getAddress(), this)
      const tx = await kernelAccountContract.methods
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
      console.error("Error installing authenticator in kernel account: ", error)
      return undefined
    }
  }

  public async rotateAuthKey(
    newAuthKey: any,
    options?: SendMethodOptions,
  ): Promise<TxReceipt | undefined> {
    try {
      const authenticator = this.getAuthWitnessProvider().getAuthenticator()
      await authenticator.rotate(this, newAuthKey, options)
    } catch (error) {
      console.error("Error rotating key in kernel account: ", error)
      return undefined
    }
  }

  public async uninstallAuthenticator(options?: SendMethodOptions): Promise<TxReceipt | undefined> {
    try {
      const authenticator = this.getAuthWitnessProvider().getAuthenticator()
      const kernelAccountContract = await KernelAccountContract.at(this.getAddress(), this)
      const tx = await kernelAccountContract.methods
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
      console.error("Error uninstalling authenticator in kernel account: ", error)
      return undefined
    }
  }

  public async createTxExecutionRequestWithAuthwit(
    exec: ExecutionRequestInit,
  ): Promise<{ txRequest: TxExecutionRequest; appPayloadHash: Fr; feePayloadHash: Fr }> {
    return (this.account as KernelAccountInterface).createTxExecutionRequestWithAuthwit(exec)
  }
}
