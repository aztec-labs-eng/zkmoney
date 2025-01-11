import { type PXE } from "@aztec/circuit-types"
import { AztecAddress, type Fr } from "@aztec/circuits.js"
import { KernelAccountInterface } from "./KernelAccount.js"
import { AccountWallet } from "@aztec/aztec.js"
import { Salt } from "@aztec/aztec.js/account"
import { KernelAccountContract } from "../contracts/KernelAccount.js"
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

  public getAuthwitnessProvdier() {
    return (this.account as KernelAccountInterface).getAuthWitnessProvider()
  }

  public getAuthenticator() {
    return this.getAuthwitnessProvdier().getAuthenticator()
  }

  public async initialize() {
    try {
      const kernelAccountContract = await KernelAccountContract.at(this.getAddress(), this)
      const authenticator = this.getAuthenticator()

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

  public async installAuthenticator(
    authenticator: KernelAuthenticatorInterface,
    isRequest: boolean = false,
  ) {
    const kernelAccountContract = await KernelAccountContract.at(this.getAddress(), this)
    const call = kernelAccountContract
      .withWallet(this)
      .methods.install_authenticator(
        authenticator.getAddress(),
        authenticator.getInitParams(),
        authenticator.getIsWithAppPayload(),
      )

    if (isRequest) {
      return call.request()
    }

    return call.send().wait()
  }

  public async switchAuthenticator(authenticator: KernelAuthenticatorInterface) {
    this.getAuthwitnessProvdier().switchAuthenticator(authenticator)
  }

  public async getIsAuthneticatorInstalled(authenticatorAddress: AztecAddress): Promise<boolean> {
    const kernelAccountContract = await KernelAccountContract.at(this.getAddress(), this)

    return await kernelAccountContract
      .withWallet(this)
      .methods.is_authenticator_installed(authenticatorAddress)
      .simulate()
  }

  // TODO: implement
  // public async getNonce(): Promise<Fr>
  // install authenticator
  // uninstall authenticator
  // switch authenticator
}
