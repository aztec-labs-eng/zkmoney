import { PXE } from "@aztec/circuit-types"
import { AztecAddress } from "@aztec/circuits.js"
import { SessionKeyModuleContract } from "src/backend"
import { getTestAccounts } from "src/utils/testAccounts"

export const getSessionKeyModule = async (
  pxe: PXE,
  sync?: boolean,
): Promise<SessionKeyModuleContract | undefined> => {
  console.debug("getSessionKeyModule...")

  const storedSessionKeyModule = localStorage.getItem("session_key_module")
  console.debug("storedSessionKeyModule: ", storedSessionKeyModule)

  const deployer = (await getTestAccounts(pxe))[0]
  console.debug("deployer: ", await deployer.getPXEInfo())

  if (storedSessionKeyModule) {
    try {
      const sessionKeyModule = await SessionKeyModuleContract.at(
        AztecAddress.fromString(storedSessionKeyModule),
        deployer,
      )
      console.debug("sessionKeyModule initalized: ", sessionKeyModule)
      return sessionKeyModule
    } catch (error) {
      // assuming pxe is gone while local storgae is still here

      localStorage.removeItem("webauthn_module")
      const sessionKeyModule = (await SessionKeyModuleContract.deploy(deployer).send().wait())
        .contract
      localStorage.setItem("session_key_module", sessionKeyModule.address.toString())
      return sessionKeyModule
    }
  } else {
    console.log("sync: ", sync)
    if (sync) return undefined
    console.debug("deploying new sessionkey module...")
    // If no stored module or error occurred, deploy a new one
    console.debug("deployer: ", deployer.getAddress().toString())
    const sessionKeyModule = (await SessionKeyModuleContract.deploy(deployer).send().wait())
      .contract
    console.debug("sessionKeyModule deployed: ", sessionKeyModule.address.toString())
    localStorage.setItem("session_key_module", sessionKeyModule.address.toString())
    return sessionKeyModule
  }
}
