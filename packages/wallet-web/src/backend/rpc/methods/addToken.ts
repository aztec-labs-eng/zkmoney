import { z } from "zod"
import { AccountStorage, TokenService } from "src/backend"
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
      tokenService: z.custom<TokenService>((val) => val instanceof TokenService, {
        message: "Expected TokenService instance",
      }),
      uiManager: z.instanceof(UIManager),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    const { tokenService, uiManager } = extraParams

    console.log("requestParam: ", requestParam)
    console.log("extraParams: ", extraParams)

    const currentAccount = AccountStorage.getCurrentAccount()
    console.log("currentAccount in requestAccounts: ", currentAccount)

    assert(currentAccount && currentAccount.completeAddress, "No accounts found")

    const confirmed = await uiManager.changeUIToAddToken({
      requestParam,
      tokenService,
    })

    if (!confirmed) {
      throw new Error("User rejected add token")
    }

    // Get current token addresses to check for existing tokens
    const currentAccountTokens = tokenService.getCurrentAccountTokens()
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

        await tokenService.addTokenToAccount({
          address: asset.options.address,
          name: asset.options.name,
          symbol: asset.options.symbol,
          decimals: asset.options.decimals,
        })
      }
    }

    return true
  })
