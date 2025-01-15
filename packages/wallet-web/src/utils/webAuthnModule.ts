import { PXE } from "@aztec/circuit-types"
import { AztecAddress } from "@aztec/circuits.js"
import { WebauthnModuleContract } from "src/backend/contracts/WebauthnModule"
import { getTestAccounts } from "src/utils/testAccounts"

// This method is only used in test with local sandbox env
// In prod, e.g. devnet/testnet, address is hardcoded or fetched from our server.

export const getWebAuthnModule = async (
  pxe: PXE,
  sync?: boolean,
): Promise<WebauthnModuleContract | undefined> => {
  console.debug("getWebAuthnModule...")

  const storedWebAuthnModule = localStorage.getItem("webauthn_module")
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

      localStorage.removeItem("webauthn_module")
      const webauthnModule = (await WebauthnModuleContract.deploy(deployer).send().wait()).contract
      localStorage.setItem("webauthn_module", webauthnModule.address.toString())
      return webauthnModule
    }
  } else {
    console.log("sync: ", sync)
    if (sync) return undefined

    const isProd = import.meta.env.VITE_ENV === "production"
    if (isProd) {
      const SERVER_URL = "https://pxe.obsidion.xyz/webauthn-module-address"
      try {
        console.log(`Fetching WebauthnModule address from ${SERVER_URL}...`)

        // Fetch the address from the server
        const response = await fetch(SERVER_URL)

        if (!response.ok) {
          throw new Error(`Server responded with status: ${response.status}`)
        }

        const data = (await response.json()) as { address: string }
        console.debug("data: ", data)

        // Log the address
        if (data.address) {
          console.log("WebauthnModule address:", data.address)
          const webauthnModule = await WebauthnModuleContract.at(
            AztecAddress.fromString(data.address),
            deployer,
          )
          localStorage.setItem("webauthn_module", webauthnModule.address.toString())
          return webauthnModule
        } else {
          console.error("Error: Address not found in server response.")
        }
      } catch (error: any) {
        console.error("Error fetching address:", error.message)
      }
    } else {
      console.debug("deploying new webauthn module...")
      const webAuthnModule = WebauthnModuleContract.deploy(deployer).send()
      const webauthnModule = (await webAuthnModule.wait()).contract
      console.debug("webauthnModule deployed: ", webauthnModule.address.toString())
      localStorage.setItem("webauthn_module", webauthnModule.address.toString())
      return webauthnModule
    }
  }
}
