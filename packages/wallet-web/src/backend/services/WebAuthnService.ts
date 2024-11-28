import { secp256r1 } from "@noble/curves/p256";
import {
	createWebAuthnCredential,
	type P256Credential,
} from "viem/account-abstraction";
import {
	bytesToHex,
	concatBytes,
	hexToBytes,
	sha256,
	stringToBytes,
} from "viem";
import { intersection, range } from "lodash-es";
import { WebauthnModuleContract } from "src/backend/contracts/WebauthnModule";
import { AccountStorage, SIGN_KEY_TYPE } from "./AccountStorage";
import { WebauthnAuthenticator } from "src/backend/kernel/authenticators/WebAuthnAuthenticator";
import { serializePublicKey, sign, type SignReturnType } from "webauthn-p256";

export class WebAuthnService {
	private webauthnAuthenticatorContract: WebauthnModuleContract;
	private accountStorage: AccountStorage;

	constructor(
		webauthnAuthenticatorContract: WebauthnModuleContract,
		accountStorage: AccountStorage
	) {
		this.webauthnAuthenticatorContract = webauthnAuthenticatorContract;
		this.accountStorage = accountStorage;
	}

	public async getWebAuthnAuthenticator(): Promise<
		WebauthnAuthenticator | undefined
	> {
		console.log("getWebAuthnAuthenticator...: ");

		const webauthnCredential =
			this.accountStorage.getCurrentAccount()?.signKeyConfig.webauthnData;

		console.log("webauthnCredential: ", webauthnCredential?.userId);

		if (!webauthnCredential) {
			throw new Error("No webauthn data found for current account");
		}

		return new WebauthnAuthenticator(
			this.webauthnAuthenticatorContract.address,
			webauthnCredential.userId,
			webauthnCredential.credentialId,
			Buffer.from(webauthnCredential.pubkey, "hex")
		);
	}

	public async createWebAuthnAuthenticator(
		recovery?: boolean
	): Promise<WebauthnAuthenticator | undefined> {
		const accountsLen = this.accountStorage.getTotalAccountLen();
		console.log("accountsLen: ", accountsLen);

		if (recovery) {
			const credential = await this.recoverCredential();
			console.log("recovered credential: ", credential);
			return new WebauthnAuthenticator(
				this.webauthnAuthenticatorContract.address,
				"username",
				credential.id,
				Buffer.from(hexToBytes(credential.publicKey))
			);
		}

		let webauthnCredential;
		if (accountsLen === 0) {
			// Create new WebAuthn account
			webauthnCredential = await this.createNewWebauthnCredential(0);
		} else {
			const webauthnAccountsLen = this.accountStorage
				.getAccounts()
				.filter(
					(acc) => acc.signKeyConfig.type === SIGN_KEY_TYPE.WEB_AUTHN
				).length;

			if (webauthnAccountsLen === 0) {
				// Create new WebAuthn account
				webauthnCredential = await this.createNewWebauthnCredential(0);
			} else {
				// Create a new account in addition to existing WebAuthn account
				webauthnCredential = await this.createNewWebauthnCredential(
					webauthnAccountsLen
				);
			}
		}

		if (webauthnCredential.userId !== "") {
			return new WebauthnAuthenticator(
				this.webauthnAuthenticatorContract.address,
				webauthnCredential.userId,
				webauthnCredential.credentialId,
				webauthnCredential.pubkey
			);
		}
	}

	private async createNewWebauthnCredential(
		index: number
	): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> {
		const username =
			"Obsidion Wallet:" +
			"Testnet:" +
			this.getFormattedDate() +
			":" +
			index.toString(); // 0x1 = network id.

		const credential: P256Credential = await createWebAuthnCredential({
			name: username,
			authenticatorSelection: {
				authenticatorAttachment: "platform",
				userVerification: "required",
				requireResidentKey: true,
			},
		});

		console.log("webauthn pubkey: ", credential.publicKey);
		console.log("webauthn id: ", credential.id);

		return {
			userId: username,
			credentialId: credential.id,
			pubkey: Buffer.from(hexToBytes(credential.publicKey)),
		};
	}

	private getFormattedDate(): string {
		const date = new Date();

		const year = date.getFullYear();
		const month = (date.getMonth() + 1).toString().padStart(2, "0"); // Months are 0-based
		const day = date.getDate().toString().padStart(2, "0");

		return `${year}/${month}/${day}`;
	}

	async recoverCredential() {
		const firstPair = await this.guessPublicKeys();
		const credentialId = firstPair.signature.raw.id;
		const secondPair = await this.guessPublicKeys(credentialId);
		const inter = intersection(firstPair.publicKeys, secondPair.publicKeys);

		if (inter.length !== 1) {
			throw new Error("Failed to recover public key: length ${inter.length}");
		}

		const publicKey = inter[0];
		return {
			publicKey,
			id: credentialId,
		};
	}

	async guessPublicKeys(credentialId?: string) {
		const random = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
		console.log("random: ", random);
		const signature: SignReturnType = await sign({
			hash: random,
			credentialId,
			// credentialId: "cVKLX_3ygOifcSCUY_WeW4kqpiI",
		});
		console.log("signature: ", signature);
		return {
			signature,
			publicKeys: await this.recoverSecp256r1PublicKeys(signature),
		};
	}

	async recoverSecp256r1PublicKeys(
		signature: Pick<SignReturnType, "signature" | "webauthn">
	) {
		const clientDataJSONHash = hexToBytes(
			sha256(stringToBytes(signature.webauthn.clientDataJSON))
		);
		const messageHash = hexToBytes(
			sha256(
				concatBytes([
					hexToBytes(signature.webauthn.authenticatorData),
					clientDataJSONHash,
				])
			)
		);
		const sig = secp256r1.Signature.fromCompact(
			hexToBytes(signature.signature)
		);
		return range(2).map((i) => {
			const publicKey = sig.addRecoveryBit(i).recoverPublicKey(messageHash);
			return serializePublicKey(publicKey);
		});
	}
}

// NOTE: WebauthnCredentialRecoverer not used yet

// export class WebauthnCredentialRecoverer {
// 	async recoverCredential() {
// 		const firstPair = await this.#guessPublicKeys();
// 		const credentialId = firstPair.signature.raw.id;
// 		const secondPair = await this.#guessPublicKeys(credentialId);
// 		const inter = intersection(firstPair.publicKeys, secondPair.publicKeys);
// 		assert(
// 			inter.length === 1 && inter[0] != null,
// 			`failed to recover public key: length ${inter.length}`
// 		);
// 		const publicKey = inter[0];
// 		return {
// 			publicKey,
// 			id: credentialId,
// 		};
// 	}

// 	async #guessPublicKeys(credentialId?: string) {
// 		const random = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
// 		const signature = await sign({ hash: random, credentialId });
// 		return {
// 			signature,
// 			publicKeys: recoverSecp256r1PublicKeys(signature),
// 		};
// 	}
// }

// /**
//  * Recovers 2 public keys. One of them is the actual public key that that corresponds to a private key that was used to sign the message.
//  * Basically, a brute force.
//  */
// function recoverSecp256r1PublicKeys(
// 	signature: Pick<SignReturnType, "signature" | "webauthn">
// ) {
// 	const clientDataJSONHash = hexToBytes(
// 		sha256(stringToBytes(signature.webauthn.clientDataJSON))
// 	);
// 	const messageHash = hexToBytes(
// 		sha256(
// 			concatBytes([
// 				hexToBytes(signature.webauthn.authenticatorData),
// 				clientDataJSONHash,
// 			])
// 		)
// 	);
// 	const sig = secp256r1.Signature.fromCompact(hexToBytes(signature.signature));
// 	return range(2).map((i) => {
// 		const publicKey = sig.addRecoveryBit(i).recoverPublicKey(messageHash);
// 		return serializePublicKey(publicKey);
// 	});
// }
