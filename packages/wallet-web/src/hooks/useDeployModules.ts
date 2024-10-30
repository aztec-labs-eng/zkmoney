import { useEffect, useState } from "react";
import { pxe } from "../utils/constants";
import {
	deployInitialTestAccounts,
	getDeployedTestAccountsWallets,
} from "@aztec/accounts/testing";
import { deployWebauthnModule } from "../sdk/kernel/authenticators/utils";
import {
	AztecAddress,
	INITIALIZATION_SLOT_SEPARATOR,
} from "@aztec/circuits.js";
import { WebauthnModuleContract } from "../sdk/contracts/WebauthnModule";

export const useDeployModules = () => {
	const [webAuthnModule, setWebAuthnModule] =
		useState<WebauthnModuleContract>();

	useEffect(() => {
		const deployTestAccounts = async () => {
			// TODO: figure out a way to know if its deployed or not
			const accs = await getDeployedTestAccountsWallets(pxe);
			console.log("accs: ", accs);
			const isDeployed = await pxe.isContractInitialized(accs[0].getAddress());
			console.log("isDeployed: ", isDeployed);
			if (!isDeployed) {
				await deployInitialTestAccounts(pxe);
			}
		};

		deployTestAccounts();
	}, []);

	const getWebAuthnModule = async () => {
		console.log("getWebAuthnModule...");
		const storedWebAuthnModule = localStorage.getItem("webauthn_module");
		console.log("storedWebAuthnModule: ", storedWebAuthnModule);

		const deployer = (await getDeployedTestAccountsWallets(pxe))[0];

		if (storedWebAuthnModule) {
			try {
				const _webAuthnModule = await WebauthnModuleContract.at(
					AztecAddress.fromString(storedWebAuthnModule),
					deployer
				);
				return _webAuthnModule;
			} catch (error) {
				console.error("Error parsing stored module address:", error);
				// If there's an error, we'll fall through to the else block
			}
		} else {
			// If no stored module or error occurred, deploy a new one
			const _webAuthnModule = await deployWebauthnModule(deployer);
			localStorage.setItem(
				"webauthn_module",
				_webAuthnModule.address.toString()
			);
			return _webAuthnModule;
		}
	};

	return {
		webAuthnModule,
		getWebAuthnModule,
	};
};
