import { z } from "zod"
import { AccountStorage, TokenStorage } from "src/backend"
import { assert } from "ts-essentials"
import { UIManager } from "../UIManager"

export const addToken = z
  .function()
  .args(
    z.tuple([
      z.object({
        assets: z.array(
          z.object({
            type: z.literal("ARC20"),
            options: z.object({
              chainId: z.string(),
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

    const currentAccount = await AccountStorage.get().getCurrentAccount()
    console.log("currentAccount in addToken: ", currentAccount)

    assert(currentAccount && currentAccount.completeAddress, "No accounts found")

    const confirmed = await uiManager.changeUIToAddToken({
      requestParam,
    })

    if (!confirmed) {
      throw new Error("User rejected add asset")
    }

    // Get current asset addresses to check for existing assets
    const allAssets = await TokenStorage.get().getTokens()
    const existingAddresses = allAssets.map((asset) => asset.address.toLowerCase())

    const assets = requestParam.assets
    for (const asset of assets) {
      if (asset.type === "ARC20") {
        // Skip if token already exists in wallet
        if (existingAddresses.includes(asset.options.address.toLowerCase())) {
          console.log(
            `Asset ${asset.options.symbol} (${asset.options.address}) already exists in wallet, skipping...`,
          )
          continue
        }

        // Add asset globally without specifying an account
        await TokenStorage.get().addToken({
          address: asset.options.address,
          name: asset.options.name,
          symbol: asset.options.symbol,
          decimals: asset.options.decimals,
        })
      }
    }

    return true
  })
