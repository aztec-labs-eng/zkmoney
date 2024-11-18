import {
	deployInitialTestAccounts,
	getDeployedTestAccountsWallets,
} from "@aztec/accounts/testing";
import { createPXEClient } from "@aztec/aztec.js";
import { PXE } from "@aztec/circuit-types";
import { PXE_URL } from "./constants";

export const getTestAccounts = async (pxe?: PXE) => {
	console.log("getTestAccounts...");
	pxe = pxe ?? createPXEClient(PXE_URL);
	console.log("pxe.getNodeInfo(): ", await pxe.getNodeInfo());
	const accs = await getDeployedTestAccountsWallets(pxe);
	console.log("accs: ", accs);
	return accs;
};

export const deployTestAccounts = async (pxe: PXE) => {
	console.log("deployTestAccounts...");
	const isDeployed = localStorage.getItem("testAccountsDeployed");
	console.log("isDeployed: ", isDeployed);
	if (isDeployed === "true") {
		console.log("testAccounts already deployed");
		return;
	} else {
		try {
			await deployInitialTestAccounts(pxe);
		} catch (e) {
			console.error("Error deploying test accounts: ", e);
			localStorage.setItem("testAccountsDeployed", "true");
		}
	}
};
