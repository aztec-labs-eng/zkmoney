import { FunctionCall, TxReceipt, TxStatus, type PXE } from "@aztec/circuit-types"
import { GasSettings, type Fr } from "@aztec/circuits.js"
import { KernelAccountInterface } from "./KernelAccount.js"
import { AccountWallet, NoFeePaymentMethod, SentTx } from "@aztec/aztec.js"
import { Salt } from "@aztec/aztec.js/account"
import { AuthType } from "./utils/constants.js"
// import { KernelAccountContract } from "../artifacts/KernelAccount.js"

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

      const emptyFunctionCall = FunctionCall.empty()
      const txRequest = await this.createTxExecutionRequest({
        calls: [emptyFunctionCall],
        fee: {
          paymentMethod: new NoFeePaymentMethod(),
          gasSettings: GasSettings.default({
            maxFeesPerGas: await this.getCurrentBaseFees(),
          }),
        },
      })

      const simulatedTx = await this.simulateTx(
        txRequest,
        true, // simulatePublic
      )

      const provenTx = await this.proveTx(txRequest, simulatedTx.privateExecutionResult)

      const txReceipt = await new SentTx(this, this.sendTx(provenTx.toTx())).getReceipt()

      if (txReceipt.status === TxStatus.SUCCESS) {
        console.log("Key rotated successfully")
        authWitnessProvider.setAuthType(AuthType.NULL)
        return txReceipt
      } else {
        console.error("Key rotation failed")
        return undefined
      }
    } catch (error) {
      console.error("Error rotating key in kernel account: ", error)
      return undefined
    }
  }

  // public async initialize() {
  // 	try {
  // 		const kernelAccountContract = await KernelAccountContract.at(
  // 			this.getAddress(),
  // 			this
  // 		);

  // 		const authenticator = (
  // 			this.account as KernelAccountInterface
  // 		).getAuthenticator();

  // 		await kernelAccountContract
  // 			.withWallet(this)
  // 			.methods.install_authenticator(
  // 				authenticator.getAddress(),
  // 				authenticator.getInitParams()
  // 			)
  // 			.send()
  // 			.wait();
  // 	} catch (error) {
  // 		console.error("Error initializing kernel account: ", error);
  // 	}

  // 	(this.account as KernelAccountInterface).setInitialized();
  // }

  // TODO: implement
  // public async getNonce(): Promise<Fr>
  // install authenticator
  // uninstall authenticator
  // switch authenticator
}
