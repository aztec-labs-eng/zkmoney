import { useEffect } from "react";
import { getWebAuthnModule } from "src/utils/webAuthnModule";
import { useConfigContext } from "src/contexts";
import { useState } from "react";
import { WebauthnAuthenticator } from "src/backend/kernel/authenticators/WebAuthnAuthenticator";
import { WebAuthnService } from "src/backend/services/WebAuthnService";
import { AccountStorage } from "src/backend/services/AccountStorage";
import { Fr } from "@aztec/foundation/fields";

export const useWebAuthn = (accountStorage: AccountStorage) => {
	const { pxe } = useConfigContext();
	const [webAuthnService, setWebAuthnService] =
		useState<WebAuthnService | null>(null);
	const [webAuthnAuthenticator, setWebAuthnAuthenticator] =
		useState<WebauthnAuthenticator | null>(null);

	// console.log("webAuthnService in useWebAuthn: ", webAuthnService);
	// console.log("webAuthnAuthenticator in useWebAuthn: ", webAuthnAuthenticator);

	useEffect(() => {
		const initiWebAuthnService = async () => {
			if (webAuthnService || !accountStorage || !pxe) return;
			console.log("initializeWebAuthnService...");
			try {
				const webAuthnModule = await getWebAuthnModule(pxe, true);
				if (!webAuthnModule) {
					console.error("webAuthnModule not found");
					return;
				}

				const service = new WebAuthnService(webAuthnModule, accountStorage);
				setWebAuthnService(service);
				console.log("WebAuthnService initialized.");
			} catch (error) {
				console.error("Failed to initialize WebAuthnService:", error);
			}
		};

		initiWebAuthnService();
	}, [accountStorage, webAuthnService, pxe]);

	const createWebAuthn = async (secretKey: string, first2Bytes: string) => {
		console.log("createWebAuthn...");
		if (!pxe) {
			console.error("pxe not found");
			return;
		}

		console.log("1");

		let _webAuthnService;
		if (!webAuthnService) {
			const webAuthnModule = await getWebAuthnModule(pxe, false);
			if (!webAuthnModule) {
				console.error("webAuthnModule not found");
				return;
			}
			_webAuthnService = new WebAuthnService(webAuthnModule, accountStorage);
			setWebAuthnService(_webAuthnService);
		} else {
			_webAuthnService = webAuthnService;
		}

		console.log("2");

		console.log("createAccountContract...");
		const webAuthnAuthenticator =
			await _webAuthnService.createWebAuthnAuthenticator(
				secretKey,
				first2Bytes
			);

		console.log("3");
		console.log(
			"webAuthnAuthenticator in createAccount: ",
			webAuthnAuthenticator?.getAddress().toString()
		);

		if (!webAuthnAuthenticator) {
			console.error("Failed to create WebAuthn authenticator");
			return;
		}

		console.log("4");

		setWebAuthnAuthenticator(webAuthnAuthenticator);
	};

	// TODO: fetch cred id from encrypted server
	// 1. hashed address is key
	// 2. fetch cred id at index 0
	// 3. decrypt it with secret key
	// 4. recover webauthn credential with the cred id.
	// *only works if the credential was created through cloud-based kye storage, e.g. icloud keychain.
	const recoverWebAuthn = async (): Promise<Fr | undefined> => {
		console.log("recoverWebAuthn...");
		if (!pxe) {
			console.error("pxe not found");
			return;
		}

		console.log("1");

		let _webAuthnService;
		if (!webAuthnService) {
			const webAuthnModule = await getWebAuthnModule(pxe, false);
			if (!webAuthnModule) {
				console.error("webAuthnModule not found");
				return;
			}
			_webAuthnService = new WebAuthnService(webAuthnModule, accountStorage);
			setWebAuthnService(_webAuthnService);
		} else {
			_webAuthnService = webAuthnService;
		}

		const recoverWebAuthnAuthenticatorResult =
			await _webAuthnService.recoverWebAuthnAuthenticator();
		if (!recoverWebAuthnAuthenticatorResult) {
			console.error("Failed to recover WebAuthn authenticator");
			return;
		}

		const { webAuthnAuthenticator, userHandle } =
			recoverWebAuthnAuthenticatorResult;

		console.log(
			"webAuthnAuthenticator in recoverWebAuthn: ",
			webAuthnAuthenticator?.getAddress().toString()
		);
		if (!webAuthnAuthenticator) {
			console.error("Failed to create WebAuthn authenticator");
			return;
		}

		setWebAuthnAuthenticator(webAuthnAuthenticator);
		return Fr.fromString(userHandle);
	};

	async function getWebAuthnAuthenticator() {
		if (!webAuthnService) return null;
		return webAuthnService.getWebAuthnAuthenticator();
	}

	return {
		webAuthnService,
		webAuthnAuthenticator,
		createWebAuthn,
		recoverWebAuthn,
		getWebAuthnAuthenticator,
	};
};
