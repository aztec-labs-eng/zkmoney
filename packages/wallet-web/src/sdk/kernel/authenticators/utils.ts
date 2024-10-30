import { AccountWalletWithSecretKey, Contract } from "@aztec/aztec.js";
// import { getKeyPairAndID } from "../../webauthn/webauthn.js";
import { WebauthnAuthenticator } from "./WebAuthnAuthenticator.js";
import { WebauthnModuleContract } from "../../contracts/WebauthnModule.js";
import {
	AccountStorage,
	ENC_KEY_TYPE,
	SIGN_KEY_TYPE,
} from "../../../backend/account.js";
import { getKeyPairAndID } from "../../webauthn/viem.js";

// export async function deployEcdsaP256Module(
// 	deployer: AccountWalletWithSecretKey
// ): Promise<EcdsaP256ModuleContract> {
// 	return (await EcdsaP256ModuleContract.deploy(deployer).send().wait())
// 		.contract;
// }

export async function deployWebauthnModule(
	deployer: AccountWalletWithSecretKey
): Promise<WebauthnModuleContract> {
	return (await WebauthnModuleContract.deploy(deployer).send().wait()).contract;
}

export async function getWebAuthnAuthenticator(
	webauthnAuthenticatorContract: WebauthnModuleContract,
	accountStorage: AccountStorage
): Promise<WebauthnAuthenticator | undefined> {
	console.log("getWebAuthnAuthenticator...: ");
	// const accountStorage = new AccountStorage();
	const webauthnCredential =
		accountStorage.getAccounts()[0].signKeyConfig.webauthnData;
	console.log("webauthnCredential: ", webauthnCredential);
	if (webauthnCredential.userId === "") {
		return undefined;
	}
	console.log("webauthnCredential: ", webauthnCredential);

	return new WebauthnAuthenticator(
		webauthnAuthenticatorContract.address,
		webauthnCredential.userId,
		webauthnCredential.credentialId,
		Buffer.from(webauthnCredential.pubkey, "hex")
	);
}

export async function createWebAuthnAuthenticator(
	webauthnAuthenticatorContract: WebauthnModuleContract,
	accountStorage: AccountStorage
): Promise<WebauthnAuthenticator | undefined> {
	const accountsLen = accountStorage.getTotalAccount();
	console.log("accountsLen: ", accountsLen);

	let webauthnCredential;
	if (accountsLen === 0) {
		// create new webauthn account
		webauthnCredential = await createNewWebauthnCredential(0);
	} else {
		const webauthnAccountsLen = accountStorage
			.getAccounts()
			.filter(
				(acc) => acc.signKeyConfig.type === SIGN_KEY_TYPE.webAuthn
			).length;

		if (webauthnAccountsLen === 0) {
			// create new webauthn account
			webauthnCredential = await createNewWebauthnCredential(0);
		} else {
			// create a new accs in addition to existing webauthn account
			webauthnCredential = await createNewWebauthnCredential(
				webauthnAccountsLen + 1
			);
		}
	}

	if (webauthnCredential.userId !== "") {
		return new WebauthnAuthenticator(
			webauthnAuthenticatorContract.address,
			webauthnCredential.userId,
			webauthnCredential.credentialId,
			webauthnCredential.pubkey
		);
	}
}

const createNewWebauthnCredential = async (
	index: number
): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> => {
	const username =
		"Obsidion Wallet:" +
		"Testnet:" +
		getFormattedDate() +
		":" +
		index.toString(); // 0x1 = network id.
	const keyPairResult = await getKeyPairAndID(username);
	return keyPairResult
		? {
				userId: username,
				credentialId: keyPairResult.credentialId,
				pubkey: keyPairResult.pubkey,
		  }
		: {
				userId: "",
				credentialId: "",
				pubkey: Buffer.from(""),
		  };
};

function getFormattedDate(): string {
	const date = new Date();

	const year = date.getFullYear();
	const month = (date.getMonth() + 1).toString().padStart(2, "0"); // Months are 0-based
	const day = date.getDate().toString().padStart(2, "0");

	return `${year}/${month}/${day}`;
}
