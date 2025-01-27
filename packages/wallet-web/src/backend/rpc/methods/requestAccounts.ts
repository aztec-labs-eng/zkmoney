import { RequestAccountsParams } from "src/backend"

import { AccountStorage } from "src/backend"

export async function requestAccounts(params: RequestAccountsParams): Promise<string[]> {
  const { accountStorage } = params
  const currentAccount = accountStorage.getCurrentAccount()
  console.log("currentAccount in requestAccounts: ", currentAccount)

  if (currentAccount?.address === undefined) {
    throw new Error("No accounts found")
  }

  return [currentAccount.address.toString()]
}
