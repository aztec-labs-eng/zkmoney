import { AuthWitness } from "@aztec/circuit-types";
import { Fr } from "@aztec/foundation/fields";
import { AztecAddress } from "@aztec/circuits.js";
import { padDeploymentArgs, padWitness } from "../utils/padder.js";
import { KernelAuthWitnessProviderInterface } from "../KernelAccountContract.js";
import { authenticateWebAuthn } from "../../webauthn/webauthn.js";

// TODO: how to recover authenticator? using credential id to get pubkeys?
// i guess wed need registry or smth

export class WebauthnAuthenticator
	implements KernelAuthWitnessProviderInterface
{
	constructor(
		private address: AztecAddress,
		private credentialId: string,
		private publicKey: Buffer
	) {}

	getAddress() {
		return this.address;
	}

	getDeploymentArgs() {
		return [this.address, padDeploymentArgs(this.publicKey)];
	}

	async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
		console.log("createAuthWit...");
		// const [signature, webauthnMessageData] = await authenticateWebAuthn(
		// 	this.credentialId,
		// 	messageHash.toString()
		// );
		const signature = await authenticateWebAuthn(
			this.credentialId,
			messageHash.toString()
		);

		console.log("signature in createAuthWit: ", signature);
		console.log("Array.from(signature): ", Array.from(signature));
		const witness = padWitness([this.address, ...Array.from(signature)]);
		console.log("witness in createAuthWit: ", witness);
		return Promise.resolve(new AuthWitness(messageHash, witness));
	}
}
