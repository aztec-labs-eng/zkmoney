import { z } from "zod"
import { AccountStorage } from "src/backend"
import { assert } from "ts-essentials"
import { UIManager } from "../popupUIManager"
import { TokenStorage } from "src/backend/services/storages/TokenStorage"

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
      uiManager: z.instanceof(UIManager),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    const { uiManager } = extraParams

    console.log("requestParam: ", requestParam)
    console.log("extraParams: ", extraParams)

    const currentAccount = AccountStorage.getCurrentAccount()
    console.log("currentAccount in requestAccounts: ", currentAccount)

    console.log("add token backend service")

    assert(currentAccount && currentAccount.completeAddress, "No accounts found")

    const confirmed = await uiManager.changeUIToAddToken({
      requestParam,
    })

    if (!confirmed) {
      throw new Error("User rejected add token")
    }

    // Get current token addresses to check for existing tokens
    const allTokens = TokenStorage.getTokens()
    const existingAddresses = allTokens.map((token) => token.address.toLowerCase())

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

        // Add token globally without specifying an account
        TokenStorage.addToken({
          address: asset.options.address,
          name: asset.options.name,
          symbol: asset.options.symbol,
          decimals: asset.options.decimals,
        })
      }
    }

    return true
  })
