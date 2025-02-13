import { AccountStorage, ExtraParams, RequestAccountsParams } from "src/backend"
import { assert } from "ts-essentials"

export async function requestAccounts(extraParams: ExtraParams): Promise<string[]> {
  const { reownUri, wcService } = extraParams as RequestAccountsParams
  const currentAccount = AccountStorage.getCurrentAccount()
  console.log("currentAccount in requestAccounts: ", currentAccount)

  assert(currentAccount && currentAccount.completeAddress, "No accounts found")

  console.log("reownUri in requestAccounts: ", reownUri)
  const wc = await wcService.getWeb3Wallet()
  console.log("wc in requestAccounts: ", wc)
  await wc.pair({ uri: reownUri })
  await new Promise((resolve) => setTimeout(resolve, 2000))

  return [currentAccount.completeAddress]
}
