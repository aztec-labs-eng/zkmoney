import { p256, secp256r1 } from "@noble/curves/p256";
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
import {
	serializePublicKey,
	// sign,
	type SignReturnType,
	CredentialCreationOptions,
	PublicKeyCredential,
	CreateCredentialParameters,
	serializeSignature,
	base64UrlToBytes,
	bytesToBase64Url,
	getCredentialSignRequestOptions,
	SignParameters,
} from "webauthn-p256";

// export async function customCreateFn(
// 	options?: CredentialCreationOptions
// ): Promise<PublicKeyCredential | null> {
// 	// Call the original navigator.credentials.create
// 	const originalCredential = (await navigator.credentials.create(
// 		options as any
// 	)) as PublicKeyCredential;

// 	if (!originalCredential) {
// 		throw new Error("Credential creation failed.");
// 	}

// 	// Clone the credential to modify the ID
// 	const modifiedCredential = new PublicKeyCredential();
// 	// originalCredential.type,
// 	// originalCredential.id,
// 	// originalCredential.rawId,
// 	// originalCredential.response

// 	// Here you can set your arbitrary credential ID
// 	Object.defineProperty(modifiedCredential, "id", {
// 		value: "your-arbitrary-credential-id", // Replace with your desired ID
// 		writable: false,
// 	});

// 	return modifiedCredential;
// }
// export async function customCreateFn(
// 	options?: CredentialCreationOptions
// ): Promise<PublicKeyCredential | null> {
// 	if (options && options.publicKey) {
// 		// Add RS256 (-257) to pubKeyCredParams if not already present
// 		const algExists = options.publicKey.pubKeyCredParams?.some(
// 			(param) => param.alg === -7 || param.alg === -257
// 		);
// 		if (!algExists) {
// 			options.publicKey.pubKeyCredParams = [
// 				...options.publicKey.pubKeyCredParams,
// 				{ type: "public-key", alg: -257 }, // RS256
// 			];
// 		}
// 	}

// 	// Proceed with the original credential creation
// 	const originalCredential = (await navigator.credentials.create(
// 		options as any
// 	)) as PublicKeyCredential;

// 	if (!originalCredential) {
// 		throw new Error("Credential creation failed.");
// 	}

// 	// Clone and modify the credential as needed
// 	const modifiedCredential = new PublicKeyCredential(
// 		originalCredential.type,
// 		originalCredential.id,
// 		originalCredential.rawId,
// 		originalCredential.response
// 	);

// 	Object.defineProperty(modifiedCredential, "id", {
// 		value: "your-arbitrary-credential-id", // Replace with your desired ID
// 		writable: false,
// 	});

// 	return modifiedCredential;
// }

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
			user: {
				name: username,
				id: hexToBytes(
					"0x148550a076cf355c95c82af7255ba1cb9d1a16a4b3199f16e21a3a6ace6de3c0"
				),
			},
			authenticatorSelection: {
				authenticatorAttachment: "platform",
				userVerification: "required",
				requireResidentKey: true,
			},
			pubKeyCredParams: [{ type: "public-key", alg: -7 }],
		} as CreateCredentialParameters);
		// const credential: P256Credential = await createWebAuthnCredential({
		// 	name: username,
		// 	authenticatorSelection: {
		// 		authenticatorAttachment: "platform",
		// 		userVerification: "required",
		// 		requireResidentKey: true,
		// 	},
		// } as CreateCredentialParameters);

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
		const signature = await sign({
			hash: random,
			credentialId,
			// credentialId: "cVKLX_3ygOifcSCUY_WeW4kqpiI",
		});

		// signature.raw.response.clientDataJSON

		console.log("signature.raw.id: ", signature.raw.id);
		console.log("signature.raw.rawId: ", signature.raw.rawId);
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

export async function sign(
	parameters: SignParameters
): Promise<SignReturnType & { response: AuthenticatorAssertionResponse }> {
	const {
		getFn = window.navigator.credentials.get.bind(window.navigator.credentials),
		...rest
	} = parameters;
	const options = getCredentialSignRequestOptions(rest);
	try {
		const credential = (await getFn(options)) as PublicKeyCredential;
		if (!credential) throw new Error("credential request failed.");
		const response = credential.response as AuthenticatorAssertionResponse;
		console.log("response.userHandle: ", response.userHandle);
		console.log(
			"response.userHandle hex: ",
			arrayBufferToHex(response.userHandle!)
		);

		const clientDataJSON = String.fromCharCode(
			...new Uint8Array(response.clientDataJSON)
		);
		const challengeIndex = clientDataJSON.indexOf('"challenge"');
		const typeIndex = clientDataJSON.indexOf('"type"');

		const signature = parseAsn1Signature(
			base64UrlToBytes(bytesToBase64Url(new Uint8Array(response.signature)))
		);

		return {
			signature: serializeSignature(signature),
			webauthn: {
				authenticatorData: bytesToHex(
					new Uint8Array(response.authenticatorData)
				),
				clientDataJSON,
				challengeIndex,
				typeIndex,
				userVerificationRequired:
					options.publicKey!.userVerification === "required",
			},
			raw: credential,
			response,
		};
	} catch (error) {
		throw new Error("credential request failed.", { cause: error });
	}
}

export function parseAsn1Signature(bytes: Uint8Array) {
	const r_start = bytes[4] === 0 ? 5 : 4;
	const r_end = r_start + 32;
	const s_start = bytes[r_end + 2] === 0 ? r_end + 3 : r_end + 2;

	const r = BigInt(bytesToHex(bytes.slice(r_start, r_end)));
	const s = BigInt(bytesToHex(bytes.slice(s_start)));
	const n = p256.CURVE.n;

	return {
		r,
		s: s > n / 2n ? n - s : s,
	};
}

function arrayBufferToHex(buffer: ArrayBuffer): string {
	const byteArray = new Uint8Array(buffer);
	const hexString = Array.from(byteArray)
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	return hexString;
}
