import { AztecAddress } from "@aztec/circuits.js";
import { MultisigModuleContract } from "src/backend";
import { getTestAccounts } from "src/utils/testAccounts";

export const getMultisigModule = async (): Promise<MultisigModuleContract> => {
	console.log("getMultisigModule...");

	const storedMultisigModule = localStorage.getItem("multisig_module");
	console.log("storedMultisigModule: ", storedMultisigModule);

	const deployer = (await getTestAccounts())[0];

	if (storedMultisigModule) {
		try {
			const multisigModule = await MultisigModuleContract.at(
				AztecAddress.fromString(storedMultisigModule),
				deployer
			);
			return multisigModule;
		} catch (error) {
			// assuming pxe is gone while local storgae is still here

			localStorage.removeItem("multisig_module");
			const multisigModule = (
				await MultisigModuleContract.deploy(deployer).send().wait()
			).contract;
			localStorage.setItem(
				"multisig_module",
				multisigModule.address.toString()
			);
			return multisigModule;
		}
	} else {
		// If no stored module or error occurred, deploy a new one
		const multisigModule = (
			await MultisigModuleContract.deploy(deployer).send().wait()
		).contract;
		localStorage.setItem("multisig_module", multisigModule.address.toString());
		return multisigModule;
	}
};
