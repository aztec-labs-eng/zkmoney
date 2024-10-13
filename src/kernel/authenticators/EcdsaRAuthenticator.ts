import { AuthWitness } from "@aztec/circuit-types";
import { Ecdsa } from "@aztec/circuits.js/barretenberg";
import { Fr } from "@aztec/foundation/fields";
import { AztecAddress } from "@aztec/circuits.js";
import { padDeploymentArgs, padWitness } from "../utils/padder.js";
import { KernelAuthWitnessProviderInterface } from "../KernelAccountContract.js";
import { authenticateWebAuthn } from "../../webauthn/webauthn.js";

export class EcdsaRAuthenticator implements KernelAuthWitnessProviderInterface {
	constructor(
		private address: AztecAddress,
		private credentialId: string,
		private publicKey: Buffer
	) {}

	getAddress(): AztecAddress {
		return this.address;
	}

	getDeploymentArgs() {
		// const concatenatedrgs = Buffer.concat([
		// 	Buffer.from(this.credentialId, "base64"), // TODO is credential id base64?
		// 	this.publicKey,
		// ]);

		// console.log("concatenatedrgs: ", concatenatedrgs);
		// return [this.address, padDeploymentArgs(concatenatedrgs)];
		console.log("this.address: ", this.address);
		console.log("this.publicKey: ", this.publicKey);
		return [this.address, padDeploymentArgs(this.publicKey)];
	}

	async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
		console.log("createAuthWit...");
		const [signature, webauthnInputs] = await authenticateWebAuthn(
			this.credentialId,
			messageHash.toString()
		);

		const witness = padWitness([this.address, ...signature.r, ...signature.s]);
		return Promise.resolve(new AuthWitness(messageHash, witness));
	}
}

/*

- combine random challenge and message when authorizing
- use message hash as challenge
- should brainstorm more on how the same credential could also be used for encryption key too.

- TODO: 
how to extract real message for r1 verification in smart contract?
can it be done off-chain here?

*/
