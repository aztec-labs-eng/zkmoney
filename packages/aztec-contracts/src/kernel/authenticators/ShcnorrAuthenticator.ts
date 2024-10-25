import { AuthWitness } from "@aztec/circuit-types";
import { Ecdsa, Schnorr } from "@aztec/circuits.js/barretenberg";
import { Fr, GrumpkinScalar } from "@aztec/foundation/fields";
import { AztecAddress } from "@aztec/circuits.js";
import { padDeploymentArgs, padWitness } from "../utils/padder.js";
import { KernelAuthWitnessProviderInterface } from "../KernelAccountContract.js";

export class SchnorrAuthenticator
	implements KernelAuthWitnessProviderInterface
{
	constructor(
		private address: AztecAddress,
		private signingPrivateKey: GrumpkinScalar
	) {}

	getAddress(): AztecAddress {
		return this.address;
	}

	getSigningPrivateKey(): GrumpkinScalar {
		return this.signingPrivateKey;
	}

	getDeploymentArgs() {
		const signingPublicKey = new Schnorr().computePublicKey(
			this.signingPrivateKey
		);

		// Start of Selection
		return [
			this.address,
			padDeploymentArgs([signingPublicKey.x, signingPublicKey.y]),
		];
	}

	createAuthWit(messageHash: Fr): Promise<AuthWitness> {
		const signature = new Schnorr().constructSignature(
			messageHash.toBuffer(),
			this.signingPrivateKey
		);

		const witness = padWitness([this.address, ...signature.e, ...signature.s]);
		return Promise.resolve(new AuthWitness(messageHash, witness));
	}
}
