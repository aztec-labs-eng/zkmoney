import { pxe } from "../utils/constants";
import { deployAndGetKernelAccountWallet } from "../sdk/kernel";
import {
	deployInitialTestAccounts,
	getDeployedTestAccountsWallets,
} from "@aztec/accounts/testing";
import { getEcdsaRAuthenticatorContract } from "../sdk/kernel/authenticators/utils";
import { Fr } from "@aztec/aztec.js";

export const useCreateAccount = () => {
	const createAccount = async (name?: string) => {
		// await deployInitialTestAccounts(pxe);
		const deployer = (await getDeployedTestAccountsWallets(pxe))[0];
		console.log("deployer: ", deployer.getAddress().toString());
		const ecdsaRAuthenticator = await getEcdsaRAuthenticatorContract(
			deployer,
			name ?? "test"
		);

		if (!ecdsaRAuthenticator) {
			throw new Error("No ecdsa authenticator found");
		}

		console.log(
			"ecdsaRAuthenticator: ",
			ecdsaRAuthenticator.getAddress().toString()
		);

		const kernelAccount = await deployAndGetKernelAccountWallet(
			pxe,
			Fr.random(),
			ecdsaRAuthenticator
		);

		return kernelAccount;
	};

	return { createAccount };
};
