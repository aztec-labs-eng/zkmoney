import { z } from "zod"
import { AccountStorage, AccountTokenService } from "src/backend"
import { assert } from "ts-essentials"
import { UIManager } from "../popupUIManager"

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
      accountTokenService: z.custom<AccountTokenService>(
        (val) => val instanceof AccountTokenService,
        { message: "Expected AccountTokenService instance" },
      ),
      uiManager: z.instanceof(UIManager),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    const { accountTokenService, uiManager } = extraParams

    console.log("requestParam: ", requestParam)
    console.log("extraParams: ", extraParams)

    const currentAccount = AccountStorage.getCurrentAccount()
    console.log("currentAccount in requestAccounts: ", currentAccount)

    assert(currentAccount && currentAccount.completeAddress, "No accounts found")

    const confirmed = await uiManager.changeUIToAddToken({
      requestParam,
      accountTokenService,
    })

    if (!confirmed) {
      throw new Error("User rejected add token")
    }

    // Get current token addresses to check for existing tokens
    const currentAccountTokens = accountTokenService.getCurrentAccountTokens()
    const existingAddresses = currentAccountTokens.map((token) => token.address.toLowerCase())

    const assets = requestParam.assets
    for (const asset of assets) {
      if (asset.type === "ARC20") {
        // Skip if token already exists in wallet
        if (existingAddresses.includes(asset.options.address.toLowerCase())) {
          console.log(
            `Token ${asset.options.symbol} (${asset.options.address}) already exists in wallet, skipping...`,
          )
          continue
        }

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
