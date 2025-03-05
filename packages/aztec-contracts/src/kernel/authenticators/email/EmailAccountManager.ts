import { AccountManager, PXE, Fr, AccountContract } from "@aztec/aztec.js"
import { FunctionArtifact } from "@aztec/foundation/abi"
import { KernelEmailWithConstructorClass } from "./KernelEmailWithConstructorClass.js"
import { EmailAuthenticatorInterface } from "./interfaces.js"
import { JwtInput } from "../../../email/emailRegistrytest.js"
import { AztecAddress } from "@aztec/aztec.js"

/**
 * Creates an account manager that uses the email constructor for deployment
 * @param pxe The PXE instance
 * @param secretKey The secret key for the account
 * @param authWitnessProvider The email authenticator interface
 * @param salt The salt for address derivation
 * @param emailRegistryAddress The address of the email registry contract
 * @param jwt The JWT input for email verification
 * @param constructorName The name of the constructor to use (defaults to "constructor_email")
 * @returns An AccountManager configured to use the email constructor
 */
export async function createEmailAccountManager(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: EmailAuthenticatorInterface,
  salt: Fr,
  emailRegistryAddress: AztecAddress,
  jwt: JwtInput,
  constructorName: string = "constructor_email",
) {
  // Create a custom contract class that uses the email constructor
  const emailContractClass = new KernelEmailWithConstructorClass(
    authWitnessProvider,
    emailRegistryAddress,
    jwt,
    constructorName,
  )

  // Create the account manager with our custom contract class
  const accountManager = await AccountManager.create(pxe, secretKey, emailContractClass, salt)

  return accountManager
}
