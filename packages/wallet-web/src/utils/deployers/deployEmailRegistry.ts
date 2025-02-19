import {
  AccountWalletWithSecretKey,
  Fr,
  PXE,
  createLogger,
  deriveKeys,
  Logger,
  FeeJuicePaymentMethod,
  SendMethodOptions,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/circuits.js"
import { EmailRegistryContract } from "@obsidion/kernel"
import { getTestAccounts } from "../testAccounts"
import { PublicKeyRegistry } from "../zklogin/PublicKeyRegistry"
import { sendEmptyTxs } from "@obsidion/kernel/dist/src/kernel/utils/helper.js"
import { AddressGetter } from "../AddressGetter"

const STORAGE_KEY_PREFIX = "obsidion_wallet_"

const storageKey = {
  emailRegistry: `${STORAGE_KEY_PREFIX}email_registry`,
}

export class EmailRegistryDeployer {
  private pxe: PXE
  private logger: Logger
  private emailRegistry: EmailRegistryContract | null = null

  constructor(pxe: PXE) {
    this.pxe = pxe
    this.logger = createLogger("EmailRegistry")
  }

  async deployAndInitialize() {
    this.logger.info("Starting email registry deployment...")
    const deployer = (await getTestAccounts(this.pxe))[0]
    this.logger.info("Got deployer account:", await deployer.getPXEInfo())

    // Deploy new email registry contract
    this.logger.info("Deploying new email registry contract...")
    let emailRegistrySecretKey = Fr.random()
    let emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys

    // Set up fee payment for deployment
    const fpcAddress = new AddressGetter().getFpcAddress()
    if (!fpcAddress) {
      throw new Error("FPC address not found")
    }

    const fees = await this.pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })

    const paymentMethod = new FeeJuicePaymentMethod(fpcAddress)
    const options: SendMethodOptions = {
      fee: { gasSettings, paymentMethod },
    }

    const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
      emailRegistryPublicKeys,
      deployer,
      deployer.getAddress(),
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

    // Get both keys' kids
    const firstKey = keys[0]
    const secondKey = keys[1]
    this.logger.info(`Using keys with kids: ${firstKey.kid}, ${secondKey.kid}`)

    // Get both public keys
    const firstPublicKey = await publicKeyRegistry.getPublicKeyByKid(firstKey.kid)
    const secondPublicKey = await publicKeyRegistry.getPublicKeyByKid(secondKey.kid)
    this.logger.info("Found public keys:", { first: firstPublicKey, second: secondPublicKey })

    // Create array with both hashes
    const hashFields = [Fr.fromString(firstPublicKey.hash), Fr.fromString(secondPublicKey.hash)]

    // Update the contract with both key hashes
    this.logger.info("Updating contract with key hashes:", hashFields)
    const tx = await this.emailRegistry
      .withWallet(deployer)
      .methods.update_google_public_key_hashs({ hash: hashFields })
      .send(options)
    await tx.wait()
    this.logger.info("Successfully updated contract with key hashes")

    localStorage.setItem(storageKey.emailRegistry, this.emailRegistry.address.toString())

    //send two dummy transactions to update the shared mutable
    await sendEmptyTxs(deployer, 2)

    return {
      emailRegistryAddress: this.emailRegistry.address.toString(),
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
