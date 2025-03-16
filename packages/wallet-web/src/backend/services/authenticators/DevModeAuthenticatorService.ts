import { AztecAddress, Fr } from "@aztec/circuits.js"
import { PXE } from "@aztec/aztec.js"
import { DevAuthenticator, DevModuleContract, KernelAuthenticatorInterface } from "@obsidion/kernel"
import { AccountStorage, AddressStorage } from "../index"
import { assert } from "ts-essentials"
import { getTestAccount, getPaymentOptions } from "src/utils"
import { KernelAuthenticatorService } from "./interface"

export class DevModeAuthenticatorService implements KernelAuthenticatorService {
  private pxe: PXE
  private devModuleAddress: AztecAddress | undefined
  constructor(pxe: PXE) {
    this.pxe = pxe
  }

  private async getModuleAddress(): Promise<AztecAddress | undefined> {
    if (this.devModuleAddress) {
      return this.devModuleAddress
    }

    const moduleAddress =
      (await AddressStorage.getDevModuleAddress()) || (await this.deployModule())
    if (!moduleAddress) return

    this.devModuleAddress = moduleAddress
    return moduleAddress
  }

  private async deployModule(): Promise<AztecAddress | undefined> {
    console.debug("deployDevModule...")

    const deployer = await getTestAccount(this.pxe)
    const options = await getPaymentOptions(this.pxe)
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

    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    return new DevAuthenticator(devModuleAddress, Buffer.from([]))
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

    return new DevAuthenticator(devModuleAddress, Buffer.from([]))
  }

  /// only used in import flow
  public async recoverAuthenticator(): Promise<
    { authenticator: KernelAuthenticatorInterface; secretkey?: string } | undefined
  > {
    const devModuleAddress = await this.getModuleAddress()
    assert(devModuleAddress, "No dev module address found")

    const devKey = AccountStorage.getDevKeyForCurrentAccount()
    assert(devKey, "No dev key found")

    return {
      authenticator: new DevAuthenticator(devModuleAddress, Buffer.from([])),
      secretkey: devKey,
    }
  }
}
