import {
	createWebAuthnCredential,
	type P256Credential,
} from "viem/account-abstraction";
import { secp256r1 } from "@noble/curves/p256";
import { intersection, range } from "lodash-es";
import { assert } from "ts-essentials";
import {
	bytesToHex,
	concatBytes,
	hexToBytes,
	sha256,
	stringToBytes,
} from "viem";
import { serializePublicKey, sign, type SignReturnType } from "webauthn-p256";

type KeyPairResult = {
	credentialId: string;
	pubkey: Buffer;
};

export const getKeyPairAndID = async (
	username: string
): Promise<KeyPairResult | undefined> => {
	const credential: P256Credential = await createWebAuthnCredential({
		name: username,
	});
	// TODO: detect if account already exists

	return {
		credentialId: credential.id,
		pubkey: Buffer.from(hexToBytes(credential.publicKey)), // TODO: make it string
	};
};

export class WebauthnCredentialRecoverer {
	async recoverCredential() {
		const firstPair = await this.#guessPublicKeys();
		const credentialId = firstPair.signature.raw.id;
		const secondPair = await this.#guessPublicKeys(credentialId);
		const inter = intersection(firstPair.publicKeys, secondPair.publicKeys);
		assert(
			inter.length === 1 && inter[0] != null,
			`failed to recover public key: length ${inter.length}`
		);
		const publicKey = inter[0];
		return {
			publicKey,
			id: credentialId,
		};
	}

	async #guessPublicKeys(credentialId?: string) {
		const random = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
		const signature = await sign({ hash: random, credentialId });
		return {
			signature,
			publicKeys: recoverSecp256r1PublicKeys(signature),
		};
	}
}

/**
 * Recovers 2 public keys. One of them is the actual public key that that corresponds to a private key that was used to sign the message.
 * Basically, a brute force.
 */
function recoverSecp256r1PublicKeys(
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
	const sig = secp256r1.Signature.fromCompact(hexToBytes(signature.signature));
	return range(2).map((i) => {
		const publicKey = sig.addRecoveryBit(i).recoverPublicKey(messageHash);
		return serializePublicKey(publicKey);
	});
}
