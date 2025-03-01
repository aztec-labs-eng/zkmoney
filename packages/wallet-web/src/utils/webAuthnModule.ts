import { PXE } from "@aztec/circuit-types"
import { AddressStorage, NetworkStorage, WebauthnModuleContract } from "src/backend"
import { getTestAccounts } from "src/utils/testAccounts"
import { getPaymentOptions } from "./paymentOptions"
import { AztecAddress } from "@aztec/circuits.js"

// This method is only used in test with local sandbox env
// In prod, e.g. devnet/testnet, address is hardcoded or fetched from our server.

export const getWebAuthnModule = async (
  pxe: PXE,
  sync?: boolean,
): Promise<WebauthnModuleContract | undefined> => {
  console.debug("getWebAuthnModule...")

  const webauthnModuleAddress = await AddressStorage.getWebAuthnModuleAddress()

  const deployer = (await getTestAccounts(pxe))[0]

  if (webauthnModuleAddress) {
    try {
      const webauthnModule = await WebauthnModuleContract.at(webauthnModuleAddress, deployer)
      const ret = await webauthnModule.methods
        .view_public_keys(
          AztecAddress.fromString(
            "0x02b49afec3460df435ddc8de263b456edf0c99683e13057778f8986ca7a4531c",
          ),
        )
        .simulate()
      console.log("ret: ", ret)
      return webauthnModule
    } catch (error) {
      console.error("Error fetching webauthn module: ", error)
      if (!NetworkStorage.isProd()) {
        AddressStorage.setWebAuthnModuleAddress("")
      }
    }
  } else {
    if (sync) return undefined
    const options = await getPaymentOptions(pxe)
    try {
      const webauthnModule = (await WebauthnModuleContract.deploy(deployer).send(options).wait())
        .contract

      if (!NetworkStorage.isProd()) {
        AddressStorage.setWebAuthnModuleAddress(webauthnModule.address.toString())
      }
      return webauthnModule
    } catch (error) {
      console.error("Error deploying webauthn module: ", error)
    }
  }
}
