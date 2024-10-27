import { useEffect, useState } from "react";
import { pxe } from "../utils/constants";
import {
	deployAndGetKernelAccountWallet,
	getKernelAccountWalletWithKey,
} from "../sdk/kernel";
import {
	createEcdsaRAuthenticatorContract,
	getEcdsaRAuthenticatorContract,
} from "../sdk/kernel/authenticators/utils";
import { Fr } from "@aztec/aztec.js";
import { useDeployModules } from "./useDeployModules";
import { SIGN_KEY_TYPE } from "../backend/account";
import { ENC_KEY_TYPE } from "../backend/account";
import { AccountStorage } from "../backend/account";

// aztec
// help useAccount

export const useCreateAccount = () => {
	const { ecdsaP256Module, getEcdsaP256Module } = useDeployModules();
	console.log("ecdsaP256Module: ", ecdsaP256Module?.address.toString());

	const [isInitializing, setIsInitializing] = useState(false);

	const getAccountContract = async (encryptionKey: Fr) => {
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

			const accountStorage = new AccountStorage();
			const ecdsaRAuthenticator = await getEcdsaRAuthenticatorContract(
				_ecdsaP256Module,
				accountStorage
			);

			if (!ecdsaRAuthenticator) {
				throw new Error("Failed to create ECDSA authenticator");
			}

			console.log(
				"ecdsaRAuthenticator: ",
				ecdsaRAuthenticator.getAddress().toString()
			);

			const kernelAccount = await getKernelAccountWalletWithKey(
				pxe,
				encryptionKey,
				ecdsaRAuthenticator,
				0
			);

			return kernelAccount;
		} catch (error) {
			console.error("Error in getAccountContract:", error);
			throw error;
		} finally {
			setIsInitializing(false);
		}
	};

	const createAccountContract = async (encryptionKey: Fr) => {
		let _ecdsaP256Module = ecdsaP256Module;
		if (!_ecdsaP256Module) {
			console.log("EcdsaP256Module not deployed, deploying now...");
			_ecdsaP256Module = await getEcdsaP256Module();
		}

		if (!_ecdsaP256Module) {
			throw new Error("Failed to deploy EcdsaP256Module");
		}

		const accountStorage = new AccountStorage();
		const ecdsaRAuthenticator = await createEcdsaRAuthenticatorContract(
			_ecdsaP256Module,
			accountStorage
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
			ecdsaRAuthenticator,
			0
		);

		accountStorage.addAccount({
			address: kernelAccount.getCompleteAddress().toString(),
			encKeyConfig: {
				type: ENC_KEY_TYPE.manual,
				manualKey: "0",
				web3authKey: "",
			},
			signKeyConfig: {
				type: SIGN_KEY_TYPE.webAuthn,
				webauthnData: {
					userId: ecdsaRAuthenticator.getUserId(),
					pubkey: ecdsaRAuthenticator.getPubkey().toString("hex"),
				},
				ecdsaKey: "",
				schnorrKey: "",
			},
		});

		return kernelAccount;
	};

	return {
		getAccountContract,
		createAccountContract,
	};
};
