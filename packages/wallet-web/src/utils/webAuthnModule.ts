import { PXE } from "@aztec/circuit-types";
import { AztecAddress } from "@aztec/circuits.js";
import { WebauthnModuleContract } from "src/backend/contracts/WebauthnModule";
import { getTestAccounts } from "src/utils/testAccounts";

// export const getWebAuthnModuleAddressFromLocalStorage = () => {
// 	const storedWebAuthnModule = localStorage.getItem("webauthn_module");
// 	return storedWebAuthnModule ? storedWebAuthnModule : undefined;
// };

export const getWebAuthnModule = async (
  pxe: PXE,
  sync?: boolean
): Promise<WebauthnModuleContract | undefined> => {
  console.debug("getWebAuthnModule...");

  const storedWebAuthnModule = localStorage.getItem("webauthn_module");
  console.debug("storedWebAuthnModule: ", storedWebAuthnModule);

  const deployer = (await getTestAccounts(pxe))[0];
  console.debug("deployer: ", await deployer.getPXEInfo());

  if (storedWebAuthnModule) {
    try {
      const webauthnModule = await WebauthnModuleContract.at(
        AztecAddress.fromString(storedWebAuthnModule),
        deployer
      );
      console.debug("webauthnModule initalized: ", webauthnModule);
      return webauthnModule;
    } catch (error) {
      // assuming pxe is gone while local storgae is still here

      localStorage.removeItem("webauthn_module");
      const webauthnModule = (
        await WebauthnModuleContract.deploy(deployer).send().wait()
      ).contract;
      localStorage.setItem(
        "webauthn_module",
        webauthnModule.address.toString()
      );
      return webauthnModule;
    }
  } else {
    console.log("sync: ", sync);
    if (sync) return undefined;
    console.debug("deploying new webauthn module...");
    // If no stored module or error occurred, deploy a new one
    console.debug("deployer: ", deployer.getAddress().toString());
    const webAuthnModule = WebauthnModuleContract.deploy(deployer).send();
    console.log("a");
    const webauthnModule = (await webAuthnModule.wait()).contract;
    console.debug(
      "webauthnModule deployed: ",
      webauthnModule.address.toString()
    );
    localStorage.setItem("webauthn_module", webauthnModule.address.toString());
    return webauthnModule;
  }
};

export const createWebAuthnModule = async (pxe: PXE) => {
  const deployer = (await getTestAccounts(pxe))[0];
  const webauthnModule = (
    await WebauthnModuleContract.deploy(deployer).send().wait()
  ).contract;
};
