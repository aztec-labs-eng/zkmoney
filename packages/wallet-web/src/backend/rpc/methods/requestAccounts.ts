import { AccountStorage } from "src/backend/services";
import { RequestAccountsParams } from "src/backend/rpc/types";

// TODO: wallet chooses address but at the same time,

export async function requestAccounts(
  accountStorage: AccountStorage,
  params: RequestAccountsParams
): Promise<string[]> {
  const currentAccount = accountStorage.getCurrentAccount();
  console.log("currentAccount in requestAccounts: ", currentAccount);

  if (currentAccount?.address === undefined) {
    throw new Error("No accounts found");
  }

  return [currentAccount.address.toString()];
}
