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
	// create a mapping state to store secret key for each credential id
	const [secretKeyMapping, setSecretKeyMapping] = useState<
		Record<string, string>
	>({});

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

		if (isStoreSecretKeyToLocalStorage()) {
			storeSecretKeyToLocalStorage(
				webAuthnAuthenticator.getCredentialId(),
				secretKey
			);
		}

		setSecretKeyMapping({
			...secretKeyMapping,
			[webAuthnAuthenticator.getCredentialId()]: secretKey,
		});

		console.log("4");

		setWebAuthnAuthenticator(webAuthnAuthenticator);
	};

	// TODO: add state to store secret key for each account if exists
	// then, they dont have to provide fingreprint every time they switch acc.
	const recoverWebAuthn = async (
		isImport: boolean,
		credentialId?: string
	): Promise<Fr | undefined> => {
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

		let secretKey;
		if (isImport) {
			const recoverWebAuthnAuthenticatorResult =
				await _webAuthnService.recoverWebAuthnAuthenticator(credentialId);
			if (!recoverWebAuthnAuthenticatorResult) {
				console.error("Failed to recover WebAuthn authenticator");
				return;
			}

			const { webAuthnAuthenticator, userHandle } =
				recoverWebAuthnAuthenticatorResult;
			secretKey = userHandle;

			console.log(
				"webAuthnAuthenticator in recoverWebAuthn: ",
				webAuthnAuthenticator?.getAddress().toString()
			);
			if (!webAuthnAuthenticator) {
				console.error("Failed to create WebAuthn authenticator");
				return;
			}

			credentialId = credentialId ?? webAuthnAuthenticator.getCredentialId();
			setWebAuthnAuthenticator(webAuthnAuthenticator);
		} else if (!isImport && credentialId) {
			if (secretKeyMapping[credentialId]) {
				secretKey = secretKeyMapping[credentialId];
			} else {
				const secretKeyFromLocalStorage = isStoreSecretKeyToLocalStorage()
					? getSecretKeyFromLocalStorage(credentialId)
					: null;

				secretKey =
					secretKeyFromLocalStorage ||
					(await _webAuthnService.guessPublicKeys(credentialId)).userHandle;
			}
		} else {
			console.error("if isImport false, credential id must be provided");
			return;
		}

		if (isStoreSecretKeyToLocalStorage()) {
			storeSecretKeyToLocalStorage(credentialId, secretKey);
		}

		setSecretKeyMapping({
			...secretKeyMapping,
			[credentialId]: secretKey,
		});

		return Fr.fromString(secretKey);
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

//// For testing purposes ////
// avoid invoking webAuthn at every update.

function isStoreSecretKeyToLocalStorage() {
	return import.meta.env.VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE === "true";
}

function storeSecretKeyToLocalStorage(credentialId: string, secretKey: string) {
	localStorage.setItem(credentialId, secretKey);
}

export function getSecretKeyFromLocalStorage(credentialId: string) {
	return localStorage.getItem(credentialId);
}
