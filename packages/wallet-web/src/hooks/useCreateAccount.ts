import { useEffect, useState } from "react";
import { pxe } from "../utils/constants";
import {
	deployAndGetKernelAccountWallet,
	getKernelAccountWalletWithKey,
} from "../sdk/kernel";
import {
	createWebAuthnAuthenticator,
	getWebAuthnAuthenticator,
} from "../sdk/kernel/authenticators/utils";
import { Fr } from "@aztec/aztec.js";
import { useDeployModules } from "./useDeployModules";
import { SIGN_KEY_TYPE } from "../backend/account";
import { ENC_KEY_TYPE } from "../backend/account";
import { AccountStorage } from "../backend/account";

// aztec
// help useAccount

export const useCreateAccount = () => {
	const { webAuthnModule, getWebAuthnModule } = useDeployModules();
	console.log("webAuthnModule: ", webAuthnModule?.address.toString());

	const [isInitializing, setIsInitializing] = useState(false);

	const getAccountContract = async (encryptionKey: Fr) => {
		console.log("getAccountContract...");
		// TODO: should store credential id and pubkey locally
		// use them instead of asking users to authenticate every time

		if (isInitializing) {
			throw new Error("Account initialization is already in progress");
		}

		setIsInitializing(true);

		try {
			let _webAuthnModule = webAuthnModule;
			if (!_webAuthnModule) {
				console.log("EcdsaP256Module not deployed, deploying now...");
				_webAuthnModule = await getWebAuthnModule();
			}

			if (!_webAuthnModule) {
				throw new Error("Failed to deploy EcdsaP256Module");
			}

			const accountStorage = new AccountStorage();
			console.log("accountStorage: ", accountStorage);
			const webAuthnAuthenticator = await getWebAuthnAuthenticator(
				_webAuthnModule,
				accountStorage
			);

			if (!webAuthnAuthenticator) {
				throw new Error("Failed to create ECDSA authenticator");
			}

			console.log(
				"webAuthnAuthenticator: ",
				webAuthnAuthenticator.getAddress().toString()
			);

			const kernelAccount = await getKernelAccountWalletWithKey(
				pxe,
				encryptionKey,
				webAuthnAuthenticator,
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
		let _webAuthnModule = webAuthnModule;
		if (!_webAuthnModule) {
			console.log("EcdsaP256Module not deployed, deploying now...");
			_webAuthnModule = await getWebAuthnModule();
		}

		if (!_webAuthnModule) {
			throw new Error("Failed to deploy EcdsaP256Module");
		}

		const accountStorage = new AccountStorage();
		const webAuthnAuthenticator = await createWebAuthnAuthenticator(
			_webAuthnModule,
			accountStorage
		);

		if (!webAuthnAuthenticator) {
			throw new Error("No ecdsa authenticator found");
		}

		console.log(
			"webAuthnAuthenticator: ",
			webAuthnAuthenticator.getAddress().toString()
		);

		const kernelAccount = await deployAndGetKernelAccountWallet(
			pxe,
			encryptionKey,
			webAuthnAuthenticator,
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
					userId: webAuthnAuthenticator.getUserId(),
					credentialId: webAuthnAuthenticator.getCredentialId(),
					pubkey: webAuthnAuthenticator.getPubkey().toString("hex"),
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
