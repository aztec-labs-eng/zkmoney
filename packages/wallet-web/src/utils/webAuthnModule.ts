import { AztecAddress } from "@aztec/circuits.js";
import { WebauthnModuleContract } from "src/backend/contracts/WebauthnModule";
import { getTestAccounts } from "src/utils/testAccounts";

export const getWebAuthnModule = async (): Promise<WebauthnModuleContract> => {
	console.log("getWebAuthnModule...");

	const storedWebAuthnModule = localStorage.getItem("webauthn_module");
	console.log("storedWebAuthnModule: ", storedWebAuthnModule);

	const deployer = (await getTestAccounts())[0];

	if (storedWebAuthnModule) {
		try {
			const webauthnModule = await WebauthnModuleContract.at(
				AztecAddress.fromString(storedWebAuthnModule),
				deployer
			);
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
		// If no stored module or error occurred, deploy a new one
		const webauthnModule = (
			await WebauthnModuleContract.deploy(deployer).send().wait()
		).contract;
		localStorage.setItem("webauthn_module", webauthnModule.address.toString());
		return webauthnModule;
	}
};
