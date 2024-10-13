import { register, authenticate, getPublicKey } from "./client.js";
import * as utils from "./helper.js";
import * as ethers from "ethers";
import { RegistrationEncoded } from "./types.js";

type KeyPairResult = {
	pubkey: Buffer;
	id: string;
};
export async function getKeyPairAndID(
	name: string
): Promise<KeyPairResult | undefined> {
	const username = "Obsion:" + name;
	let res: RegistrationEncoded | undefined = undefined;

	const challenge = "90ab5597-cee4-494f-aa84-1fe18b6e6e7d";
	console.log("challenge: ", challenge);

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
): Promise<[string, string]> {
	let result;
	try {
		result = await authenticate(
			credentialId ? [credentialId] : [],
			// utils.data.challenge,
			message,
			utils.data.authOptions
		);
	} catch (e) {
		console.warn(e);
	}

	console.log("result: ", result);

	return ["", ""];

	// const [signature, webauthnInputs] = await getWebAuthnInputs(
	// 	result?.signature,
	// 	result?.authenticatorData,
	// 	result?.clientData
	// );

	// return [signature, webauthnInputs];
}

async function getWebAuthnInputs(
	_signature: string,
	_authenticatorData: string,
	_clientData: string
) {
	const signature = await utils.getSignature(_signature);
	const authenticatorData = utils.bufferFromBase64(_authenticatorData);
	const clientData = utils.bufferFromBase64(_clientData);
	const challengeOffset =
		clientData.indexOf("226368616c6c656e6765223a", 0, "hex") + 12 + 1;
	const challenge = utils.data.challenge;

	console.log("authenticatorData: ", utils.bufferToHex(authenticatorData));
	console.log("clientData: ", utils.bufferToHex(clientData));
	console.log("challengeOffset: ", challengeOffset);
	console.log("challenge: ", challenge);

	const abiCoder = new ethers.AbiCoder();
	const webauthnInputs = abiCoder.encode(
		["bytes", "bytes1", "bytes", "string", "uint"],
		[authenticatorData, "0x05", clientData, challenge, challengeOffset]
	);

	return [signature, ethers.getBytes(webauthnInputs)];
}

/*

export async function getPubkeyByCredentialId(id: string[]): Promise<any> {
	const publicKey = await getPublicKey(
		id,
		utils.data.challenge,
		utils.data.authOptions
	);

	// TODO: is this necessary?
	navigator.credentials
		.get({ publicKey })
		.then((credentialInfo) => {
			// Credential information is available in credentialInfo
			console.log(credentialInfo);
		})
		.catch((error) => {
			console.error(error);
		});

	const info = await navigator.credentials.get({ publicKey });
	console.log("info: ", info);
}
	
*/
