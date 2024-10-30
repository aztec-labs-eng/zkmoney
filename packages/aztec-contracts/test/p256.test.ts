import { jest, beforeAll, it, describe } from "@jest/globals";
import {
	PXE,
	createPXEClient,
	AccountWalletWithSecretKey,
} from "@aztec/aztec.js";
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing";
import { SANDBOX_URL, TIMEOUT } from "./constants.js";
import { WebauthnTestContract } from "../src/artifacts/WebauthnTest.js";

// yarn test test/p256.test.ts

let pxe: PXE;
let deployer: AccountWalletWithSecretKey;
let p256TestContract: WebauthnTestContract;

beforeAll(async () => {
	pxe = createPXEClient(SANDBOX_URL);
	deployer = (await getDeployedTestAccountsWallets(pxe))[0];
	console.log("deployer: ", deployer.getAddress());

	// deploy Validators
	p256TestContract = (await WebauthnTestContract.deploy(deployer).send().wait())
		.contract;
}, TIMEOUT);

describe("E2E Batcher setup", () => {
	jest.setTimeout(TIMEOUT);
	it("should successfully installed ecdsa authenticator", async () => {
		const ret = await p256TestContract.methods
			.test(
				[
					8, 115, 220, 188, 4, 148, 236, 206, 160, 168, 66, 167, 49, 172, 127,
					40, 4, 237, 255, 39, 134, 80, 45, 198, 75, 120, 226, 225, 25, 186,
					167, 166,
				],
				[
					48, 244, 109, 4, 181, 31, 195, 252, 151, 68, 109, 62, 232, 223, 145,
					160, 192, 244, 214, 76, 233, 105, 250, 65, 97, 118, 181, 238, 149,
					188, 97, 227,
				],
				[
					135, 158, 138, 110, 148, 39, 150, 7, 79, 143, 70, 22, 225, 192, 232,
					217, 48, 173, 57, 165, 91, 74, 239, 134, 249, 242, 221, 162, 85, 153,
					67, 91, 111, 240, 37, 162, 69, 238, 167, 234, 236, 104, 222, 55, 111,
					236, 54, 58, 132, 9, 115, 16, 60, 28, 253, 228, 112, 42, 248, 193,
					157, 7, 246, 233,
				],
				[
					137, 176, 207, 34, 13, 133, 76, 21, 244, 143, 220, 18, 201, 230, 9,
					192, 75, 133, 105, 73, 233, 97, 9, 164, 200, 116, 62, 82, 146, 207,
					62, 147,
				]
			)
			.send()
			.wait();
		console.log("ret: ", ret);
	});
});
