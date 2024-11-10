import { AuthWitness } from "@aztec/circuit-types";
import { Fr } from "@aztec/foundation/fields";
import { AztecAddress, TxExecutionRequest, SentTx } from "@aztec/aztec.js";
import { padDeploymentArgs, padWitness } from "../utils";
import { KernelAuthWitnessProviderInterface } from "../KernelAccountContract.js";
import { getKernelWallet } from "../index.js";
import { SIGN_KEY_TYPE } from "src/backend/services/AccountStorage";
import { pxe } from "src/utils";

export type MultisigOwner = {
	address: string;
	weight: number;
};

export class MultisigAuthenticator
	implements KernelAuthWitnessProviderInterface
{
	private accountAddress: AztecAddress | undefined;

	constructor(
		private moduleAddress: AztecAddress,
		private owners: MultisigOwner[],
		private secretKey: Fr,
		private threshold: number
	) {}

	initialize(accountAddress: AztecAddress) {
		this.accountAddress = accountAddress;
	}

	getAddress(): AztecAddress {
		return this.moduleAddress;
	}

	getAccountAddress(): AztecAddress {
		if (!this.accountAddress) {
			throw new Error("Kernel account address not set");
		}
		return this.accountAddress;
	}

	getOwners(): MultisigOwner[] {
		return this.owners;
	}

	getOwnerAddresses(): AztecAddress[] {
		return this.owners.map((owner) => AztecAddress.fromString(owner.address));
	}

	getSecretKey(): Fr {
		return this.secretKey;
	}

	getThreshold(): number {
		return this.threshold;
	}

	getSigningType() {
		return SIGN_KEY_TYPE.MULTISIG;
	}

	getDeploymentArgs() {
		const args: Fr[] = [
			new Fr(this.owners.length),
			new Fr(this.threshold),
			...this.owners.flatMap((owner) => [
				// owner.address.toField(),
				AztecAddress.fromString(owner.address).toField(),
				new Fr(owner.weight),
			]),
		];
		console.log("args", args);
		const paddedArgs = padDeploymentArgs(args);
		// console.log("paddedArgs: ", paddedArgs);
		console.log("this.moduleAddress: ", this.moduleAddress.toString());

		for (const arg of paddedArgs) {
			if (arg !== Fr.ZERO) {
				console.log("arg: ", arg.toString());
			}
		}

		return [this.moduleAddress, paddedArgs];
	}

	// async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
	// 	console.log("createAuthWit...");
	// 	console.log("messageHash: ", messageHash.toString());

	// 	if (!this.accountAddress) {
	// 		throw new Error("Kernel account address not set");
	// 	}

	// 	let ownersApproved: Fr[] = [];

	// 	console.log("this.moduleAddress: ", this.moduleAddress.toString());

	// 	for (let i = 0; i < this.owners.length; i++) {
	// 		ownersApproved.push(new Fr(0));
	// 		// ownersApproved.push(this.owners[i].wallet.getAddress().toField());
	// 		ownersApproved.push(
	// 			AztecAddress.fromString(this.owners[i].address).toField()
	// 		);
	// 	}

	// 	console.log("ownersApproved", ownersApproved);

	// 	// const signerLen = new Fr(ownersApproved.length / 2);
	// 	// console.log("signerLen", signerLen.toString());

	// 	// TODO: can fetch this from MultisigStorage
	// 	const signerLen = new Fr(3);

	// 	const witness = padWitness([
	// 		this.moduleAddress,
	// 		signerLen,
	// 		...ownersApproved,
	// 	]);
	// 	// console.log("witness: ", witness);
	// 	// return Promise.resolve(new AuthWitness(messageHash, witness));
	// 	return new AuthWitness(messageHash, witness);
	// }

	async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
		console.log("createAuthWit...");
		console.log("messageHash: ", messageHash.toString());
		return new AuthWitness(messageHash, [Fr.random(), Fr.random()]);
	}

	// async approveHashesReturnAuthWitness(
	// 	signingOwners: AccountWallet[],
	// 	messageHash: Fr,
	// 	signing: boolean
	// ): Promise<AuthWitness> {
	// 	if (!this.accountAddress) {
	// 		throw new Error("Kernel account address not set");
	// 	}

	// 	let ownersApproved: Fr[] = [];
	// 	for (const owner of signingOwners) {
	// 		if (signing) {
	// 			await this.approveHash(owner, messageHash);
	// 		}

	// 		ownersApproved.push(new Fr(0));
	// 		ownersApproved.push(owner.getAddress().toField());
	// 	}

	// 	const witness = padWitness([
	// 		this.moduleAddress,
	// 		new Fr(signingOwners.length),
	// 		...ownersApproved,
	// 	]);

	// 	return new AuthWitness(messageHash, witness);
	// }

	async approveHashesReturnAuthWitness(
		owners: AztecAddress[],
		messageHash: Fr
	): Promise<AuthWitness> {
		if (!this.accountAddress) {
			throw new Error("Kernel account address not set");
		}

		let ownersApproved: Fr[] = [];
		for (const owner of owners) {
			ownersApproved.push(new Fr(0));
			ownersApproved.push(owner.toField());
		}

		const witness = padWitness([
			this.moduleAddress,
			new Fr(owners.length),
			...ownersApproved,
		]);

		return new AuthWitness(messageHash, witness);
	}

	// async approveHash(owner: AccountWallet, messageHash: Fr) {
	// 	if (!this.accountAddress) {
	// 		throw new Error("Kernel account address not set");
	// 	}

	// 	const multisigModuleContract = await MultisigModuleContract.at(
	// 		this.moduleAddress,
	// 		owner
	// 	);

	// 	console.log("messageHash in approveHash: ", messageHash.toString());
	// 	return await multisigModuleContract.methods
	// 		.approve_hash(this.accountAddress, messageHash)
	// 		.send()
	// 		.wait();
	// }

	async sendMultisigTx(txRequest: TxExecutionRequest) {
		console.log("sendMultisigTx...");
		if (!this.accountAddress) {
			throw new Error("Kernel account address not set");
		}

		const kernelAccount = await getKernelWallet(
			// this.pxe,
			pxe,
			this.accountAddress,
			this
		);

		const simulatedTx = await kernelAccount.simulateTx(txRequest, true);
		console.log("simulation done: ");
		const provenTx = await kernelAccount.proveTx(
			txRequest,
			simulatedTx.privateExecutionResult
		);
		console.log("proving done: ");
		const sentTx = new SentTx(
			kernelAccount,
			kernelAccount.sendTx(provenTx.toTx())
		);
		console.log("sending done: ");
		return await sentTx.wait();
	}
}
