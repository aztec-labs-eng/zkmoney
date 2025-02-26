import {
  AccountWalletWithSecretKey,
  Fr,
  PXE,
  createLogger,
  deriveKeys,
  Logger,
  FeeJuicePaymentMethod,
  SendMethodOptions,
  NoFeePaymentMethod,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/circuits.js"
import { EmailRegistryContract } from "../artifacts/EmailRegistry.js"
import { PublicKeyRegistry } from "./PublicKeyRegistrytest.js"
import { sendEmptyTxs } from "../kernel/utils/helper.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { Base64, Bytes, Hash } from "ox"
import { bnToLimbStrArray, bnToRedcLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import { getPublicKeyHash } from "./PublicKeyRegistrytest.js"

export class EmailRegistryDeployer {
  private pxe: PXE
  private logger: Logger
  private emailRegistry: EmailRegistryContract | null = null

  constructor(pxe: PXE) {
    this.pxe = pxe
    this.logger = createLogger("EmailRegistry")
  }

  async getTestAccounts() {
    const accs = await getDeployedTestAccountsWallets(this.pxe)
    return accs
  }

  async deployAndInitialize() {
    this.logger.info("Starting email registry deployment...")
    const deployer = (await this.getTestAccounts())[0]
    this.logger.info("Got deployer account:", await deployer!.getPXEInfo())

    // Deploy new email registry contract
    this.logger.info("Deploying new email registry contract...")
    let emailRegistrySecretKey = Fr.random()
    let emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys

    // Set up fee payment for deployment
    // const fpcAddress = new AddressGetter().getFpcAddress()
    // if (!fpcAddress) {
    //   throw new Error("FPC address not found")
    // }

    const fees = await this.pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })

    // const paymentMethod = new FeeJuicePaymentMethod(fpcAddress)
    //for testing
    const paymentMethod = new NoFeePaymentMethod()
    const options: SendMethodOptions = {
      fee: { gasSettings, paymentMethod },
    }

    const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
      emailRegistryPublicKeys,
      deployer!,
      deployer!.getAddress(),
    )

    this.emailRegistry = await emailRegistryDeployment.send(options).deployed()
    this.logger.info(
      "Successfully deployed new email registry at:",
      this.emailRegistry.address.toString(),
    )

    //initialise the public key registry and update contract with Google's keys
    const publicKeyRegistry = new PublicKeyRegistry()
    this.logger.info("Fetching Google public keys...")

    // Get all keys from Google's endpoint
    const response = await fetch("https://www.googleapis.com/oauth2/v3/certs")
    const { keys } = await response.json()
    this.logger.info("Found Google keys:", keys)

    // Process both keys
    const firstKey = keys[0]
    const secondKey = keys[1]
    this.logger.info(
      `Processing keys with n values: ${firstKey.n.substring(0, 20)}..., ${secondKey.n.substring(
        0,
        20,
      )}...`,
    )

    // Get jwk_ids for both keys
    const first_jwk_id = await publicKeyRegistry.deriveJwkId(
      Base64.toBytes(firstKey.n),
      Base64.toBytes(firstKey.e),
    )
    const second_jwk_id = await publicKeyRegistry.deriveJwkId(
      Base64.toBytes(secondKey.n),
      Base64.toBytes(secondKey.e),
    )

    this.logger.info("Derived jwk_ids:", { first_jwk_id, second_jwk_id })

    // Create array with both hashes
    const hashFields = [Fr.fromString(first_jwk_id), Fr.fromString(second_jwk_id)]

    // Update the contract with both key hashes
    this.logger.info("Updating contract with key hashes:", hashFields)
    const tx = await this.emailRegistry
      .withWallet(deployer!)
      .methods.add_jwk(Fr.fromString(first_jwk_id))
      .send(options)
    await tx.wait()
    this.logger.info(`added first key to contract: ${first_jwk_id}`)
    this.logger.info("Successfully updated contract with key hashes")

    //add the second key to the contract
    const tx2 = await this.emailRegistry
      .withWallet(deployer!)
      .methods.add_jwk(Fr.fromString(second_jwk_id))
      .send(options)
    await tx2.wait()
    this.logger.info(`added second key to contract: ${second_jwk_id}`)

    //send two dummy transactions to update the shared mutable
    await sendEmptyTxs(deployer!, 2)

    return {
      emailRegistryAddress: this.emailRegistry.address,
      emailRegistry: this.emailRegistry,
    }
  }

  getEmailRegistry() {
    if (!this.emailRegistry) {
      throw new Error("Email registry not initialized")
    }
    return this.emailRegistry
  }
}

export async function createEmailRegistryDeployer(pxe: PXE) {
  return new EmailRegistryDeployer(pxe)
}
