import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing";
import { createPXEClient } from "@aztec/aztec.js";
import { PXE } from "@aztec/circuit-types";
import { PXE_URL } from "./constants";

export const getTestAccounts = async (pxe?: PXE) => {
	console.log("getTestAccounts...");
	pxe = pxe ?? createPXEClient(PXE_URL);
	console.log("pxe.getNodeInfo(): ", await pxe.getNodeInfo());
	const accs = await getDeployedTestAccountsWallets(pxe);
	console.log(
		"accs: ",
		accs.map((acc) => acc.getAddress().toString())
	);
	return accs;
};
