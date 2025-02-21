import { AccountStorage, AccountTokenService, AddTokenParams, ExtraParams } from "src/backend"
import { assert } from "ts-essentials"
import { z } from "zod"

export const addToken = z
  .function()
  .args(
    z.tuple([
      z.object({
        assets: z.array(
          z.object({
            type: z.literal("ARC20"),
            options: z.object({
              address: z.string(),
              name: z.string(),
              symbol: z.string(),
              decimals: z.number(),
              image: z.string(),
            }),
          }),
        ),
      }),
    ]),
    z.object({
      accountTokenService: z.instanceof(AccountTokenService),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    const { accountTokenService } = extraParams as AddTokenParams
    const currentAccount = AccountStorage.getCurrentAccount()
    console.log("currentAccount in requestAccounts: ", currentAccount)

    assert(currentAccount && currentAccount.completeAddress, "No accounts found")

    const assets = requestParam.assets
    for (const asset of assets) {
      if (asset.type === "ARC20") {
        await accountTokenService.addToken(
          asset.options.address,
          asset.options.name,
          asset.options.symbol,
          asset.options.decimals,
        )
      }
    }

    return true
  })
