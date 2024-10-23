import { jest, beforeAll, it, describe } from "@jest/globals";
import {
	Fr,
	PXE,
	createPXEClient,
	AccountWalletWithSecretKey,
} from "@aztec/aztec.js";
import {
	deployInitialTestAccounts,
	getDeployedTestAccountsWallets,
} from "@aztec/accounts/testing";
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
let kernelAccount: KernelAccountWalletWithKey;
let kernelAccountContract: KernelAccountContract;

let counter: CounterContract;
let encryptionKey: Fr;
let multisigOwners: MultisigOwner[];

beforeAll(async () => {
	pxe = createPXEClient(SANDBOX_URL);
	deployer = (await getDeployedTestAccountsWallets(pxe))[0];
	console.log("deployer: ", deployer.getAddress());

	const deployTestAccs = true;
	if (deployTestAccs) {
		await deployInitialTestAccounts(pxe);
	}

	multisigAuthenticatorContract = (
		await MultisigModuleContract.deploy(deployer).send().wait()
	).contract;

	console.log(
		"multisigAuthenticatorContract: ",
		multisigAuthenticatorContract.address.toString()
	);

	multisigOwners = [
		{
			address: deployer.getAddress(),
			weight: new Fr(2),
		},
		{
			address: (await getDeployedTestAccountsWallets(pxe))[1].getAddress(),
			weight: new Fr(1),
		},
		{
			address: (await getDeployedTestAccountsWallets(pxe))[2].getAddress(),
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
			.get_owner_id(kernelAccount.getAddress(), multisigOwners[0].address)
			.simulate();
		expect(owner_id).toBe(1n);

		const owner_weight = await multisigAuthenticatorContract.methods
			.get_owner_weight(kernelAccount.getAddress(), multisigOwners[0].address)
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
});
