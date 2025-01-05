import { type PXE } from "@aztec/circuit-types"
import { type Fr } from "@aztec/circuits.js"
import { KernelAccountInterface } from "./KernelAccount.js"
import { AccountWallet } from "@aztec/aztec.js"
import { Salt } from "@aztec/aztec.js/account"
import { KernelAccountContract } from "../artifacts/KernelAccount.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"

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

  public getAuthenticator() {
    return (this.account as KernelAccountInterface).getAuthenticator()
  }

  public async initialize() {
    try {
      const kernelAccountContract = await KernelAccountContract.at(this.getAddress(), this)

      const authenticator = (this.account as KernelAccountInterface).getAuthenticator()

      await kernelAccountContract
        .withWallet(this)
        .methods.install_authenticator(
          authenticator.getAddress(),
          authenticator.getInitParams(),
          authenticator.getIsWithAppPayload(),
        )
        .send()
        .wait()
    } catch (error) {
      console.error("Error initializing kernel account: ", error)
    }

    ;(this.account as KernelAccountInterface).setInitialized()
  }

  public async switchAuthenticator(authenticator: KernelAuthenticatorInterface) {
    const kernelAccountContract = await KernelAccountContract.at(this.getAddress(), this)

    try {
      await kernelAccountContract
        .withWallet(this)
        .methods.install_authenticator(
          authenticator.getAddress(),
          authenticator.getInitParams(),
          authenticator.getIsWithAppPayload(),
        )
        .send()
        .wait()
    } catch (error) {
      console.error("Error initializing kernel account: ", error)
    }

    this.getAuthenticator().switchAuthenticator(authenticator)
  }

  // TODO: implement
  // public async getNonce(): Promise<Fr>
  // install authenticator
  // uninstall authenticator
  // switch authenticator
}
