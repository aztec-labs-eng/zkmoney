import { useEffect, useState } from "react";
import { pxe } from "../utils/constants";
import {
	deployInitialTestAccounts,
	getDeployedTestAccountsWallets,
} from "@aztec/accounts/testing";
import { deployWebauthnModule } from "../sdk/kernel/authenticators/utils";
import { EcdsaP256ModuleContract } from "../sdk/contracts/EcdsaP256Module";
import {
	AztecAddress,
	INITIALIZATION_SLOT_SEPARATOR,
} from "@aztec/circuits.js";
import { WebauthnModuleContract } from "../sdk/contracts/WebauthnModule";

export const useDeployModules = () => {
	// const [ecdsaP256Module, setEcdsaP256Module] =
	// 	useState<EcdsaP256ModuleContract>();
	const [ecdsaP256Module, setEcdsaP256Module] =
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
			// pxe.isContractClassPubliclyRegistered();
			// await deployInitialTestAccounts(pxe);
		};

		deployTestAccounts();
	}, []);

	useEffect(() => {
		const checkStoredEcdsaP256Module = async () => {
			// if (!ecdsaP256Module) {
			// 	const storedEcdsaP256Module = localStorage.getItem("ecdsa_p256_module");
			// 	console.log("storedEcdsaP256Module: ", storedEcdsaP256Module);

			// 	const deployer = (await getDeployedTestAccountsWallets(pxe))[0];
			// 	if (storedEcdsaP256Module) {
			// 		console.log("storedEcdsaP256Module found...");
			// 		const ecdsaP256Module = await EcdsaP256ModuleContract.at(
			// 			AztecAddress.fromString(storedEcdsaP256Module),
			// 			deployer
			// 		);
			// 		setEcdsaP256Module(ecdsaP256Module);
			// 	} else {
			// 		deployModules();
			// 	}
			// }
			const deployer = (await getDeployedTestAccountsWallets(pxe))[0];
			if (!ecdsaP256Module) {
				console.log("storedEcdsaP256Module found...");
				// const ecdsaP256Module = await EcdsaP256ModuleContract.at(
				// 	AztecAddress.fromString(
				// 		"0x2ade6d3be0b096e53265dbd34ea68fff355818e0f691a03c4c0fd9d39cb18832"
				// 	),
				// 	deployer
				// );

				// const webauthnModule = await deployWebauthnModule(deployer);
				// setEcdsaP256Module(webauthnModule);
			}
		};

		checkStoredEcdsaP256Module();
		// TODO: remove it from browser storage for a new sandbox
	}, [ecdsaP256Module]);

	const deployModules = async () => {
		console.log("deployModules...");
		if (ecdsaP256Module) return;

		const deployer = (await getDeployedTestAccountsWallets(pxe))[0];
		console.log("deployer: ", deployer.getAddress().toString());
		const _ecdsaP256Module = await deployWebauthnModule(deployer);
		localStorage.setItem(
			"ecdsa_p256_module",
			_ecdsaP256Module.address.toString()
		);
		setEcdsaP256Module(_ecdsaP256Module);
	};

	const getEcdsaP256Module = async () => {
		console.log("getEcdsaP256Module...");
		const storedEcdsaP256Module = localStorage.getItem("webauthn_module");
		console.log("storedEcdsaP256Module: ", storedEcdsaP256Module);

		const deployer = (await getDeployedTestAccountsWallets(pxe))[0];

		if (storedEcdsaP256Module) {
			try {
				// const _ecdsaP256Module = await EcdsaP256ModuleContract.at(
				// 	AztecAddress.fromString(storedEcdsaP256Module),
				// 	deployer
				// );
				// return _ecdsaP256Module;
				const _ecdsaP256Module = await WebauthnModuleContract.at(
					AztecAddress.fromString(storedEcdsaP256Module),
					deployer
				);
				return _ecdsaP256Module;
			} catch (error) {
				console.error("Error parsing stored module address:", error);
				// If there's an error, we'll fall through to the else block
			}
		} else {
			// If no stored module or error occurred, deploy a new one
			const _ecdsaP256Module = await deployWebauthnModule(deployer);
			localStorage.setItem(
				"webauthn_module",
				_ecdsaP256Module.address.toString()
			);
			return _ecdsaP256Module;
		}
	};

	return {
		ecdsaP256Module,
		getEcdsaP256Module,
	};
};
