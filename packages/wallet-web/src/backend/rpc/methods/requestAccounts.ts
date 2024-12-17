// import { AccountStorage } from "src/backend/services"
import { ExtraParams, RequestAccountsParams } from "src/backend/rpc/types"
// TODO: wallet chooses address but at the same time,

// export async function requestAccounts(
//   accountStorage: AccountStorage,
//   params: RequestAccountsParams,
// ): Promise<string[]> {
//   const currentAccount = accountStorage.getCurrentAccount()
//   console.log("currentAccount in requestAccounts: ", currentAccount)

//   if (currentAccount?.address === undefined) {
//     throw new Error("No accounts found")
//   }

//   return [currentAccount.address.toString()]
// }

export async function connect(
  params: RequestAccountsParams,
  extraParams: ExtraParams,
): Promise<ConnectResponse> {
  const connectExtraParams = extraParams as ConnectParams

  return {
    sessionId: "123",
    approvedPermissions: connectExtraParams.permissions,
    accounts: connectExtraParams.accounts,
  } as ConnectResponse
}

export type ConnectParams = {
  sessionId: string
  permissions: DappPermissions
  accounts: ChainAccount[]
}

export type ConnectResponse = {
  sessionId: string
  approvedPermissions: DappPermissions
  accounts?: ChainAccount[] // Optional chain-specific accounts if requested & approved
}

export type DappPermissions = {
  chains: number[] // chain ids
  methods: string[] // wallet methods
  events: string[] // wallet events
}

export type ChainAccount = {
  address: string
  chainId: number
}
