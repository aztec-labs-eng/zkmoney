import { AccountStorage } from "../account";

export async function requestAccounts() {
	const account = new AccountStorage().getAccounts()[0];
	console.log("account: ", account);
	return account.address;
}
