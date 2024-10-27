import { AccountWalletWithSecretKey, Contract } from "@aztec/aztec.js";
import { getKeyPairAndID } from "../../webauthn/webauthn.js";
import { EcdsaRAuthenticator } from "./EcdsaRAuthenticator.js";
import { WebauthnAuthenticator } from "./WebAuthnAuthenticator.js";
import { WebauthnModuleContract } from "../../contracts/WebauthnModule.js";
import { EcdsaP256ModuleContract } from "../../contracts/EcdsaP256Module.js";
import {
	AccountStorage,
	ENC_KEY_TYPE,
	SIGN_KEY_TYPE,
} from "../../../backend/account.js";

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

// change this to either of the following
// 1. get address from contract with pubkey hash
// 2. get address from server with pubkey hash
// and fetch pubkey from contract with address => credential id & pubkey
// for now, diff address, that is, new acc, as well as local storage, is ok
// or, directly mapping pubkey hash to credential id & pubkey is mb better.

// export async function getEcdsaRAuthenticatorContract(
// 	ecdsaAuthenticatorContract: EcdsaP256ModuleContract,
// 	name: string
// ): Promise<EcdsaRAuthenticator | undefined> {
// 	const pubkey = localStorage.getItem(`pubkey_${name}`);
// 	const credentialId = localStorage.getItem(`id_${name}`);

// 	console.log("pubkey: ", pubkey);
// 	console.log("credentialId: ", credentialId);

// 	let pubkeyResult;
// 	let credentialIdResult;

// 	if (pubkey && credentialId) {
// 		try {
// 			pubkeyResult = JSON.parse(pubkey);
// 			credentialIdResult = JSON.parse(credentialId);
// 		} catch (error) {
// 			console.error("Error parsing stored key pair:", error);
// 			// If parsing fails, remove the invalid data
// 			localStorage.removeItem(`pubkey_${name}`);
// 			localStorage.removeItem(`id_${name}`);
// 		}
// 	}

// 	if (!credentialIdResult && !pubkeyResult) {
// 		const keyPairResult = await getKeyPairAndID(name);
// 		if (keyPairResult) {
// 			localStorage.setItem(
// 				`pubkey_${name}`,
// 				JSON.stringify(keyPairResult.pubkey)
// 			);
// 			localStorage.setItem(`id_${name}`, JSON.stringify(keyPairResult.id));
// 			credentialIdResult = keyPairResult.id.toString();
// 			pubkeyResult = keyPairResult.pubkey;
// 		}
// 	}

// 	if (!credentialIdResult || !pubkeyResult) {
// 		return undefined;
// 	}
// 	console.log("credentialIdResult: ", credentialIdResult);
// 	console.log("pubkeyResult: ", pubkeyResult);

// 	return new EcdsaRAuthenticator(
// 		ecdsaAuthenticatorContract.address,
// 		credentialIdResult.toString(),
// 		pubkeyResult
// 	);
// }

export async function getEcdsaRAuthenticatorContract(
	ecdsaAuthenticatorContract: EcdsaP256ModuleContract,
	accountStorage: AccountStorage
): Promise<WebauthnAuthenticator | undefined> {
	// const accountStorage = new AccountStorage();
	const webauthnCredential =
		accountStorage.getAccounts()[0].signKeyConfig.webauthnData;

	if (webauthnCredential.userId === "") {
		return undefined;
	}

	return new WebauthnAuthenticator(
		ecdsaAuthenticatorContract.address,
		webauthnCredential.userId,
		Buffer.from(webauthnCredential.pubkey, "hex")
	);
}

export async function createEcdsaRAuthenticatorContract(
	ecdsaAuthenticatorContract: EcdsaP256ModuleContract,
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
			ecdsaAuthenticatorContract.address,
			webauthnCredential.userId,
			webauthnCredential.pubkey
		);
	}
}

const createNewWebauthnCredential = async (
	index: number
): Promise<{ userId: string; pubkey: Buffer }> => {
	const username =
		"Obsion Wallet:" + "Testnet:" + getFormattedDate() + ":" + index.toString(); // 0x1 = network id.
	const keyPairResult = await getKeyPairAndID(username);
	return keyPairResult
		? { userId: username, pubkey: keyPairResult.pubkey }
		: {
				userId: "",
				pubkey: Buffer.from(""),
		  };
};

// export async function getEcdsaRAuthenticatorContract(
// 	deployer: AccountWalletWithSecretKey,
// 	name: string
// ): Promise<EcdsaRAuthenticator | undefined> {
// 	const ecdsaAuthenticatorContract = (
// 		await EcdsaP256ModuleContract.deploy(deployer).send().wait()
// 	).contract;
// 	console.log(
// 		"ecdsaAuthenticatorContract: ",
// 		ecdsaAuthenticatorContract.address
// 	);

// 	const keyPairResult = await getKeyPairAndID(name);
// 	if (!keyPairResult) {
// 		return;
// 	}

// 	return new EcdsaRAuthenticator(
// 		ecdsaAuthenticatorContract.address,
// 		keyPairResult.id,
// 		keyPairResult.pubkey
// 	);
// }

/*

to get pubkey, you need credential id
to get credential id which is stored on p256 auth module, you need encryption key
to get encryption key, you need pub key

login:
create id & keypair
derive encryption key from signature generated by the key pair

---

so ig, here is the best possible way mb
1. encryption key: webauthn to encrypt encryption key which is stored in secure element
  - encryption key is derived from hash()
2. siging key: use webauthn 

-- losing 1 doesn't lead to losing 2
-- losing 2 does lead to losing 1 but it never leaves the device so it's not a big deal

*/

function getFormattedDate(): string {
	const date = new Date();

	const year = date.getFullYear();
	const month = (date.getMonth() + 1).toString().padStart(2, "0"); // Months are 0-based
	const day = date.getDate().toString().padStart(2, "0");

	return `${year}/${month}/${day}`;
}
