import { AccountWallet, TxReceipt, type PXE, type Fr } from "@aztec/aztec.js"
import { Salt } from "@aztec/aztec.js/account"
import { AuthType } from "./utils/constants.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { sendEmptyTx } from "./utils/helper.js"
import { KernelAccountInterface } from "./KernelAccount.js"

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

  public getSigningType() {
    return (this.account as KernelAccountInterface).getSigningType()
  }

  public getAuthenticator(): KernelAuthenticatorInterface {
    return (this.account as KernelAccountInterface).getAuthWitnessProvider().getAuthenticator()
  }

  public getAuthWitnessProvider() {
    return (this.account as KernelAccountInterface).getAuthWitnessProvider()
  }

  public async rotateSigningKey(newSigningPrivateKey: any): Promise<TxReceipt | undefined> {
    try {
      const authWitnessProvider = this.getAuthWitnessProvider()
      authWitnessProvider.setAuthType(AuthType.ROTATE)
      authWitnessProvider.getAuthenticator().prepareRotate(newSigningPrivateKey)

      const txReceipt = await sendEmptyTx(this)
      authWitnessProvider.setAuthType(AuthType.NULL)
      return txReceipt
    } catch (error) {
      console.error("Error rotating key in kernel account: ", error)
      return undefined
    }
  }

  public async uninstallAuthenticator(): Promise<TxReceipt | undefined> {
    try {
      const authWitnessProvider = this.getAuthWitnessProvider()
      authWitnessProvider.setAuthType(AuthType.UNINSTALL)
      authWitnessProvider.getAuthenticator().prepareUninstall()

      const txReceipt = await sendEmptyTx(this)
      authWitnessProvider.setAuthType(AuthType.NULL)
      return txReceipt
    } catch (error) {
      console.error("Error uninstalling authenticator in kernel account: ", error)
      return undefined
    }
  }
}
