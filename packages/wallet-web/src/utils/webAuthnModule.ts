import { PXE } from "@aztec/circuit-types"
import { WebauthnModuleContract } from "src/backend"
import { getTestAccounts } from "src/utils/testAccounts"
import { getPaymentOptions } from "./paymentOptions"
import { AddressGetter } from "./AddressGetter"

// This method is only used in test with local sandbox env
// In prod, e.g. devnet/testnet, address is hardcoded or fetched from our server.
const key = "webauthn_module"

export const getWebAuthnModule = async (
  pxe: PXE,
  sync?: boolean,
): Promise<WebauthnModuleContract | undefined> => {
  console.debug("getWebAuthnModule...")

  const addressGetter = new AddressGetter()
  const webauthnModuleAddress = addressGetter.getWebAuthnModuleAddress()

  const deployer = (await getTestAccounts(pxe))[0]

  if (webauthnModuleAddress) {
    try {
      return await WebauthnModuleContract.at(webauthnModuleAddress, deployer)
    } catch (error) {
      console.error("Error fetching webauthn module: ", error)
      if (!addressGetter.getIsProd()) {
        localStorage.removeItem(key)
      }
    }
  } else {
    if (sync) return undefined
    const options = await getPaymentOptions(pxe)
    try {
      const webauthnModule = (await WebauthnModuleContract.deploy(deployer).send(options).wait())
        .contract

      if (!addressGetter.getIsProd()) {
        localStorage.setItem(key, webauthnModule.address.toString())
      }
      return webauthnModule
    } catch (error) {
      console.error("Error deploying webauthn module: ", error)
    }
  }
}
