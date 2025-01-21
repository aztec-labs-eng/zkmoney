import { ExtraParams, RequestAccountsParams, RpcRequestMap } from "src/backend"

export async function requestAccounts(
  [requestParam]: Parameters<RpcRequestMap["aztec_requestAccounts"]>,
  extraParams: ExtraParams,
): Promise<string[]> {
  const { reownUri, wcService, accountStorage } = extraParams as RequestAccountsParams
  const currentAccount = accountStorage.getCurrentAccount()
  console.log("currentAccount in requestAccounts: ", currentAccount)

  if (currentAccount?.address === undefined) {
    throw new Error("No accounts found")
  }

  const wc = await wcService.getWeb3Wallet()
  await wc.pair({ uri: reownUri })
  await new Promise((resolve) => setTimeout(resolve, 2000))

  return [currentAccount.address.toString()]
}
