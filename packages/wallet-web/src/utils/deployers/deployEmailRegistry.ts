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
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010"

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

    try {
      // Call backend API to deploy contract
      const response = await fetch(`${BACKEND_URL}/api/email-registry/deploy`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
      })

      if (!response.ok) {
        const error = await response.json()
        throw new Error(`Deployment failed: ${error.error || "Unknown error"}`)
      }

      const { contractAddress } = await response.json()
      this.logger.info("Successfully deployed email registry at:", contractAddress)

      // Store the address
      localStorage.setItem(storageKey.emailRegistry, contractAddress)

      // Create contract instance
      const deployer = (await getTestAccounts(this.pxe))[0]
      this.emailRegistry = await EmailRegistryContract.at(contractAddress, deployer)

      return {
        emailRegistryAddress: contractAddress,
        emailRegistry: this.emailRegistry,
      }
    } catch (error) {
      this.logger.error("Failed to deploy email registry:", error)
      throw error
    }
  }

  async getEmailRegistry() {
    if (this.emailRegistry) {
      return this.emailRegistry
    }

    try {
      // Try to get the contract address from the backend
      const response = await fetch(`${BACKEND_URL}/api/email-registry/address`)

      if (!response.ok) {
        throw new Error("Failed to get contract address")
      }

      const { address } = await response.json()
      if (!address) {
        throw new Error("Contract not deployed")
      }

      // Store the address in localStorage
      localStorage.setItem(storageKey.emailRegistry, address)
      this.logger.info("Stored email registry address in localStorage:", address)

      // Create contract instance
      const deployer = (await getTestAccounts(this.pxe))[0]
      this.emailRegistry = await EmailRegistryContract.at(address, deployer)
      return this.emailRegistry
    } catch (error) {
      this.logger.error("Failed to get email registry:", error)
      throw error
    }
  }
}

export async function createEmailRegistryDeployer(pxe: PXE) {
  return new EmailRegistryDeployer(pxe)
}
