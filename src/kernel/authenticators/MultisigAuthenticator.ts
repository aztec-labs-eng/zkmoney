import { AuthWitness } from "@aztec/circuit-types";
import { Fr } from "@aztec/foundation/fields";
import { PXE } from "@aztec/aztec.js";
import { AztecAddress } from "@aztec/circuits.js";
import { padDeploymentArgs, padWitness } from "../utils/padder.js";
import { KernelAuthWitnessProviderInterface } from "../KernelAccountContract.js";
import { MultisigModuleContract } from "../../artifacts/MultisigModule.js";
import { getKernelWallet } from "../index.js";

export type MultisigOwner = {
	address: AztecAddress;
	weight: Fr;
};

export class MultisigAuthenticator
	implements KernelAuthWitnessProviderInterface
{
	private kernelAccountAddress: AztecAddress | undefined;

	constructor(
		private pxe: PXE,
		private address: AztecAddress,
		private owners: MultisigOwner[],
		private secretKey: Fr,
		private threshold: number
	) {}

	initialize(kernelAccountAddress: AztecAddress) {
		this.kernelAccountAddress = kernelAccountAddress;
	}

	getAddress(): AztecAddress {
		return this.address;
	}

	getKernelAccountAddress(): AztecAddress {
		if (!this.kernelAccountAddress) {
			throw new Error("Kernel account address not set");
		}
		return this.kernelAccountAddress;
	}

	getOwners(): MultisigOwner[] {
		return this.owners;
	}

	getOwnerAddresses(): AztecAddress[] {
		return this.owners.map((owner) => owner.address);
	}

	getSecretKey(): Fr {
		return this.secretKey;
	}

	getThreshold(): number {
		return this.threshold;
	}

	getDeploymentArgs() {
		const args: Fr[] = [
			new Fr(this.owners.length),
			new Fr(this.threshold),
			// this.secretKey,
			...this.owners.flatMap((owner) => [
				owner.address.toField(),
				owner.weight,
			]),
		];
		console.log("args", args);
		const paddedArgs = padDeploymentArgs(args);
		// console.log("paddedArgs: ", paddedArgs);
		console.log("this.address: ", this.address.toString());

		for (const arg of paddedArgs) {
			if (arg !== Fr.ZERO) {
				console.log("arg: ", arg.toString());
			}
		}

		return [this.address, paddedArgs];
	}

	async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
		console.log("createAuthWit...");
		if (!this.kernelAccountAddress) {
			throw new Error("Kernel account address not set");
		}

		const wallet = await getKernelWallet(this.pxe, this.secretKey, this);
		const multisigModuleContract = await MultisigModuleContract.at(
			this.address,
			wallet
		);

		let ownersApproved: Fr[] = [];

		for (const owner of this.owners) {
			// how to get kernelAccountAddress address
			const approvedHash = await multisigModuleContract.methods
				.get_approved_hash(this.kernelAccountAddress, owner, messageHash)
				.simulate();
			console.log("approvedHash", approvedHash);

			if (approvedHash == 1n) {
				ownersApproved.push(new Fr(0n));
				ownersApproved.push(owner.address.toField());
			}
		}

		console.log("ownersApproved", ownersApproved);

		const signerLen = new Fr(ownersApproved.length / 2);

		const witness = padWitness([this.address, signerLen, ...ownersApproved]);
		return Promise.resolve(new AuthWitness(messageHash, witness));
	}

	// TODO: approve hash method..? it needs module contract instantiation with wallet.
}
