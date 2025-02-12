import { AccountStorage } from "src/backend"
import { assert } from "ts-essentials"

export async function requestAccounts(): Promise<string[]> {
  const currentAccount = AccountStorage.getCurrentAccount()
  console.log("currentAccount in requestAccounts: ", currentAccount)

  assert(currentAccount && currentAccount.completeAddress, "No accounts found")

  return [currentAccount.completeAddress.toString()]
}
