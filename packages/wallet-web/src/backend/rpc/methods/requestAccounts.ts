import { AccountStorage } from "../../services";
import { RequestAccountsParams } from "../types";

export async function requestAccounts(
	accountStorage: AccountStorage,
	params: RequestAccountsParams
): Promise<string[]> {
	const accountStates = accountStorage.getAccounts();
	console.log("accountStates in requestAccounts: ", accountStates);

	if (accountStates.length === 0) {
		throw new Error("No accounts found");
	}

	const connectedAccounts = accountStates.filter((_, index) =>
		params.connectedIndexes.includes(index)
	);

	console.log("connectedAccounts in requestAccounts: ", connectedAccounts);

	return connectedAccounts.map((acc) => acc.address.toString());
}
