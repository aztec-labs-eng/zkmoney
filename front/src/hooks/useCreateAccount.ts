import { useEffect, useState } from "react";
import { pxe } from "../utils/constants";
import {
	deployAndGetKernelAccountWallet,
	getKernelAccountWalletWithKey,
} from "../sdk/kernel";
import { getEcdsaRAuthenticatorContract } from "../sdk/kernel/authenticators/utils";
import { Fr } from "@aztec/aztec.js";
import { useDeployModules } from "./useDeployModules";

// aztec
// help useAccount

export const useCreateAccount = () => {
	const { ecdsaP256Module, getEcdsaP256Module } = useDeployModules();
	console.log("ecdsaP256Module: ", ecdsaP256Module?.address.toString());

	const [isInitializing, setIsInitializing] = useState(false);

	const getAccountContract = async (encryptionKey: Fr, name?: string) => {
		// TODO: should store credential id and pubkey locally
		// use them instead of asking users to authenticate every time

		if (isInitializing) {
			throw new Error("Account initialization is already in progress");
		}

		setIsInitializing(true);

		try {
			let _ecdsaP256Module = ecdsaP256Module;
			if (!_ecdsaP256Module) {
				console.log("EcdsaP256Module not deployed, deploying now...");
				_ecdsaP256Module = await getEcdsaP256Module();
			}

			if (!_ecdsaP256Module) {
				throw new Error("Failed to deploy EcdsaP256Module");
			}

			const ecdsaRAuthenticator = await getEcdsaRAuthenticatorContract(
				_ecdsaP256Module,
				name ?? "test"
			);

			if (!ecdsaRAuthenticator) {
				throw new Error("Failed to create ECDSA authenticator");
			}

			console.log(
				"ecdsaRAuthenticator: ",
				ecdsaRAuthenticator.getAddress().toString()
			);

			const nameToUse = name ?? "test";
			const hexString = Buffer.from(nameToUse).toString("hex");
			// const kernelAccount = await getKernelAccountWalletWithKey(
			// 	pxe,
			// 	encryptionKey,
			// 	ecdsaRAuthenticator,
			// 	Fr.fromString(hexString)
			// );
			const kernelAccount = await deployAndGetKernelAccountWallet(
				pxe,
				encryptionKey,
				ecdsaRAuthenticator
				// Fr.fromString(hexString)
			);

			// await pxe.registerAccount(
			// 	encryptionKey,
			// 	kernelAccount.getCompleteAddress().partialAddress
			// );
			// await pxe.registerContract(
			// 	kernelAccount.getContractInstance(kernelAccount.getAddress()),
			// 	EcdsaRAuthenticatorContract
			// );

			return kernelAccount;
		} catch (error) {
			console.error("Error in getAccountContract:", error);
			throw error;
		} finally {
			setIsInitializing(false);
		}
	};

	const createAccountContract = async (encryptionKey: Fr, name?: string) => {
		if (!ecdsaP256Module) {
			throw new Error("EcdsaP256Module not deployed");
		}

		const ecdsaRAuthenticator = await getEcdsaRAuthenticatorContract(
			ecdsaP256Module,
			name ?? "test"
		);

		if (!ecdsaRAuthenticator) {
			throw new Error("No ecdsa authenticator found");
		}

		console.log(
			"ecdsaRAuthenticator: ",
			ecdsaRAuthenticator.getAddress().toString()
		);

		const kernelAccount = await deployAndGetKernelAccountWallet(
			pxe,
			encryptionKey,
			ecdsaRAuthenticator
		);

		return kernelAccount;
	};

	return {
		getAccountContract,
		createAccountContract,
	};
};
