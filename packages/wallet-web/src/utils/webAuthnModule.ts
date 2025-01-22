import { PXE } from "@aztec/circuit-types"
import { AztecAddress } from "@aztec/circuits.js"
import { WebauthnModuleContract } from "src/backend/contracts/WebauthnModule"
import { getTestAccounts } from "src/utils/testAccounts"
import { getWebauthnModuleAddress, isProd } from "src/utils/getContractAddresses"

// This method is only used in test with local sandbox env
// In prod, e.g. devnet/testnet, address is hardcoded or fetched from our server.
const key = "webauthn_module"

export const getWebAuthnModule = async (
  pxe: PXE,
  sync?: boolean,
): Promise<WebauthnModuleContract | undefined> => {
  console.debug("getWebAuthnModule...")

  const storedWebAuthnModule = localStorage.getItem(key)
  console.debug("storedWebAuthnModule: ", storedWebAuthnModule)

  const deployer = (await getTestAccounts(pxe))[0]

  if (storedWebAuthnModule) {
    try {
      const webauthnModule = await WebauthnModuleContract.at(
        AztecAddress.fromString(storedWebAuthnModule),
        deployer,
      )
      console.debug("webauthnModule initalized: ", webauthnModule)
      return webauthnModule
    } catch (error) {
      // assuming pxe is gone while local storgae is still here

      localStorage.removeItem(key)
      const webauthnModule = (await WebauthnModuleContract.deploy(deployer).send().wait()).contract
      localStorage.setItem(key, webauthnModule.address.toString())
      return webauthnModule
    }
  } else {
    console.log("sync: ", sync)
    if (sync) return undefined

    if (isProd()) {
      // Fetch the address from the server
      const address = await getWebauthnModuleAddress()
      console.log("address: ", address)

      if (address) {
        const webauthnModule = await WebauthnModuleContract.at(
          AztecAddress.fromString(address),
          deployer,
        )
        localStorage.setItem(key, webauthnModule.address.toString())
        return webauthnModule
      } else {
        console.error("Error: Address not found in server response.")
      }
    } else {
      console.debug("deploying new webauthn module...")
      const webAuthnModule = WebauthnModuleContract.deploy(deployer).send()
      const webauthnModule = (await webAuthnModule.wait()).contract
      console.debug("webauthnModule deployed: ", webauthnModule.address.toString())
      localStorage.setItem(key, webauthnModule.address.toString())
      return webauthnModule
    }
  }
}
