import { RequestAccountsParams } from "src/backend"
import { assert } from "ts-essentials"

export async function requestAccounts(params: RequestAccountsParams): Promise<string[]> {
  const { accountStorage } = params
  const currentAccount = accountStorage.getCurrentAccount()
  console.log("currentAccount in requestAccounts: ", currentAccount)

  assert(currentAccount && currentAccount.completeAddress, "No accounts found")

  return [currentAccount.completeAddress.toString()]
}
