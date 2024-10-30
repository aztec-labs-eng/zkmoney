// // import { utils } from "@passwordless-id/webauthn";
// import {
// 	AuthenticateOptions,
// 	AuthenticationEncoded,
// 	AuthType,
// 	NamedAlgo,
// 	NumAlgo,
// 	RegisterOptions,
// 	RegistrationEncoded,
// } from "./types.js";
// import * as ethers from "ethers";
// // @ts-ignore
// import * as asn1 from "asn1.js";

// export function randomChallenge() {
// 	return crypto.randomUUID();
// }

// export function toBuffer(txt: string): ArrayBuffer {
// 	return Uint8Array.from(txt, (c) => c.charCodeAt(0)).buffer;
// }

// export function parseBuffer(buffer: ArrayBuffer): string {
// 	return String.fromCharCode(...new Uint8Array(buffer));
// }

// export function toBase64(buffer: ArrayBuffer): string {
// 	const txt = btoa(parseBuffer(buffer)); // base64
// 	return txt.replaceAll("+", "-").replaceAll("/", "_");
// }

// export function toBase64url(buffer: ArrayBuffer): string {
// 	let binary = "";
// 	const bytes = new Uint8Array(buffer);
// 	const len = bytes.byteLength;
// 	for (let i = 0; i < len; i++) {
// 		binary += String.fromCharCode(bytes[i]);
// 	}
// 	const base64 = btoa(binary);
// 	const base64url = base64
// 		.replace(/\+/g, "-")
// 		.replace(/\//g, "_")
// 		.replace(/=+$/, "");
// 	return base64url;
// }

// export function isBase64url(txt: string): boolean {
// 	return txt.match(/^[a-zA-Z0-9\-_]+=*$/) !== null;
// }

// export function parseBase64(txt: string): ArrayBuffer {
// 	txt = txt.replaceAll("-", "+").replaceAll("_", "/"); // base64url -> base64
// 	return toBuffer(atob(txt));
// }

// export function parseBase64url(txt: string): ArrayBuffer {
// 	// No need to replace characters if the input is already base64url
// 	const padding = "=".repeat((4 - (txt.length % 4)) % 4);
// 	const base64 = txt.replace(/-/g, "+").replace(/_/g, "/") + padding;
// 	const binaryString = atob(base64);
// 	const len = binaryString.length;
// 	const bytes = new Uint8Array(len);
// 	for (let i = 0; i < len; i++) {
// 		bytes[i] = binaryString.charCodeAt(i);
// 	}
// 	return bytes.buffer;
// }

// export async function sha256(buffer: ArrayBuffer): Promise<ArrayBuffer> {
// 	return await crypto.subtle.digest("SHA-256", buffer);
// }

// export function concatenateBuffers(buffer1: ArrayBuffer, buffer2: ArrayBuffer) {
// 	var tmp = new Uint8Array(buffer1.byteLength + buffer2.byteLength);
// 	tmp.set(new Uint8Array(buffer1), 0);
// 	tmp.set(new Uint8Array(buffer2), buffer1.byteLength);
// 	return tmp;
// }

// export const data = {
// 	challenge: randomChallenge(),
// 	registerOptions: {
// 		authenticatorType: "auto",
// 		userVerification: "required",
// 		timeout: 0,
// 		attestation: false,
// 	} as RegisterOptions,
// 	authOptions: {
// 		authenticatorType: "auto",
// 		userVerification: "required",
// 		timeout: 0,
// 	} as AuthenticateOptions,
// 	algorithm: "ES256",
// };

// // function derToRS(der: Buffer): Buffer[] {
// // 	var offset: number = 3;
// // 	var dataOffset;

// // 	if (der[offset] == 0x21) {
// // 		dataOffset = offset + 2;
// // 	} else {
// // 		dataOffset = offset + 1;
// // 	}
// // 	const r = der.slice(dataOffset, dataOffset + 32);
// // 	offset = offset + der[offset] + 1 + 1;
// // 	if (der[offset] == 0x21) {
// // 		dataOffset = offset + 2;
// // 	} else {
// // 		dataOffset = offset + 1;
// // 	}
// // 	const s = der.slice(dataOffset, dataOffset + 32);
// // 	return [r, s];
// // }

// // export function derToRS(der: Buffer) {
// // 	let offset = 0;

// // 	if (der[offset++] !== 0x30) {
// // 		throw new Error("Invalid DER encoding: Expected sequence (0x30)");
// // 	}

// // 	const seqLength = der[offset++];
// // 	// Optionally, handle cases where the length is in long form

// // 	if (der[offset++] !== 0x02) {
// // 		throw new Error("Invalid DER encoding: Expected integer (0x02) for r");
// // 	}

// // 	const rLength = der[offset++];
// // 	let r = der.slice(offset, offset + rLength);
// // 	offset += rLength;

// // 	if (der[offset++] !== 0x02) {
// // 		throw new Error("Invalid DER encoding: Expected integer (0x02) for s");
// // 	}

// // 	const sLength = der[offset++];
// // 	let s = der.slice(offset, offset + sLength);
// // 	offset += sLength;

// // 	// Remove leading zeros if present
// // 	if (r[0] === 0x00) {
// // 		r = r.slice(1);
// // 	}
// // 	if (s[0] === 0x00) {
// // 		s = s.slice(1);
// // 	}

// // 	// Ensure r and s are 32 bytes by padding with zeros if necessary
// // 	r = Buffer.concat([Buffer.alloc(32 - r.length, 0), r]);
// // 	s = Buffer.concat([Buffer.alloc(32 - s.length, 0), s]);

// // 	return [r, s];
// // }

// // export function derToRS(derSignature: Buffer): [Buffer, Buffer] {
// // 	let offset = 0;

// // 	// Verify that the signature starts with 0x30 (DER sequence)
// // 	if (derSignature[offset++] !== 0x30) {
// // 		throw new Error("Invalid DER encoding: Expected sequence (0x30)");
// // 	}

// // 	// Read the total length of the sequence
// // 	const seqLength = derSignature[offset++];

// // 	// Handle cases where the length is in long form (not expected for ECDSA signatures)
// // 	if (seqLength & 0x80) {
// // 		const numBytes = seqLength & 0x7f;
// // 		let actualLength = 0;
// // 		for (let i = 0; i < numBytes; i++) {
// // 			actualLength = (actualLength << 8) + derSignature[offset++];
// // 		}
// // 		if (actualLength + 2 !== derSignature.length) {
// // 			throw new Error("Invalid DER encoding: Length mismatch");
// // 		}
// // 	}

// // 	// Parse the r component
// // 	if (derSignature[offset++] !== 0x02) {
// // 		throw new Error("Invalid DER encoding: Expected integer (0x02) for r");
// // 	}

// // 	const rLength = derSignature[offset++];
// // 	let r = derSignature.slice(offset, offset + rLength);
// // 	offset += rLength;

// // 	// Parse the s component
// // 	if (derSignature[offset++] !== 0x02) {
// // 		throw new Error("Invalid DER encoding: Expected integer (0x02) for s");
// // 	}

// // 	const sLength = derSignature[offset++];
// // 	let s = derSignature.slice(offset, offset + sLength);
// // 	offset += sLength;

// // 	// Function to normalize each component to 32 bytes
// // 	const normalize = (component: Buffer): Buffer => {
// // 		// Remove leading 0x00 if present and length > 32
// // 		if (component.length > 32 && component[0] === 0x00) {
// // 			component = component.slice(1);
// // 		}

// // 		// If the component is shorter than 32 bytes, pad with leading zeros
// // 		if (component.length < 32) {
// // 			const padding = Buffer.alloc(32 - component.length, 0x00);
// // 			component = Buffer.concat([padding, component]);
// // 		}

// // 		// If the component is longer than 32 bytes after normalization, throw an error
// // 		if (component.length > 32) {
// // 			throw new Error("Invalid component length after normalization");
// // 		}

// // 		return component;
// // 	};

// // 	// Normalize r and s to ensure they are exactly 32 bytes
// // 	r = normalize(r);
// // 	s = normalize(s);

// // 	return [r, s];
// // }

// // const EcdsaSig = asn1.define("EcdsaSig", function (this: any) {
// // 	this.seq().obj(this.key("r").int(), this.key("s").int());
// // });

// // export function derToRS(derSignature: Buffer): [Buffer, Buffer] {
// // 	const decoded = EcdsaSig.decode(derSignature, "der");

// // 	// Convert BN to Buffer, ensuring 32-byte length
// // 	const r = decoded.r.toArrayLike(Buffer, "be", 32);
// // 	const s = decoded.s.toArrayLike(Buffer, "be", 32);

// // 	return [r, s];
// // }

// export function derToRS(derSignature: Buffer): [Buffer, Buffer] {
// 	let offset = 0;

// 	// Step 1: Verify that the signature starts with 0x30 (DER sequence)
// 	if (derSignature[offset++] !== 0x30) {
// 		throw new Error("Invalid DER encoding: Expected sequence (0x30)");
// 	}

// 	// Step 2: Read the total length of the sequence
// 	let seqLength = derSignature[offset++];

// 	// Handle cases where the length is in long form (unlikely for ECDSA signatures)
// 	if (seqLength & 0x80) {
// 		const numBytes = seqLength & 0x7f;
// 		if (numBytes > 2) {
// 			throw new Error("Invalid DER encoding: Length too long");
// 		}
// 		seqLength = 0;
// 		for (let i = 0; i < numBytes; i++) {
// 			seqLength = (seqLength << 8) + derSignature[offset++];
// 		}
// 	}

// 	// Optional: Check if the sequence length matches the remaining buffer
// 	if (seqLength !== derSignature.length - offset) {
// 		throw new Error("Invalid DER encoding: Length mismatch");
// 	}

// 	// Step 3: Parse the r component
// 	if (derSignature[offset++] !== 0x02) {
// 		throw new Error("Invalid DER encoding: Expected integer (0x02) for r");
// 	}

// 	const rLength = derSignature[offset++];
// 	let r = derSignature.slice(offset, offset + rLength);
// 	offset += rLength;

// 	// Step 4: Parse the s component
// 	if (derSignature[offset++] !== 0x02) {
// 		throw new Error("Invalid DER encoding: Expected integer (0x02) for s");
// 	}

// 	const sLength = derSignature[offset++];
// 	let s = derSignature.slice(offset, offset + sLength);
// 	offset += sLength;

// 	// Step 5: Normalize each component to 32 bytes
// 	const normalize = (component: Buffer, componentName: string): Buffer => {
// 		// Remove leading 0x00 if present and length > 32
// 		if (component.length > 32 && component[0] === 0x00) {
// 			component = component.slice(1);
// 		}

// 		// After removing leading zero, ensure the component is not longer than 32 bytes
// 		if (component.length > 32) {
// 			throw new Error(
// 				`Invalid ${componentName} length after removing leading zero`
// 			);
// 		}

// 		// If the component is shorter than 32 bytes, pad with leading zeros
// 		if (component.length < 32) {
// 			const padding = Buffer.alloc(32 - component.length, 0x00);
// 			component = Buffer.concat([padding, component]);
// 		}

// 		return component;
// 	};

// 	r = normalize(r, "r");
// 	s = normalize(s, "s");

// 	return [r, s];
// }
// export function bufferFromBase64(value: string): Buffer {
// 	return Buffer.from(value, "base64");
// }

// export function bufferToHex(buffer: ArrayBufferLike): string {
// 	return "0x".concat(
// 		[...new Uint8Array(buffer)]
// 			.map((b) => b.toString(16).padStart(2, "0"))
// 			.join("")
// 	);
// }

// async function getKey(pubkey: ArrayBufferLike) {
// 	const algoParams = {
// 		name: "ECDSA",
// 		namedCurve: "P-256",
// 		hash: "SHA-256",
// 	};
// 	return await crypto.subtle.importKey("spki", pubkey, algoParams, true, [
// 		"verify",
// 	]);
// }

// export async function getPubkey(pubkey: string): Promise<Buffer> {
// 	const pubKeyBuffer = bufferFromBase64(pubkey as string);
// 	const rawPubkey = await crypto.subtle.exportKey(
// 		"jwk",
// 		await getKey(pubKeyBuffer)
// 	);
// 	const { x, y } = rawPubkey;

// 	if (!x || !y) throw new Error("Invalid public key");

// 	const xBuffer = bufferFromBase64(x);
// 	const yBuffer = bufferFromBase64(y);

// 	return Buffer.concat([xBuffer, yBuffer]);
// }

// export async function getSignature(_signature: string) {
// 	console.log("sig buffer: ", bufferFromBase64(_signature));
// 	const signatureParsed = derToRS(bufferFromBase64(_signature));
// 	console.log("signatureParsed: ", signatureParsed);
// 	console.log("signatureParsed len: ", signatureParsed.length);

// 	console.log(
// 		"bufferToHex(signatureParsed[0]): ",
// 		bufferToHex(signatureParsed[0])
// 	);
// 	console.log(
// 		"bufferToHex(signatureParsed[1]): ",
// 		bufferToHex(signatureParsed[1])
// 	);

// 	return Buffer.concat([signatureParsed[0], signatureParsed[1]]);
// }
