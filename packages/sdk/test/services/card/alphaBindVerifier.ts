/* eslint-disable */
// Verifier of the card auth bind for the zk.money wallet's alpha account (SH-SFR-17, RI-8).
//
// The wallet signs the bind field with `AlphaAuthProvider.createAuthWit(field)`. The result is an AuthWitness of
// 500 fields. This file takes that witness and checks, with no access to the node:
//   1. the account address equals the address derived from the class ID, the salt, the account's public keys and the
//      immutables hash, which is the hash of the passkey set that the witness carries;
//   2. the key of the witness (x || y) is in that passkey set;
//   3. the signature over the bind field is valid for the account class: WebAuthn P-256 (the production class) or
//      ECDSA k256 (the test class), as the class contract checks it.
// It does not trust any value of the proof that it can recompute.
//
// Dependencies: @aztec-labs/foundation, @aztec-labs/stdlib (6.0.0), @noble/curves (1.9.x) and @noble/hashes.
// Pure: no I/O. `verifyAlphaBind` never throws: any malformed input gives false.
//
// Witness layout (packages/contracts/contracts/alpha/alpha_account/src/authwit.nr). Each of the 500 fields of the
// witness is one entry; every entry but the slots holds one byte:
//   [0..31]    pub_key_x          [32..63]   pub_key_y          [64..127]  signature (r || s)
//   [128..164] authenticator_data (37 bytes, WebAuthn only)     [165]      client_data_json_len (WebAuthn only)
//   [166..484] client_data_json (319 bytes at most, WebAuthn only)
//   [485..492] the passkey set: 8 field elements, the passkey hashes in ascending order and then zeros.

import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon";
import { Fr } from "@aztec-labs/foundation/curves/bn254";
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address";
import { computeContractAddressFromInstance } from "@aztec-labs/stdlib/contract";
import { PublicKeys } from "@aztec-labs/stdlib/keys";
import { p256 } from "@noble/curves/p256";
import { secp256k1 } from "@noble/curves/secp256k1";
import { sha256 } from "@noble/hashes/sha256";

export const MAX_WITNESS_LEN = 500;
export const MAX_ACCOUNT_PASSKEYS = 8;
const PUBKEY_X = 0;
const PUBKEY_Y = 32;
const SIGNATURE = 64;
const AUTHENTICATOR_DATA = 128;
const AUTHENTICATOR_DATA_LEN = 37;
const CLIENT_DATA_JSON_LEN = 165;
const CLIENT_DATA_JSON = 166;
const MAX_CLIENT_DATA_JSON_LEN = 319;
const PASSKEY_SET = 485;

// sha256_to_field("ALPHA_KEY") and sha256_to_field("ALPHA_KEYS"): the separators of
// contracts/alpha/lib/src/keys.nr, which oxide's `account_address` also uses.
const DOM_SEP__PASSKEY_IMMUTABLES = 0xd8495d95c87d89027e5766fbedd796b4e6da2d3a6f13b99b55bc182177530cn;
const DOM_SEP__PASSKEY_SET_IMMUTABLES = 0x2b4d0c08148783033eb8ecf21f84cd7a0855df337cae09709fb65b46efdbdfn;

// The signature scheme of each alpha account class that the wallet ships (packages/contracts/pinned/pins.json).
// A class that is not here is refused. The simulated class checks no signature, so it can never bind.
export type AlphaScheme = "webauthn-p256" | "ecdsa-k256";
export const ALPHA_CLASS_SCHEMES: Readonly<Record<string, AlphaScheme>> = {
	// alpha_account: production, WebAuthn.
	"0x03461842e6b1ea47d624dd2b09496d72b047f8809f1dc16aa658df76781ecd84": "webauthn-p256",
	// alpha_account_test: ECDSA k256 over sha256 of the message.
	"0x04abb9c3fdb9f8ebff0813bd5ee2dab0b09f9f3423e7cf9e0740bfebc9714568": "ecdsa-k256",
};

export type AlphaBindProof = {
	/** The class ID of the account contract, Fr hex. It must be a key of ALPHA_CLASS_SCHEMES. */
	classId: string;
	/** The AuthWitness fields: 500 entries, each as 32 bytes big-endian, concatenated and hex. */
	witness: string;
	/** The account's salt, Fr hex (1 for the wallet's accounts). */
	salt: string;
	/** `PublicKeys.toString()` of the account. */
	publicKeys: string;
	/** Optional: the 8 slots of the passkey set (Fr hex). When given, they must equal the slots of the witness. */
	passkeySet?: string[];
	/** Other fields of the proof (accountKind, signingPublicKey, immutablesHash, signature) are not used: they are rechecked. */
	[key: string]: unknown;
};

const ADDRESS = /^0x[0-9a-fA-F]{64}$/;

function fieldsOf(witnessHex: string): bigint[] | null {
	const hex = witnessHex.startsWith("0x") ? witnessHex.slice(2) : witnessHex;
	if (hex.length !== MAX_WITNESS_LEN * 64 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
	const out: bigint[] = [];
	for (let i = 0; i < MAX_WITNESS_LEN; i++) out.push(BigInt(`0x${hex.slice(i * 64, i * 64 + 64)}`));
	return out;
}

// The bytes of fields [from, from + length). A field above 255 is not a byte, and the contract's `as u8` would
// truncate it: refuse it instead.
function bytesOf(fields: bigint[], from: number, length: number): Uint8Array | null {
	const out = new Uint8Array(length);
	for (let i = 0; i < length; i++) {
		const v = fields[from + i];
		if (v === undefined || v > 255n) return null;
		out[i] = Number(v);
	}
	return out;
}

const bigOf = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);

// `compute_passkey_hash` of keys.nr: poseidon2 with the separator over the key as four 16-byte limbs.
async function passkeyHash(x: Uint8Array, y: Uint8Array): Promise<bigint> {
	const h = await poseidon2Hash([
		new Fr(DOM_SEP__PASSKEY_IMMUTABLES),
		new Fr(bigOf(x.subarray(0, 16))),
		new Fr(bigOf(x.subarray(16))),
		new Fr(bigOf(y.subarray(0, 16))),
		new Fr(bigOf(y.subarray(16))),
	]);
	return h.toBigInt();
}

// `compute_passkey_set_immutables_hash` of keys.nr: the account's `immutables_hash`.
async function setHash(slots: bigint[]): Promise<Fr> {
	return poseidon2Hash([new Fr(DOM_SEP__PASSKEY_SET_IMMUTABLES), ...slots.map((s) => new Fr(s))]);
}

function b64url(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("base64url");
}

const bytes32 = (v: bigint) => Uint8Array.from(Buffer.from(v.toString(16).padStart(64, "0"), "hex"));

// verify_webauthn_p256 of webauthn.nr. The challenge is the 32 bytes of the message, base64url without padding, at
// offset 36 of the client data JSON, which begins `{"type":"webauthn.get","challenge":"`. The signed data is the
// authenticator data and the sha256 of the client data JSON. The signature is P-256 over the sha256 of the signed data.
function verifyWebauthn(fields: bigint[], message: bigint, pub: { x: Uint8Array; y: Uint8Array }): boolean {
	const signature = bytesOf(fields, SIGNATURE, 64);
	const authData = bytesOf(fields, AUTHENTICATOR_DATA, AUTHENTICATOR_DATA_LEN);
	const jsonLen = Number(fields[CLIENT_DATA_JSON_LEN]);
	if (!signature || !authData) return false;
	if (!Number.isInteger(jsonLen) || jsonLen < 80 || jsonLen > MAX_CLIENT_DATA_JSON_LEN) return false;
	const json = bytesOf(fields, CLIENT_DATA_JSON, jsonLen);
	if (!json) return false;
	if ((authData[32] & 1) === 0) return false; // the user-presence flag
	const prefix = Buffer.from(json.subarray(0, 36)).toString("utf8");
	if (prefix !== '{"type":"webauthn.get","challenge":"') return false;
	const challenge = Buffer.from(json.subarray(36, 36 + 43)).toString("utf8");
	if (challenge !== b64url(bytes32(message))) return false;
	if (json[36 + 43] !== 0x22) return false; // the challenge ends with its closing quote
	const signed = new Uint8Array(AUTHENTICATOR_DATA_LEN + 32);
	signed.set(authData, 0);
	signed.set(sha256(json), AUTHENTICATOR_DATA_LEN);
	const hashed = sha256(signed);
	const key = new Uint8Array(65);
	key[0] = 4;
	key.set(pub.x, 1);
	key.set(pub.y, 33);
	return p256.verify(signature, hashed, key, { prehash: false, lowS: false });
}

// verify_ecdsa_k256 of alpha_account_test: secp256k1 over sha256 of the 32 bytes of the message.
function verifyK256(fields: bigint[], message: bigint, pub: { x: Uint8Array; y: Uint8Array }): boolean {
	const signature = bytesOf(fields, SIGNATURE, 64);
	if (!signature) return false;
	const key = new Uint8Array(65);
	key[0] = 4;
	key.set(pub.x, 1);
	key.set(pub.y, 33);
	return secp256k1.verify(signature, sha256(bytes32(message)), key, { prehash: false, lowS: false });
}

/**
 * Checks that `account` signed `message` with a key of its own passkey set.
 * `message` is the bind field, `bindFieldOf(bindMessage(...))`: a field element below the modulus.
 */
export async function verifyAlphaBind(
	account: string,
	message: Fr | bigint,
	proof: AlphaBindProof,
): Promise<boolean> {
	try {
		if (!ADDRESS.test(account)) return false;
		const messageValue = typeof message === "bigint" ? message : message.toBigInt();
		const scheme = ALPHA_CLASS_SCHEMES[proof.classId.toLowerCase()];
		if (!scheme) return false;
		const fields = fieldsOf(proof.witness);
		if (!fields) return false;

		// The passkey set of the witness, and the key that signed.
		const slots = fields.slice(PASSKEY_SET, PASSKEY_SET + MAX_ACCOUNT_PASSKEYS);
		if (proof.passkeySet) {
			if (proof.passkeySet.length !== MAX_ACCOUNT_PASSKEYS) return false;
			if (proof.passkeySet.some((s, i) => BigInt(s) !== slots[i])) return false;
		}
		const x = bytesOf(fields, PUBKEY_X, 32);
		const y = bytesOf(fields, PUBKEY_Y, 32);
		if (!x || !y) return false;
		const keyHash = await passkeyHash(x, y);
		if (keyHash === 0n || !slots.includes(keyHash)) return false;

		// The address: the class, the salt, no initializer, the hash of the set, and the account's keys.
		const instance = {
			version: 2 as const,
			salt: Fr.fromHexString(proof.salt),
			deployer: AztecAddress.ZERO,
			currentContractClassId: Fr.fromHexString(proof.classId),
			originalContractClassId: Fr.fromHexString(proof.classId),
			initializationHash: Fr.ZERO,
			immutablesHash: await setHash(slots),
			publicKeys: PublicKeys.fromString(proof.publicKeys),
		};
		const address = await computeContractAddressFromInstance(instance);
		if (address.toString().toLowerCase() !== account.toLowerCase()) return false;

		// The signature, as the class contract checks it.
		return scheme === "webauthn-p256"
			? verifyWebauthn(fields, messageValue, { x, y })
			: verifyK256(fields, messageValue, { x, y });
	} catch {
		return false;
	}
}
