import {
	deployInitialTestAccounts,
	getDeployedTestAccountsWallets,
} from "@aztec/accounts/testing";
import { createPXEClient } from "@aztec/aztec.js";
import { PXE } from "@aztec/circuit-types";
import { PXE_URL } from "./constants";

export const getTestAccounts = async (pxe?: PXE) => {
	pxe = pxe ?? createPXEClient(PXE_URL);
	const accs = await getDeployedTestAccountsWallets(pxe);
	const isDeployed = await pxe.isContractInitialized(accs[0].getAddress());
	console.log("isDeployed: ", isDeployed);
	if (!isDeployed) {
		await deployInitialTestAccounts(pxe);
	}
	return accs;
};
