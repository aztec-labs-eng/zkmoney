import {
	AccountStorage,
	KernelAccountWalletWithKey,
	MultisigModuleContract,
} from "..";
import {
	MultisigAuthenticator,
	MultisigOwner,
} from "../kernel/authenticators/MultisigAuthenticator";
import { AztecAddress, CompleteAddress } from "@aztec/circuits.js";
import { Fr } from "@aztec/circuits.js";
import { FunctionCall, TxExecutionRequest } from "@aztec/circuit-types";
import { serdeSync } from "../rpc/serde";
import { getMultisigModule } from "src/utils/multisigModule";
import { SentTx } from "@aztec/aztec.js";

export type QueuedRequest = {
	messageHash: Fr;
	txExecutionRequest: TxExecutionRequest;
	approvalCount: number;
	approvedBy: AztecAddress[];
};

export type QueuedRequestWithMultisigAddress = QueuedRequest & {
	multisigAddress: string;
	threshold: number;
};

type MultiSig = {
	threshold: number;
	owners: MultisigOwner[];
	requests: QueuedRequest[];
};

export class MultiSigStorage {
	private multisigMap: Map<string, MultiSig> = new Map();
	private storageKey: string = "multisigMap";

	constructor() {
		this.loadMultisigMap();
	}

	/**
	 * Registers a new multisig account or updates an existing one.
	 * @param multisigAddress - The address of the multisig account.
	 * @param threshold - The approval threshold.
	 * @param owners - The list of owners with their weights.
	 */
	public registerMultisig(
		multisigAddress: AztecAddress,
		threshold: number,
		owners: MultisigOwner[]
	): void {
		if (!multisigAddress) {
			throw new Error("Multisig address is required.");
		}
		if (threshold <= 0) {
			throw new Error("Threshold must be greater than zero.");
		}
		if (!owners || owners.length === 0) {
			throw new Error("At least one owner is required.");
		}

		const addressStr = multisigAddress.toString(); // Convert to string
		console.log("setting multisigMap: ", addressStr);
		this.multisigMap.set(addressStr, {
			threshold,
			owners,
			requests: [],
		});
		this.saveMultisigMap();
	}

	/**
	 * Adds a new request to the specified multisig account.
	 * @param multisigAddress - The address of the multisig account.
	 * @param request - The request to be added.
	 * @throws Will throw an error if the multisig account is not registered.
	 */
	public addRequest(
		multisigAddress: AztecAddress,
		messageHash: Fr,
		// functionCall: FunctionCall
		txExecutionRequest: TxExecutionRequest
	): void {
		const addressStr = multisigAddress.toString(); // Convert to string
		const multisig = this.multisigMap.get(addressStr);
		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}

		// const a = functionCall.toString();

		// Initialize QueuedRequest
		const request: QueuedRequest = {
			messageHash,
			// functionCall,
			txExecutionRequest,
			approvalCount: 0,
			approvedBy: [],
		};

		multisig.requests.push(request);
		this.multisigMap.set(addressStr, multisig);
		this.saveMultisigMap();
	}

	/**
	 * Removes an existing request from the specified multisig account.
	 * @param multisigAddress - The address of the multisig account.
	 * @param messageHash - The hash of the message to be removed.
	 * @throws Will throw an error if the multisig account is not registered.
	 */
	public removeRequest(multisigAddress: AztecAddress, messageHash: Fr): void {
		const addressStr = multisigAddress.toString(); // Convert to string
		const multisig = this.multisigMap.get(addressStr);
		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}
		const initialLength = multisig.requests.length;
		multisig.requests = multisig.requests.filter(
			(request) => !request.messageHash.equals(messageHash)
		);
		if (multisig.requests.length === initialLength) {
			throw new Error("Request not found.");
		}
		this.multisigMap.set(addressStr, multisig);
		this.saveMultisigMap();
	}

	/**
	 * Approves a request for a multisig account by an owner.
	 * @param multisigAddress - The address of the multisig account.
	 * @param messageHash - The hash of the message to approve.
	 * @param ownerAddress - The address of the owner approving the request.
	 * @throws Will throw an error if the multisig account or request is not found, or if the owner has already approved.
	 */
	public approveRequest(
		multisigAddress: AztecAddress,
		messageHash: Fr,
		ownerAddress: AztecAddress
	): void {
		const addressStr = multisigAddress.toString(); // Convert to string
		const multisig = this.multisigMap.get(addressStr);
		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}

		const request = multisig.requests.find((req) =>
			req.messageHash.equals(messageHash)
		);
		if (!request) {
			throw new Error("Request not found.");
		}

		// Check if the owner has already approved
		if (request.approvedBy.some((addr) => addr.equals(ownerAddress))) {
			throw new Error("Owner has already approved this request.");
		}

		const weight = multisig.owners.find((owner) =>
			AztecAddress.fromString(owner.address).equals(ownerAddress)
		)?.weight;
		if (!weight) {
			throw new Error("Owner not found.");
		}

		// Add the owner to approvedBy and increment approvalCount
		request.approvedBy.push(ownerAddress);
		request.approvalCount += weight;

		this.saveMultisigMap();
	}

	/**
	 * Retrieves all pending requests for a given owner and multisig account.
	 * @param ownerAddress - The address of the owner.
	 * @param multisigAddress - The address of the multisig account.
	 * @returns An array of pending requests.
	 * @throws Will throw an error if the multisig account is not registered.
	 */
	public getPendingRequestsForOwner(
		multisigAddress: AztecAddress,
		ownerAddress: AztecAddress
	): QueuedRequest[] {
		const addressStr = multisigAddress.toString(); // Convert to string
		const multisig = this.multisigMap.get(addressStr);
		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}

		const isOwner = multisig.owners.some((owner) =>
			AztecAddress.fromString(owner.address).equals(ownerAddress)
		);
		if (!isOwner) {
			throw new Error("Address is not an owner of the multisig account.");
		}

		return multisig.requests.filter(
			(request) =>
				request.approvalCount < multisig.threshold &&
				!request.approvedBy.some((addr) => addr.equals(ownerAddress)) // Exclude requests already approved by the owner
		);
	}

	// Inside the MultiSigStorage class

	public getPendingRequestsByOwner(
		ownerAddress: AztecAddress
	): QueuedRequestWithMultisigAddress[] {
		const pendingRequests: QueuedRequestWithMultisigAddress[] = [];

		for (const [multisigAddress, multisig] of this.multisigMap.entries()) {
			// Check if the ownerAddress is part of the multisig owners
			const isOwner = multisig.owners.some((owner) =>
				AztecAddress.fromString(owner.address).equals(ownerAddress)
			);

			if (!isOwner) {
				continue;
			}

			// Filter pending requests that the owner has not approved
			const ownerPending = multisig.requests.filter(
				(request) =>
					request.approvalCount < multisig.threshold &&
					!request.approvedBy.some((addr) => addr.equals(ownerAddress))
			);

			// Map each pending request to include the multisig address
			const ownerPendingWithAddress = ownerPending.map((request) => ({
				...request,
				multisigAddress,
				threshold: multisig.threshold,
			}));

			pendingRequests.push(...ownerPendingWithAddress);
		}

		return pendingRequests;
	}
	/**
	 * Gets all requests for the specified multisig account.
	 * @param multisigAddress - The address of the multisig account.
	 * @returns An array of requests.
	 * @throws Will throw an error if the multisig account is not registered.
	 */
	public getRequests(multisigAddress: AztecAddress): QueuedRequest[] {
		const addressStr = multisigAddress.toString(); // Convert to string
		const multisig = this.multisigMap.get(addressStr);
		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}
		return multisig.requests;
	}

	public getPendingRequests(
		multisigAddress: AztecAddress
	): QueuedRequestWithMultisigAddress[] {
		const addressStr = multisigAddress.toString(); // Convert to string
		const multisig = this.multisigMap.get(addressStr);
		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}
		return multisig.requests.map((request) => ({
			...request,
			multisigAddress: multisigAddress.toString(),
			threshold: multisig.threshold,
		}));
	}

	public getOwners(multisigAddress: AztecAddress): MultisigOwner[] {
		const addressStr = multisigAddress.toString(); // Convert to string
		const multisig = this.multisigMap.get(addressStr);
		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}
		return multisig.owners;
	}

	public getMultisig(multisigAddress: AztecAddress): MultiSig | undefined {
		const addressStr = multisigAddress.toString(); // Convert to string
		console.log("getMultisig: ", addressStr);
		const multisig = this.multisigMap.get(addressStr);
		console.log("multisig: ", multisig);
		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}
		return multisig;
	}
	/**
	 * Saves the multisigMap to local storage, converting Fr types to strings.
	 */
	private saveMultisigMap(): void {
		const serializedMap = Array.from(this.multisigMap.entries()).map(
			([address, multisig]) => [
				address, // Already a string
				{
					...multisig,
					requests: multisig.requests.map((request: QueuedRequest) => ({
						...request,
						messageHash: request.messageHash.toString(),
						// functionCall: serdeSync.FunctionCall.serialize(
						// 	request.functionCall
						// ),
						txExecutionRequest: request.txExecutionRequest.toString(),
						approvedBy: request.approvedBy.map((addr) => addr.toString()),
					})),
				},
			]
		);
		localStorage.setItem(this.storageKey, JSON.stringify(serializedMap));
	}

	/**
	 * Loads the multisigMap from local storage, converting strings back to Fr types.
	 */
	private loadMultisigMap(): void {
		console.log("loading multisigMap...");
		const data = localStorage.getItem(this.storageKey);
		console.log("data: ", data);
		if (data) {
			try {
				const parsed: [
					string,
					{
						threshold: number;
						owners: MultisigOwner[];
						requests: {
							messageHash: string;
							// functionCall: {
							// 	selector: string;
							// 	name: string;
							// 	type: string;
							// 	isStatic: boolean;
							// 	to: string;
							// 	args: string[];
							// 	returnTypes: string[];
							// };
							txExecutionRequest: string;
							approvalCount: number;
							approvedBy: string[];
						}[];
					}
				][] = JSON.parse(data);
				this.multisigMap = new Map(
					parsed.map(([address, multisig]) => [
						address, // Use string as key
						{
							...multisig,
							requests: multisig.requests.map((request) => ({
								messageHash: Fr.fromString(request.messageHash),
								// functionCall: serdeSync.FunctionCall.deserialize(
								// 	request.functionCall
								// ),
								txExecutionRequest: TxExecutionRequest.fromString(
									request.txExecutionRequest
								),
								approvalCount: request.approvalCount,
								approvedBy: request.approvedBy.map((addr) =>
									AztecAddress.fromString(addr)
								),
							})),
						},
					])
				);
			} catch (error) {
				console.error("Failed to load multisigMap from local storage:", error);
			}
		}
	}
}

// TODO: additional methods
// change threshold
// swap owner
// add owner
// remove owner
// change weight

export class MultiSigService {
	private multisigStorage: MultiSigStorage;
	private multisigAuthenticatorContract: MultisigModuleContract;
	private accountStorage: AccountStorage;

	constructor(
		multisigStorage: MultiSigStorage,
		multisigAuthenticatorContract: MultisigModuleContract,
		accountStorage: AccountStorage
	) {
		this.multisigStorage = multisigStorage;
		this.multisigAuthenticatorContract = multisigAuthenticatorContract;
		this.accountStorage = accountStorage;
	}

	public async getMultisigAuthenticator(): Promise<
		MultisigAuthenticator | undefined
	> {
		const account = this.accountStorage.getCurrentAccount();

		if (!account) {
			throw new Error("No account found.");
		}

		const compAddr = CompleteAddress.fromString(account.address).address;
		console.log("compAddr: ", compAddr.toString());
		const multisig = this.multisigStorage.getMultisig(compAddr);

		if (!multisig) {
			throw new Error("Multisig account not registered.");
		}

		const multisigAuthenticator = new MultisigAuthenticator(
			this.multisigAuthenticatorContract.address,
			multisig.owners.map((owner) => ({
				address: owner.address,
				weight: owner.weight !== undefined ? owner.weight : 0,
			})),
			this.accountStorage.getSecretKey() || new Fr(0),
			multisig.threshold || 0
		);

		return multisigAuthenticator;
	}

	public async createMultisigAuthenticator(
		owners: MultisigOwner[],
		threshold: number,
		secretKey: Fr
	): Promise<MultisigAuthenticator> {
		const multisigAuthenticator = new MultisigAuthenticator(
			this.multisigAuthenticatorContract.address,
			owners,
			secretKey,
			threshold
		);

		console.log("multisigAuthenticator: ", multisigAuthenticator);

		return multisigAuthenticator;
	}

	public getMultisigStorage(): MultiSigStorage {
		return this.multisigStorage;
	}

	public async approveHash(
		wallet: KernelAccountWalletWithKey,
		multisigAddress: AztecAddress,
		messageHash: Fr
	) {
		const multisigModule = await getMultisigModule();
		const approveTx = await multisigModule
			.withWallet(wallet)
			.methods.approve_hash(multisigAddress, messageHash)
			.send()
			.wait();
		console.log("approveTx: ", approveTx);

		this.getMultisigStorage().approveRequest(
			multisigAddress,
			messageHash,
			wallet.getAddress()
		);
	}

	public async sendMultisigTx(
		wallet: KernelAccountWalletWithKey,
		requestHash: Fr,
		txExecutionRequest: TxExecutionRequest,
		owners: AztecAddress[]
	) {
		console.log("sending multisig tx...");
		console.log("requestHash: ", requestHash.toString());
		console.log("owners: ", owners);

		console.log("txRequest: ", txExecutionRequest);

		// txExecutionRequest.authWitnesses[0] = await wallet
		// 	.getAuthenticator()
		// 	.approveHashesReturnAuthWitness(owners, requestHash);

		const multisigAuthenticator = await this.getMultisigAuthenticator();
		if (!multisigAuthenticator) {
			throw new Error("Multisig authenticator not found.");
		}

		multisigAuthenticator.initialize(wallet.getAddress());
		txExecutionRequest.authWitnesses[0] =
			await multisigAuthenticator.approveHashesReturnAuthWitness(
				owners,
				requestHash
			);

		const simulatedTx = await wallet.simulateTx(txExecutionRequest, true);
		console.log("simulation done: ");
		const provenTx = await wallet.proveTx(
			txExecutionRequest,
			simulatedTx.privateExecutionResult
		);
		console.log("proving done: ");
		const sentTx = new SentTx(wallet, wallet.sendTx(provenTx.toTx()));
		console.log("sending done: ");
		return await sentTx.wait();
	}
}
