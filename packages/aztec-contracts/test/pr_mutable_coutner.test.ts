import { beforeAll, it, describe, expect } from "vitest";
import {
	PXE,
	createPXEClient,
	AccountWalletWithSecretKey,
	TxStatus,
} from "@aztec/aztec.js";
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing";
import { CounterContract } from "../src/artifacts/Counter.js";
import { SANDBOX_URL, TIMEOUT } from "./constants.js";

// pnpm test test/kernel.test.ts

let pxe: PXE;
let deployer: AccountWalletWithSecretKey;
let counter: CounterContract;

beforeAll(async () => {
	pxe = createPXEClient(SANDBOX_URL);
	deployer = (await getInitialTestAccountsWallets(pxe))[0];
	console.log("deployer address: ", deployer.getAddress());

	counter = (
		await CounterContract.deploy(deployer, 0, deployer.getAddress())
			.send()
			.wait()
	).contract;
}, TIMEOUT);

describe("E2E Batcher setup", () => {
	// just to see another type of tx would work after key rotation or not
	it("increment and read constrained", async () => {
		console.log("counter: ", counter.address);
		const countBefore = await counter.methods
			.get_counter(deployer.getAddress())
			.simulate();

		console.log("countBefore: ", countBefore);

		const tx = await counter
			.withWallet(deployer)
			.methods.increment(deployer.getAddress())
			.send()
			.wait();

		expect(tx.status).toBe(TxStatus.SUCCESS);

		const countAfter = await counter.methods
			.get_counter(deployer.getAddress())
			.simulate();

		console.log("countAfter: ", countAfter);

		expect(countAfter).toBe(countBefore + 1n);
	});

	it("read constrained and increment", async () => {
		const countBefore = await counter.methods
			.get_counter(deployer.getAddress())
			.simulate();

		console.log("countBefore: ", countBefore);

		const tx = await counter
			.withWallet(deployer)
			.methods.read_constrained(deployer.getAddress())
			.send()
			.wait();

		expect(tx.status).toBe(TxStatus.SUCCESS);

		const countAfter = await counter.methods
			.get_counter(deployer.getAddress())
			.simulate();

		console.log("countAfter: ", countAfter);

		expect(countAfter).toBe(countBefore + 1n);
	});

	it("increment and read constrained 2", async () => {
		console.log("counter: ", counter.address);
		const countBefore = await counter.methods
			.get_counter(deployer.getAddress())
			.simulate();

		console.log("countBefore: ", countBefore);

		const tx = await counter
			.withWallet(deployer)
			.methods.increment(deployer.getAddress())
			.send()
			.wait();

		expect(tx.status).toBe(TxStatus.SUCCESS);

		const countAfter = await counter.methods
			.get_counter(deployer.getAddress())
			.simulate();

		console.log("countAfter: ", countAfter);

		expect(countAfter).toBe(countBefore + 1n);
	});

	it("read constrained and increment 2", async () => {
		const countBefore = await counter.methods
			.get_counter(deployer.getAddress())
			.simulate();

		console.log("countBefore: ", countBefore);

		const tx = await counter
			.withWallet(deployer)
			.methods.read_constrained(deployer.getAddress())
			.send()
			.wait();

		expect(tx.status).toBe(TxStatus.SUCCESS);

		const countAfter = await counter.methods
			.get_counter(deployer.getAddress())
			.simulate();

		console.log("countAfter: ", countAfter);

		expect(countAfter).toBe(countBefore + 1n);
	});
});
