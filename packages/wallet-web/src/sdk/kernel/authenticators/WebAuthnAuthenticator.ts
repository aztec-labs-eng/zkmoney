import { AuthWitness } from "@aztec/circuit-types";
import { Fr } from "@aztec/foundation/fields";
import { AztecAddress } from "@aztec/circuits.js";
import { padDeploymentArgs, padWitness } from "../utils/padder.js";
import { KernelAuthWitnessProviderInterface } from "../KernelAccountContract.js";
// import { authenticateWebAuthn } from "../../webauthn/webauthn.js";
import * as viem from "viem";
import * as viemAa from "viem/account-abstraction";
import { assert } from "ts-essentials";

// TODO: how to recover authenticator? using credential id to get pubkeys?
// i guess wed need registry or smth
const AUTHENTICATOR_DATA_MAX_LEN = 64;
const CLIENT_DATA_JSON_MAX_LEN = 256;

export class WebauthnAuthenticator
	implements KernelAuthWitnessProviderInterface
{
	constructor(
		private address: AztecAddress,
		private userId: string,
		private credentialId: string,
		private publicKey: Buffer
	) {}

	getAddress() {
		return this.address;
	}

	getDeploymentArgs() {
		return [this.address, padDeploymentArgs(this.publicKey)];
	}

	getUserId() {
		return this.userId;
	}
	getCredentialId() {
		return this.credentialId;
	}
	getPubkey() {
		return this.publicKey;
	}

	async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
		console.log("createAuthWit...");
		console.log("messageHash: ", messageHash.toString());
		const webauthnParams = {
			credential: {
				id: this.credentialId,
				publicKey: viem.stringToHex(this.publicKey.toString("hex")),
			},
		};

		const webauthnAccount = viemAa.toWebAuthnAccount(webauthnParams);
		const sig = await webauthnAccount.sign({ hash: messageHash.toString() });
		const challengeIndex = sig.webauthn.challengeIndex + `"challenge":"`.length;
		console.log("sig", sig);
		console.log("sig.signature", sig.signature);
		console.log("sig.webauthn.clientDataJSON", sig.webauthn.clientDataJSON);
		console.log(
			"sig.webauthn.clientDataJSON.length",
			sig.webauthn.clientDataJSON.length
		);
		console.log(
			"sig.webauthn.authenticatorData",
			sig.webauthn.authenticatorData
		);
		console.log("challengeIndex", challengeIndex);

		const signature = {
			signature: Array.from(viem.toBytes(sig.signature)),
			clientDataJSON: Array.from(
				viem.toBytes(viem.stringToHex(sig.webauthn.clientDataJSON))
			),
			authenticatorData: Array.from(
				viem.toBytes(sig.webauthn.authenticatorData)
			),
			challengeIndex,
		};
		const result: Fr[] = [];
		let lenEach = 0;
		for (const value of signature.signature) {
			result.push(new Fr(value));
			lenEach++;
		}
		console.log("sig len: ", lenEach);
		lenEach = 0;
		// result.push(new Fr(signature.authenticatorData.length));
		// for (const value of arrayPadEnd(
		// 	signature.authenticatorData,
		// 	AUTHENTICATOR_DATA_MAX_LEN,
		// 	0
		// )) {
		// 	result.push(new Fr(value));
		// }
		for (const value of signature.authenticatorData) {
			result.push(new Fr(value));
			lenEach++;
		}
		console.log("authdata len: ", lenEach);
		lenEach = 0;

		// result.push(new Fr(signature.clientDataJSON.length));
		// for (const value of arrayPadEnd(
		// 	signature.clientDataJSON,
		// 	CLIENT_DATA_JSON_MAX_LEN,
		// 	0
		// )) {
		for (const value of signature.clientDataJSON) {
			result.push(new Fr(value));
			lenEach++;
		}
		console.log("clientdata len: ", lenEach);
		// result.push(new Fr(signature.challengeIndex));

		console.log("signature in createAuthWit: ", result);
		const witness = padWitness([this.address.toField(), ...result]);
		console.log("padded witness in createAuthWit: ", witness);
		return Promise.resolve(new AuthWitness(messageHash, witness));
	}
}

export function arrayPadEnd<T>(
	array: T[],
	targetLength: number,
	padValue: T
): T[] {
	assert(array.length <= targetLength, "arrayPadEnd: array too long");
	const newArray = array.slice();
	while (newArray.length < targetLength) {
		newArray.push(padValue);
	}
	return newArray;
}
