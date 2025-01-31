import { AccountWallet, Fr, TxReceipt, type PXE, IntentAction, AuthWitness } from "@aztec/aztec.js"
import { Salt } from "@aztec/aztec.js/account"
import { AUTH_ACTION_TYPE } from "./utils/constants.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { sendEmptyTx } from "./utils/helper.js"
import { KernelAccountInterface } from "./KernelAccount.js"
import { computeAuthWitMessageHash, IntentInnerHash } from "@aztec/aztec.js/utils"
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

  public async rotateAuthKey(newAuthKey: any): Promise<TxReceipt | undefined> {
    try {
      const authenticator = this.getAuthWitnessProvider().getAuthenticator()
      authenticator.setAuthActionType(AUTH_ACTION_TYPE.ROTATE)
      authenticator.setPendingAuthKey(newAuthKey)

      const txReceipt = await sendEmptyTx(this)
      authenticator.setAuthActionType(AUTH_ACTION_TYPE.NULL)
      return txReceipt
    } catch (error) {
      console.error("Error rotating key in kernel account: ", error)
      return undefined
    }
  }

  public async uninstallAuthenticator(): Promise<TxReceipt | undefined> {
    try {
      const authenticator = this.getAuthWitnessProvider().getAuthenticator()
      authenticator.setAuthActionType(AUTH_ACTION_TYPE.UNINSTALL)

      const txReceipt = await sendEmptyTx(this)
      authenticator.setAuthActionType(AUTH_ACTION_TYPE.NULL)
      return txReceipt
    } catch (error) {
      console.error("Error uninstalling authenticator in kernel account: ", error)
      return undefined
    }
  }

  // public async approveHash(messageHash: Fr) {
  //   const kernelAccountContract = await KernelAccountContract.at(this.getAddress(), this)
  //   return kernelAccountContract.methods.approve_msg_hash(messageHash).request()
  // }
}
