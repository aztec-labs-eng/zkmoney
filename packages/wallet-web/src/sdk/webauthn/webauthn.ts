import { register, authenticate, getPublicKey } from "./client.js";
import * as utils from "./helper.js";
import * as ethers from "ethers";
import { RegistrationEncoded } from "./types.js";
import { keccak256 } from "js-sha3";
import * as crypto from "crypto";

type KeyPairResult = {
	pubkey: Buffer;
	id: string;
};
export async function getKeyPairAndID(
	name: string
): Promise<KeyPairResult | undefined> {
	const username = "Obsion:" + name;
	let res: RegistrationEncoded | undefined = undefined;

	// const challenge = "90ab5597-cee4-494f-aa84-1fe18b6e6e7d";
	// console.log("challenge: ", challenge);

	try {
		res = await register(
			username,
			utils.data.challenge,
			utils.data.registerOptions
		);
		console.log(res);
		const pubKey = await utils.getPubkey(res?.credential.publicKey);

		return {
			pubkey: pubKey,
			id: res.credential.id.toString(),
		};
	} catch (e) {
		console.warn(e);
	}
}

export async function authenticateWebAuthn(
	credentialId: string,
	message: string
): Promise<Buffer> {
	console.log("message: ", message);

	// Remove '0x' prefix if present
	const cleanMessage = message.startsWith("0x") ? message.slice(2) : message;

	// Convert the hex string to a Uint8Array
	const messageBytes = new Uint8Array(Buffer.from(cleanMessage, "hex"));
	console.log("messageBytes: ", messageBytes);

	// const messageBuffer = Buffer.from(cleanMessage, "hex");
	// console.log("messageBuffer: ", messageBuffer);

	// Convert the Uint8Array to a base64url string
	const base64Message = utils.toBase64url(messageBytes);
	console.log("base64Message: ", base64Message);

	const challengeUtf8Bytes = new TextEncoder().encode(base64Message);
	console.log("challengeUtf8Bytes: ", challengeUtf8Bytes);
	console.log("challengeUtf8Bytes len: ", challengeUtf8Bytes.length);

	let result;
	try {
		result = await authenticate(
			credentialId ? [credentialId] : [],
			base64Message,
			utils.data.authOptions
		);
	} catch (e) {
		console.warn(e);
	}

	console.log("result: ", result);

	if (result) {
		const signature = await utils.getSignature(result.signature);
		// const webauthnMessage = computeMessage(
		// 	result.authenticatorData,
		// 	result.clientData,
		// 	message
		// );

		// console.log("signature: ", signature);
		// console.log("webauthnInputs: ", webauthnMessage);
		// console.log(
		// 	"utils.bufferToHex(webauthnMessage): ",
		// 	utils.bufferToHex(webauthnMessage)
		// );

		// todo construct an array
		// 0: module address
		// 1: signature
		// 2: authenticatorData
		// 3: clientData
		// 4: clientDatah len

		const authenticatorData = utils.bufferFromBase64(result.authenticatorData);
		const clientData = utils.bufferFromBase64(result.clientData);
		// const clientData = utils.parseBase64(result.clientData);
		// const clientDataJSON = utils.bufferFromBase64(result.clientData);
		// const clientDataStr = new TextDecoder("utf-8").decode(clientDataJSON);
		// const _clientData = JSON.parse(clientDataStr);
		// console.log("_clientData: ", _clientData);

		console.log("signature: ", signature);
		console.log("result.authenticatorData: ", authenticatorData);
		console.log("result.clientData: ", clientData);
		console.log("result.clientData num: ", Array.from(clientData) as number[]);
		console.log("result.clientData.length: ", clientData.length);

		// return [signature, utils.bufferToHex(webauthnMessage)];
		return Buffer.concat([signature, authenticatorData, clientData]);
	} else {
		return Buffer.from("");
	}
}

// async function getWebAuthnInputs(
// 	_signature: string,
// 	_authenticatorData: string,
// 	_clientData: string
// ) {

// 	const authenticatorData = utils.bufferFromBase64(_authenticatorData);
// 	const clientData = utils.bufferFromBase64(_clientData);

// 	return [signature, ethers.getBytes(webauthnInputs)];
// }

function computeMessage(
	authenticatorDataBase64: string,
	clientDataBase64: string,
	message: string
): Uint8Array {
	// Decode the Base64-encoded strings to Buffers
	const authenticatorData = utils.bufferFromBase64(authenticatorDataBase64);
	const clientData = utils.bufferFromBase64(clientDataBase64);

	const challengeOffset =
		clientData.indexOf("226368616c6c656e6765223a", 0, "hex") + 12 + 1;

	// Check if the authenticator data flag mask is set correctly
	if ((Number(authenticatorData[32]) & 5) !== 5) {
		throw new Error("InvalidAuthenticatorData");
	}

	// Convert the client challenge string to bytes
	const clientChallengeBytes = Buffer.from(message, "hex");
	const challengeLength = clientChallengeBytes.length;

	// Extract the challenge from clientData
	const challengeExtracted = clientData.slice(
		challengeOffset,
		challengeOffset + challengeLength
	);

	// Compare the Keccak-256 hashes
	const hash1 = keccak256(clientChallengeBytes);
	const hash2 = keccak256(challengeExtracted);

	if (hash1 !== hash2) {
		throw new Error("InvalidClientData");
	}

	// Prepare data for final hash
	const clientDataHash = crypto
		.createHash("sha256")
		.update(clientData)
		.digest();
	const verifyData = Buffer.concat([authenticatorData, clientDataHash]);

	// Compute and return the final SHA-256 hash
	const resultHash = crypto.createHash("sha256").update(verifyData).digest();
	return resultHash;
}
