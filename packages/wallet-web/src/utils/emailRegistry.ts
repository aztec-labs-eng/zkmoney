import { AccountWallet, NoFeePaymentMethod, SendMethodOptions } from "@aztec/aztec.js"
import { KernelAccountWalletWithKey } from "src/backend"
import { PXE } from "@aztec/circuit-types"
import { AztecAddress, deriveKeys, Fr, GasSettings } from "@aztec/circuits.js"
import { EmailRegistryContract } from "src/backend/contracts/EmailRegistry"
import { getTestAccounts } from "src/utils/testAccounts"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { Fieldable } from "@aztec/foundation/serialize"

export const getEmailRegistry = async (
  pxe: PXE,
  sync?: boolean,
): Promise<EmailRegistryContract | undefined> => {
  const storedEmailRegistry = localStorage.getItem("email_registry")
  console.debug("storedEmailRegistry: ", storedEmailRegistry)

  const deployer = (await getTestAccounts(pxe))[0]
  console.debug("deployer: ", await deployer.getPXEInfo())

  if (storedEmailRegistry) {
    try {
      const emailRegistry = await EmailRegistryContract.at(
        AztecAddress.fromString(storedEmailRegistry),
        deployer,
      )
      console.debug("emailRegistry initalized: ", emailRegistry)
      return emailRegistry
    } catch (error) {
      //assuming pxe is gone while local storgae is still here
      localStorage.removeItem("email_registry")
      let emailRegistrySecretKey = Fr.random()
      let emailRegistryPublicKeys = deriveKeys(emailRegistrySecretKey).publicKeys
      const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
        emailRegistryPublicKeys,
        deployer,
        deployer.getAddress(),
      )
      const emailRegistry = await emailRegistryDeployment.send().deployed()
      console.log("deployed email registry")

      localStorage.setItem("email_registry", emailRegistry.address.toString())
      return emailRegistry
    }
  } else {
    console.log("sync: ", sync)
    if (sync) return undefined
    console.debug("deploying new email registry...")
    console.debug("deployer: ", deployer.getAddress().toString())

    let emailRegistrySecretKey = Fr.random()
    let emailRegistryPublicKeys = deriveKeys(emailRegistrySecretKey).publicKeys
    const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
      emailRegistryPublicKeys,
      deployer,
      deployer.getAddress(),
    )

    const emailRegistry = await emailRegistryDeployment.send().deployed()
    console.log("deployed email registry")

    localStorage.setItem("email_registry", emailRegistry.address.toString())
    return emailRegistry
  }
}

//this will be the call that the user makes to register their email.
//maybe on the page there should be a permission check to make sure that the user
//wants to register their email.
//should this be a class?
//or can it be a big function,
//we shall see for the demo.
//can make the type for the credentialResponse.

//using the aztec posiedon for now.
//acc not sure how the pop up happens.

export const registerEmail = async (
  emailRegistry: EmailRegistryContract,
  account: KernelAccountWalletWithKey | AccountWallet,
  decodedCredential: any,
) => {
  const storedEmailRegistry = localStorage.getItem("email_registry")
  if (!storedEmailRegistry) return

  const email = decodedCredential.email
  const emailField: Fieldable[] = Array.from(Buffer.from(email))
  const emailHash = poseidon2Hash(emailField)

  const nonce = Fr.random()

  const sendOptions: SendMethodOptions = {
    fee: {
      gasSettings: GasSettings.default({
        maxFeesPerGas: await account.getCurrentBaseFees(),
      }),
    },
    nonce: nonce,
    cancellable: true,
  }

  const call = emailRegistry.withWallet(account).methods.add_email(emailHash)
  //const gasLimit = await call.estimateGas(sendOptions)
  const tx = call.send({ ...sendOptions })
  const txHash = await tx.getTxHash()

  // Return the request for the user to sign
  return {
    txHash,
  }
}
