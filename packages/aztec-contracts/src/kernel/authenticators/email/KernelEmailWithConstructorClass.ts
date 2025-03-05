import { AztecAddress, Fr, DeployMethod, Wallet, PublicKeys } from "@aztec/aztec.js"
import { KernelEmailContractClass } from "./KernelEmailContractClass.js"
import { EmailAuthenticatorInterface } from "./interfaces.js"
import { JwtInput } from "../../../email/emailRegistrytest.js"
import { KernelAccountWithEmailContractArtifact } from "../../../artifacts/KernelAccountWithEmail.js"

/**
 * Extension of KernelEmailContractClass that allows specifying a custom constructor name
 * This is particularly useful for using constructor_email instead of the default constructor
 */
export class KernelEmailWithConstructorClass extends KernelEmailContractClass {
  private readonly constructorName: string

  /**
   * Create a new KernelEmailWithConstructorClass
   * @param authWitnessProvider The email authenticator interface
   * @param emailRegistryAddress The address of the email registry contract
   * @param jwt The JWT input for email verification
   * @param constructorName The name of the constructor to use (defaults to "constructor_email")
   */
  constructor(
    authWitnessProvider: EmailAuthenticatorInterface,
    emailRegistryAddress?: AztecAddress,
    jwt?: JwtInput,
    constructorName: string = "constructor_email",
  ) {
    super(authWitnessProvider, emailRegistryAddress, jwt)
    this.constructorName = constructorName
  }

  /**
   * Get the constructor name to use for deployment
   * @returns The constructor name
   */
  getConstructorName(): string {
    return this.constructorName
  }

  /**
   * Override to ensure we use the correct constructor
   * This maintains the same return type as the parent class
   */
  override async getDeploymentArgs(): Promise<any[] | undefined> {
    // Get the base deployment args from the parent class
    const args = await super.getDeploymentArgs()
    return args
  }

  /**
   * Define the getDeployMethod to use our custom constructor name
   * This is the key method that AccountManager uses for deployment
   */
  async getDeployMethod(publicKeys: PublicKeys, wallet: Wallet): Promise<DeployMethod<any>> {
    // Get deployment args - await the promise
    const args = await this.getDeploymentArgs()

    // Make sure args is an array
    const deployArgs = args || []

    // Create a deploy method with our custom constructor name
    return new DeployMethod(
      publicKeys,
      wallet,
      KernelAccountWithEmailContractArtifact,
      async (address, wallet) => {
        // This is just a placeholder, AccountManager will handle the actual contract creation
        return {} as any
      },
      deployArgs,
      this.constructorName, // Use our custom constructor name
    )
  }
}
