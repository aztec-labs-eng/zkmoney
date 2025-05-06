import { AztecAddress, PXE, Fr, AztecNode } from "@aztec/aztec.js"
import { DevAuthenticator, DevModuleContract, KernelAuthenticatorInterface } from "@obsidion/kernel"
import { AccountStorage, AddressStorage } from "../index"
import { assert } from "ts-essentials"
import { getObsidionDeployer, getPaymentOptions } from "src/utils"
import { KernelAuthenticatorService } from "./interface"

let deploymentInProgress: Promise<AztecAddress | undefined> | null = null

export class DevModeAuthenticatorService implements KernelAuthenticatorService {
  private pxe: PXE
  private node: AztecNode
  private devModuleAddress: AztecAddress | undefined
  private authenticator: DevAuthenticator | undefined
  constructor(pxe: PXE, node: AztecNode) {
    this.pxe = pxe
    this.node = node
  }

  private async getModuleAddress(): Promise<AztecAddress | undefined> {
    if (this.devModuleAddress) {
      return this.devModuleAddress
    }

    const storedAddress = await AddressStorage.getDevModuleAddress()
    if (storedAddress) {
      this.devModuleAddress = storedAddress
      return storedAddress
    }

    // If deployment is already in progress, wait for it instead of starting a new one
    if (deploymentInProgress) {
      console.log("Dev module deployment already in progress, waiting...")
      return deploymentInProgress
    }

    // Start deployment and store the promise globally
    deploymentInProgress = this.deployModule()

    try {
      const moduleAddress = await deploymentInProgress
      if (!moduleAddress) return undefined

      this.devModuleAddress = moduleAddress
      return moduleAddress
    } finally {
      // Clear the global deployment promise when done
      deploymentInProgress = null
    }
  }

  private async deployModule(): Promise<AztecAddress | undefined> {
    console.debug("deployDevModule...")

    const deployer = await getObsidionDeployer(this.pxe, this.node)
    const options = await getPaymentOptions(this.pxe, true)
    console.log("deployer: ", deployer.getAddress().toString())

    try {
      const devModuleAddress = (await DevModuleContract.deploy(deployer).send(options).wait())
        .contract.address

      this.devModuleAddress = devModuleAddress // store in memory
      await AddressStorage.setDevModuleAddress(devModuleAddress.toString()) // store in local storage

      return devModuleAddress
    } catch (error) {
      console.error("Error deploying dev module: ", error)
    }
  }

  public async getAuthenticator(): Promise<DevAuthenticator | undefined> {
    console.log("getDevAuthenticator...: ")

    if (this.authenticator) {
      console.log("authenticator already exists")
      return this.authenticator
    }

    const devModuleAddress = await this.getModuleAddress()
    console.log("devModuleAddress: ", devModuleAddress)
    assert(devModuleAddress, "No dev module address found")

    return new DevAuthenticator(devModuleAddress, Buffer.from([]))
  }

  public clearAuthenticator() {
    this.authenticator = undefined
  }

  public async getSecretKey(): Promise<Fr | undefined> {
    console.log("getSecretKey...")
    const devKey = AccountStorage.getDevKeyForCurrentAccount()
    console.log("devKey: ", devKey)
    if (!devKey) return
    return Fr.fromString(devKey)
  }

  // only used in create flow
  public async createAuthenticator(
    addressIndex: string,
    secretKey: string,
  ): Promise<KernelAuthenticatorInterface | undefined> {
    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    this.authenticator = new DevAuthenticator(devModuleAddress, Buffer.from([]))
    return this.authenticator
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: KernelAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    const devKey = AccountStorage.getDevKeyForCurrentAccount()
    assert(devKey, "No dev key found")

    this.authenticator = new DevAuthenticator(devModuleAddress, Buffer.from([]))
    return {
      authenticator: this.authenticator,
      secretkey: devKey,
    }
  }
}
