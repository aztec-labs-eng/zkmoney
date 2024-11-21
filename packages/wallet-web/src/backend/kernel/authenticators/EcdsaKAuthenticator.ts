import { AuthWitness } from "@aztec/circuit-types";
import { Ecdsa } from "@aztec/circuits.js/barretenberg";
import { Fr } from "@aztec/foundation/fields";
import { AztecAddress } from "@aztec/circuits.js";
import { padDeploymentArgs, padWitness } from "../utils";
import { KernelAuthWitnessProviderInterface } from "../KernelAccountContract.js";
import { SIGN_KEY_TYPE } from "src/backend/services/AccountStorage";

export class EcdsaKAuthenticator implements KernelAuthWitnessProviderInterface {
	constructor(
		private address: AztecAddress,
		private signingPrivateKey: Buffer
	) {}

	getAddress(): AztecAddress {
		return this.address;
	}

	getSigningPrivateKey(): Buffer {
		return this.signingPrivateKey;
	}

	getDeploymentArgs() {
		const signingPublicKey = new Ecdsa().computePublicKey(
			this.signingPrivateKey
		);

		return [this.address, padDeploymentArgs(signingPublicKey)];
	}

	getSigningType() {
		return SIGN_KEY_TYPE.ECDSA_K256;
	}
	createAuthWit(messageHash: Fr): Promise<AuthWitness> {
		const signature = new Ecdsa().constructSignature(
			messageHash.toBuffer(),
			this.signingPrivateKey
		);

		const witness = padWitness([this.address, ...signature.r, ...signature.s]);
		return Promise.resolve(new AuthWitness(messageHash, witness));
	}
}
