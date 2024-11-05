import {
	deployInitialTestAccounts,
	getDeployedTestAccountsWallets,
} from "@aztec/accounts/testing";
import { pxe } from "./constants";

export const getTestAccounts = async () => {
	const accs = await getDeployedTestAccountsWallets(pxe);
	const isDeployed = await pxe.isContractInitialized(accs[0].getAddress());
	console.log("isDeployed: ", isDeployed);
	if (!isDeployed) {
		await deployInitialTestAccounts(pxe);
	}
	return accs;
};
