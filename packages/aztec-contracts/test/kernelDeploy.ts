import { PrivateFeePaymentMethod, PublicFeePaymentMethod, SendMethodOptions } from "@aztec/aztec.js"

import { AccountManager, AztecAddress, Fr, PXE } from "@aztec/aztec.js"
import { KernelAccount } from "../src/kernel/KernelAccount"
import { KernelAccountContractClass } from "../src/kernel/KernelAccountContractClass"
import { KernelAccountWalletWithKey } from "../src/kernel/KernelAccountWalletWithKey"
import { KernelAuthenticatorInterface } from "../src/kernel/authenticators/interfaces"
import { Salt } from "@aztec/aztec.js/account"
import { GasSettings } from "@aztec/circuits.js"

export async function createKernelAccountWalletTest(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  fpcAddress?: AztecAddress,
  salt?: Salt,
  noFees?: boolean,
  privateFees?: boolean,
): Promise<KernelAccountWalletWithKey> {
  console.log("Creating kernel account with params:", {
    secretKey: secretKey.toString(),
    authWitnessProvider: {
      type: authWitnessProvider.constructor.name,
    },
    fpcAddress: fpcAddress?.toString(),
    salt: salt?.toString(),
  })

  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    new KernelAccountContractClass(authWitnessProvider),
    salt,
  )

  // Instanciate KernelAccountWalletWithKey
  const kernelAccount = new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      await accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    ),
    secretKey,
    salt,
  )
  console.log("KernelAccountWalletWithKey instanciated: ", kernelAccount.getAddress().toString())

  let options: SendMethodOptions | undefined = undefined

  if (fpcAddress && !noFees) {
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })

    const paymentMethod = privateFees
      ? new PrivateFeePaymentMethod(fpcAddress, kernelAccount)
      : new PublicFeePaymentMethod(fpcAddress, kernelAccount)

    options = {
      skipPublicSimulation: true,
      fee: { gasSettings, paymentMethod },
    }

    console.log("Deploying with options:", {
      gasSettings: {
        maxFeesPerGas: gasSettings.maxFeesPerGas.toString(),
      },
      fpcAddress: fpcAddress.toString(),
    })
  }

  try {
    const deployTx = await accountManager.deploy(options).wait()
    console.log("deployTx: ", deployTx.txHash.toString())

    return kernelAccount
  } catch (error: any) {
    console.error("Deploy failed with error:", error)
    if (error.response) {
      console.error("Response details:", error.response)
    }
    throw error
  }
  return kernelAccount
}
