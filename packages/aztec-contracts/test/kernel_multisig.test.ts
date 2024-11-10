import { jest, beforeAll, it, describe } from "@jest/globals";
import {
	Fr,
	PXE,
	createPXEClient,
	AccountWalletWithSecretKey,
	TxStatus,
	ContractFunctionInteraction,
} from "@aztec/aztec.js";
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing";
import { CounterContract } from "@aztec/noir-contracts.js";
import { SANDBOX_URL, TIMEOUT } from "./constants.js";
import { KernelAccountWalletWithKey } from "../src/kernel/KernelAccountWalletWithKey.js";
import { deployAndGetKernelAccountWallet } from "../src/kernel/index.js";
import { KernelAccountContract } from "../src/artifacts/KernelAccount.js";
import {
	MultisigAuthenticator,
	MultisigOwner,
} from "../src/kernel/authenticators/MultisigAuthenticator.js";
import { MultisigModuleContract } from "../src/artifacts/MultisigModule.js";

// yarn test test/kernel_multisig.test.ts

let pxe: PXE;
let multisigAuthenticatorContract: MultisigModuleContract;
let multisigAuthenticator: MultisigAuthenticator;
let deployer: AccountWalletWithSecretKey;
let accounts: AccountWalletWithSecretKey[];
let kernelAccount: KernelAccountWalletWithKey;
let kernelAccountContract: KernelAccountContract;

let counter: CounterContract;
let encryptionKey: Fr;
let multisigOwners: MultisigOwner[];

beforeAll(async () => {
	pxe = createPXEClient(SANDBOX_URL);
	accounts = await getDeployedTestAccountsWallets(pxe);
	deployer = accounts[0];
	console.log("deployer: ", deployer.getAddress());

	// const deployTestAccs = true;
	// if (deployTestAccs) {
	// 	await deployInitialTestAccounts(pxe);
	// }

	multisigAuthenticatorContract = (
		await MultisigModuleContract.deploy(deployer).send().wait()
	).contract;

	console.log(
		"multisigAuthenticatorContract: ",
		multisigAuthenticatorContract.address.toString()
	);

	multisigOwners = [
		{
			wallet: deployer,
			weight: new Fr(2),
		},
		{
			wallet: accounts[1],
			weight: new Fr(1),
		},
		{
			wallet: accounts[2],
			weight: new Fr(1),
		},
	];

	encryptionKey = Fr.random();
	console.log("encryptionKey: ", encryptionKey.toString());

	multisigAuthenticator = new MultisigAuthenticator(
		pxe,
		multisigAuthenticatorContract.address,
		multisigOwners,
		encryptionKey,
		3
	);

	// instantiate and deploy KernelAccount contract
	kernelAccount = await deployAndGetKernelAccountWallet(
		pxe,
		encryptionKey,
		multisigAuthenticator
	);

	console.log("kernelAccount: ", kernelAccount.getAddress().toString());

	multisigAuthenticator.initialize(kernelAccount.getAddress());

	kernelAccountContract = await KernelAccountContract.at(
		kernelAccount.getAddress(),
		kernelAccount
	);
	console.log(
		"kernelAccountContract: ",
		kernelAccountContract.address.toString()
	);

	counter = (
		await CounterContract.deploy(
			deployer,
			0,
			kernelAccount.getAddress(),
			kernelAccount.getAddress()
		)
			.send()
			.wait()
	).contract;

	console.log("counter: ", counter.address);
}, TIMEOUT);

describe("multisig setup", () => {
	jest.setTimeout(TIMEOUT);
	it("should successfully installed multisig authenticator", async () => {
		const isInstalled_Acc = await kernelAccountContract.methods
			.is_authenticator_installed(multisigAuthenticatorContract.address)
			.simulate();
		expect(isInstalled_Acc).toBe(true);

		const isInstalled_Mod = await multisigAuthenticatorContract.methods
			.is_installed(kernelAccount.getAddress())
			.simulate();
		expect(isInstalled_Mod).toBe(true);

		const owner_id = await multisigAuthenticatorContract.methods
			.get_owner_id(
				kernelAccount.getAddress(),
				multisigOwners[0].wallet.getAddress()
			)
			.simulate();
		expect(owner_id).toBe(1n);

		const owner_weight = await multisigAuthenticatorContract.methods
			.get_owner_weight(
				kernelAccount.getAddress(),
				multisigOwners[0].wallet.getAddress()
			)
			.simulate();
		expect(owner_weight).toBe(multisigOwners[0].weight.toBigInt());

		const threshold = await multisigAuthenticatorContract.methods
			.get_threshold(kernelAccount.getAddress())
			.simulate();
		expect(threshold).toBe(3n);

		const signer_count = await multisigAuthenticatorContract.methods
			.get_signer_count(kernelAccount.getAddress())
			.simulate();
		expect(signer_count).toBe(3n);
	});

	it("should successfully sign a transaction", async () => {
		let txRequest = await counter
			.withWallet(kernelAccount)
			.methods.increment(deployer.getAddress(), deployer.getAddress())
			.create();

		const outerHash = txRequest.authWitnesses[0].requestHash;
		// const outerHash = await _computeOuterHash(txRequest);
		console.log("outerHash in test: ", outerHash.toString());

		txRequest.authWitnesses[0] =
			await multisigAuthenticator.approveHashesReturnAuthWitness(
				[deployer, accounts[1]],
				outerHash,
				true
			);

		const first_approved_hash = await multisigAuthenticatorContract
			.withWallet(deployer)
			.methods.get_approved_hash(
				kernelAccount.getAddress(),
				multisigOwners[0].wallet.getAddress(),
				outerHash
			)
			.simulate();
		expect(first_approved_hash).toBe(1n);

		const second_approved_hash = await multisigAuthenticatorContract
			.withWallet(accounts[1])
			.methods.get_approved_hash(
				kernelAccount.getAddress(),
				accounts[1].getAddress(),
				outerHash
			)
			.simulate();
		expect(second_approved_hash).toBe(1n);

		// const receipt = await sentTx.wait();
		const receipt = await multisigAuthenticator.sendMultisigTx(txRequest);
		console.log("receipt: ", receipt);
		expect(receipt.status).toBe(TxStatus.SUCCESS);

		// TODO: check the counter value
	});

	// TODO
	// 1: other multisig methods, e.g. add owner, remove owner, change threshold, etc.
	// 2: test with other kernel accounts as owners
});
