// import { utils } from "@passwordless-id/webauthn";
import {
	AuthenticateOptions,
	AuthenticationEncoded,
	AuthType,
	NamedAlgo,
	NumAlgo,
	RegisterOptions,
	RegistrationEncoded,
} from "./types.js";
import * as ethers from "ethers";
// import { keccak256 } from "js-sha3";
// import * as crypto from "crypto";

export function randomChallenge() {
	return crypto.randomUUID();
}

export function toBuffer(txt: string): ArrayBuffer {
	return Uint8Array.from(txt, (c) => c.charCodeAt(0)).buffer;
}

export function parseBuffer(buffer: ArrayBuffer): string {
	return String.fromCharCode(...new Uint8Array(buffer));
}

export function toBase64(buffer: ArrayBuffer): string {
	const txt = btoa(parseBuffer(buffer)); // base64
	return txt.replaceAll("+", "-").replaceAll("/", "_");
}

// export function toBase64url(base64Challenge: string): string {
// 	return base64Challenge
// 		.replace(/\+/g, "-")
// 		.replace(/\//g, "_")
// 		.replace(/=+$/, "");
// }
export function toBase64url(buffer: ArrayBuffer): string {
	let binary = "";
	const bytes = new Uint8Array(buffer);
	const len = bytes.byteLength;
	for (let i = 0; i < len; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	const base64 = btoa(binary);
	const base64url = base64
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
	return base64url;
}

export function isBase64url(txt: string): boolean {
	return txt.match(/^[a-zA-Z0-9\-_]+=*$/) !== null;
}

export function parseBase64(txt: string): ArrayBuffer {
	txt = txt.replaceAll("-", "+").replaceAll("_", "/"); // base64url -> base64
	return toBuffer(atob(txt));
}

export function parseBase64url(txt: string): ArrayBuffer {
	// No need to replace characters if the input is already base64url
	const padding = "=".repeat((4 - (txt.length % 4)) % 4);
	const base64 = txt.replace(/-/g, "+").replace(/_/g, "/") + padding;
	const binaryString = atob(base64);
	const len = binaryString.length;
	const bytes = new Uint8Array(len);
	for (let i = 0; i < len; i++) {
		bytes[i] = binaryString.charCodeAt(i);
	}
	return bytes.buffer;
}

export async function sha256(buffer: ArrayBuffer): Promise<ArrayBuffer> {
	return await crypto.subtle.digest("SHA-256", buffer);
}

export function concatenateBuffers(buffer1: ArrayBuffer, buffer2: ArrayBuffer) {
	var tmp = new Uint8Array(buffer1.byteLength + buffer2.byteLength);
	tmp.set(new Uint8Array(buffer1), 0);
	tmp.set(new Uint8Array(buffer2), buffer1.byteLength);
	return tmp;
}

export const data = {
	challenge: randomChallenge(),
	registerOptions: {
		authenticatorType: "auto",
		userVerification: "required",
		timeout: 0,
		attestation: false,
	} as RegisterOptions,
	authOptions: {
		authenticatorType: "auto",
		userVerification: "required",
		timeout: 0,
	} as AuthenticateOptions,
	algorithm: "ES256",
};

function derToRS(der: Buffer): Buffer[] {
	var offset: number = 3;
	var dataOffset;

	if (der[offset] == 0x21) {
		dataOffset = offset + 2;
	} else {
		dataOffset = offset + 1;
	}
	const r = der.slice(dataOffset, dataOffset + 32);
	offset = offset + der[offset] + 1 + 1;
	if (der[offset] == 0x21) {
		dataOffset = offset + 2;
	} else {
		dataOffset = offset + 1;
	}
	const s = der.slice(dataOffset, dataOffset + 32);
	return [r, s];
}

export function bufferFromBase64(value: string): Buffer {
	return Buffer.from(value, "base64");
}

export function bufferToHex(buffer: ArrayBufferLike): string {
	return "0x".concat(
		[...new Uint8Array(buffer)]
			.map((b) => b.toString(16).padStart(2, "0"))
			.join("")
	);
}

async function getKey(pubkey: ArrayBufferLike) {
	const algoParams = {
		name: "ECDSA",
		namedCurve: "P-256",
		hash: "SHA-256",
	};
	return await crypto.subtle.importKey("spki", pubkey, algoParams, true, [
		"verify",
	]);
}

// export async function getCordinates(pubkey: string): Promise<any> {
// 	const pubKeyBuffer = bufferFromBase64(pubkey as string);
// 	const rawPubkey = await crypto.subtle.exportKey(
// 		"jwk",
// 		await getKey(pubKeyBuffer)
// 	);
// 	const { x, y } = rawPubkey;

// 	if (!x || !y) throw new Error("Invalid public key");

// 	const xBuffer = bufferFromBase64(x);
// 	const yBuffer = bufferFromBase64(y);

// 	const pubkeyHex = [bufferToHex(xBuffer), bufferToHex(yBuffer)];
// 	console.log("pubkeyHex: ", pubkeyHex);

// 	const uint8ArrayPubkey = concatenateBuffers(xBuffer, yBuffer);
// 	console.log("uint8ArrayPubkey: ", uint8ArrayPubkey);

// 	let pubkeyBytes32Array: string[] = [];
// 	let i = 0;
// 	for (i; i < uint8ArrayPubkey.length; i++) {
// 		pubkeyBytes32Array[i] = ethers.zeroPadValue(
// 			`0x${uint8ArrayPubkey[i].toString(16).padStart(2, "0")}`,
// 			32
// 		);
// 	}

// 	return [pubkeyBytes32Array, pubkeyHex];
// }

export async function getPubkey(pubkey: string): Promise<Buffer> {
	const pubKeyBuffer = bufferFromBase64(pubkey as string);
	const rawPubkey = await crypto.subtle.exportKey(
		"jwk",
		await getKey(pubKeyBuffer)
	);
	const { x, y } = rawPubkey;

	if (!x || !y) throw new Error("Invalid public key");

	const xBuffer = bufferFromBase64(x);
	const yBuffer = bufferFromBase64(y);

	return Buffer.concat([xBuffer, yBuffer]);
}

export async function getSignature(_signature: string) {
	const signatureParsed = derToRS(bufferFromBase64(_signature));

	console.log(
		"bufferToHex(signatureParsed[0]): ",
		bufferToHex(signatureParsed[0])
	);
	console.log(
		"bufferToHex(signatureParsed[1]): ",
		bufferToHex(signatureParsed[1])
	);
	console.log(
		"bufferToHex(signatureParsed[1]): ",
		bufferToHex(signatureParsed[1]).slice(2)
	);

	// const signature =
	// 	bufferToHex(signatureParsed[0]) + bufferToHex(signatureParsed[1]).slice(2);
	// return signature;

	return Buffer.concat([signatureParsed[0], signatureParsed[1]]);
}

// export function computeMessage(
// 	authenticatorData: Uint8Array,
// 	authenticatorDataFlagMask: number,
// 	clientData: Uint8Array,
// 	clientChallenge: string,
// 	clientChallengeDataOffset: number
// ): Uint8Array {
// 	// Check if the authenticator data flag mask is set correctly
// 	if (
// 		(authenticatorData[32] & authenticatorDataFlagMask) !==
// 		authenticatorDataFlagMask
// 	) {
// 		throw new Error("InvalidAuthenticatorData");
// 	}

// 	// Convert the client challenge string to bytes
// 	const clientChallengeBytes = Buffer.from(clientChallenge, "utf8");
// 	const challengeLength = clientChallengeBytes.length;

// 	// Extract the challenge from clientData
// 	const challengeExtracted = clientData.subarray(
// 		clientChallengeDataOffset,
// 		clientChallengeDataOffset + challengeLength
// 	);

// 	// Compare the Keccak-256 hashes
// 	const hash1 = keccak256(clientChallengeBytes);
// 	const hash2 = keccak256(challengeExtracted);

// 	if (hash1 !== hash2) {
// 		throw new Error("InvalidClientData");
// 	}

// 	// Prepare data for final hash
// 	const clientDataHash = crypto
// 		.createHash("sha256")
// 		.update(clientData)
// 		.digest();
// 	const verifyData = Buffer.concat([authenticatorData, clientDataHash]);

// 	// Compute and return the final SHA-256 hash
// 	const resultHash = crypto.createHash("sha256").update(verifyData).digest();
// 	return resultHash;
// }

// export function computeMessage(
// 	authenticatorData: Uint8Array,
// 	authenticatorDataFlagMask: number,
// 	clientData: Uint8Array,
// 	clientChallenge: string,
// 	clientChallengeDataOffset: number
// ): Uint8Array {
// 	// Check if the specified flags are set in authenticatorData
// 	if (
// 		(authenticatorData[32] & authenticatorDataFlagMask) !==
// 		authenticatorDataFlagMask
// 	) {
// 		throw new Error("InvalidAuthenticatorData");
// 	}

// 	// Convert clientChallenge string to bytes
// 	const clientChallengeBytes = new TextEncoder().encode(clientChallenge);

// 	// Extract the challenge from clientData
// 	const challengeExtracted = new Uint8Array(clientChallengeBytes.length);
// 	copyBytes(
// 		clientData,
// 		clientChallengeDataOffset,
// 		challengeExtracted.length,
// 		challengeExtracted,
// 		0
// 	);

// 	// Compare the hashes of clientChallenge and the extracted challenge
// 	const hash1Bytes = Uint8Array.from(
// 		keccak256.arrayBuffer(clientChallengeBytes)
// 	);
// 	const hash2Bytes = Uint8Array.from(keccak256.arrayBuffer(challengeExtracted));

// 	if (!arraysEqual(hash1Bytes, hash2Bytes)) {
// 		throw new Error("InvalidClientData");
// 	}

// 	// Prepare data for signature verification
// 	const verifyData = new Uint8Array(authenticatorData.length + 32);
// 	copyBytes(authenticatorData, 0, authenticatorData.length, verifyData, 0);

// 	const clientDataHash = crypto
// 		.createHash("sha256")
// 		.update(clientData)
// 		.digest();
// 	copyBytes(
// 		new Uint8Array(clientDataHash),
// 		0,
// 		32,
// 		verifyData,
// 		authenticatorData.length
// 	);

// 	// Return the SHA-256 hash of the verifyData
// 	const outputHash = crypto.createHash("sha256").update(verifyData).digest();
// 	return new Uint8Array(outputHash);
// }

// function copyBytes(
// 	from: Uint8Array,
// 	fromOffset: number,
// 	length: number,
// 	to: Uint8Array,
// 	toOffset: number
// ) {
// 	to.set(from.subarray(fromOffset, fromOffset + length), toOffset);
// }

// function arraysEqual(a: Uint8Array, b: Uint8Array): boolean {
// 	if (a.length !== b.length) return false;
// 	for (let i = 0; i < a.length; i++) {
// 		if (a[i] !== b[i]) return false;
// 	}
// 	return true;
// }
