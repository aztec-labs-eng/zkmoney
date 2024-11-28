import { Fr } from "@aztec/circuits.js";
import {
	mnemonicToSeedSync,
	entropyToMnemonic,
	wordlists,
	validateMnemonic,
} from "bip39";
import { BIP32Factory } from "bip32";
import * as tinySecp256k1 from "tiny-secp256k1";
// TODO: figure out what coin type to use.
const COIN_TYPE = "60";

export function deriveMasterSecretKeyFromEntropy(
	entropy: string,
	index: number
): Fr {
	const mnemonic = deriveMnemonic(entropy);
	return deriveMasterSecretKeyFromMnemonic(mnemonic, index);
}

export async function createSecretKeyFromMnemonic(
	mnemonic: string,
	index: number
): Promise<Fr | undefined> {
	const secretKey = deriveMasterSecretKeyFromMnemonic(mnemonic, index);
	return secretKey;
}

export function deriveMasterSecretKeyFromMnemonic(
	mnemonic: string,
	index: number
): Fr {
	const privateKey = derivePrivateKey(mnemonic, index);
	// Convert Buffer to BigInt
	const privateKeyBigInt = BigInt("0x" + privateKey.toString("hex"));

	if (privateKeyBigInt > Fr.MODULUS) {
		const secretKey = new Fr(privateKeyBigInt % Fr.MODULUS);
		return secretKey;
	} else {
		return new Fr(privateKeyBigInt);
	}
}

/**
 * Derives a 12-word mnemonic from the given entropy.
 * Ensures that the entropy is exactly 128 bits (16 bytes).
 *
 * @param entropy - A hexadecimal string representing the entropy.
 * @returns A 12-word mnemonic.
 * @throws Error if entropy is not 128 bits.
 */
export function deriveMnemonic(entropy: string): string {
	// Remove '0x' prefix if present
	let entropyHex = entropy.startsWith("0x") ? entropy.slice(2) : entropy;

	// Convert to Buffer
	let entropyBuffer = Buffer.from(entropyHex, "hex");

	// Ensure entropy is exactly 16 bytes (128 bits)
	if (entropyBuffer.length > 16) {
		// Truncate to 16 bytes
		entropyBuffer = Buffer.from(entropyBuffer.slice(0, 16));
	} else if (entropyBuffer.length < 16) {
		throw new Error(
			"Entropy must be at least 128 bits (16 bytes) for a 12-word mnemonic."
		);
	}

	return entropyToMnemonic(entropyBuffer);
}

function derivePrivateKey(mnemonic: string, index: number): Buffer {
	const seed = mnemonicToSeedSync(mnemonic);
	const node = BIP32Factory(tinySecp256k1).fromSeed(seed);
	const childNode = node.derivePath(`m/44'/${COIN_TYPE}'/0'/0/${index}`);
	if (!childNode.privateKey) {
		throw new Error(
			"Unable to derive private key from the given mnemonic and index."
		);
	}

	return Buffer.from(childNode.privateKey);
}

export async function createMnemonic(): Promise<string> {
	const rand = Fr.random();
	return deriveMnemonic(rand.toString());
}

// export function validateSeedPhrase(seedPhrase: string): {
// 	isValid: boolean;
// 	error?: string;
// } {
export function validateSeedPhrase(seedPhrase: string[]): boolean {
	// Trim and normalize the input
	const trimmedSeed = seedPhrase.join(" ").trim().toLowerCase();

	// Split the seed phrase into words
	const words = trimmedSeed.split(/\s+/);
	console.log("words: ", words);
	console.log("words.length: ", words.length);

	// Check if the seed phrase has exactly 12 words
	if (words.length !== 12) {
		// return {
		// 	isValid: false,
		// 	error: "Seed phrase must contain exactly 12 words.",
		// };
		console.log("Seed phrase must contain exactly 12 words.");
		return false;
	}

	// Check if all words are in the BIP-39 word list
	const wordList = wordlists.english;
	for (const word of words) {
		if (!wordList.includes(word)) {
			// return { isValid: false, error: `Invalid word detected: "${word}".` };
			console.log(`Invalid word detected: "${word}".`);
			return false;
		}
	}

	// Validate the checksum by attempting to convert to entropy
	const isValidChecksum = validateMnemonic(trimmedSeed);
	if (!isValidChecksum) {
		console.log("Invalid seed phrase checksum.");
		return false;
	}

	return true;
}
