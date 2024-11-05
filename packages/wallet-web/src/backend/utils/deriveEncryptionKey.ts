import { Fr } from "@aztec/circuits.js";
import { mnemonicToSeedSync, entropyToMnemonic } from "bip39";
import { BIP32Factory } from "bip32";
import * as tinySecp256k1 from "tiny-secp256k1";

// TODO: figure out what coin type to use.
const COIN_TYPE = "60";

export function deriveMasterSecretKey(entropy: string, index: number): Fr {
	const mnemonic = deriveMnemonic(entropy);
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

function deriveMnemonic(entropy: string): string {
	// Ensure the entropy is in the correct format and length
	const entropyBuffer = Buffer.from(
		entropy.startsWith("0x") ? entropy.slice(2) : entropy,
		"hex"
	);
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
