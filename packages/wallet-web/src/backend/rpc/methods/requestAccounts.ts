import { z } from "zod"
import { AccountStorage } from "src/backend"
import { assert } from "ts-essentials"
import { UIManager } from "../popupUIManager"
import { CompleteAddress } from "@aztec/aztec.js"

export const requestAccounts = z
  .function()
  .args(
    z.object({
      uiManager: z.instanceof(UIManager),
    }),
  )
  .implement(async (extraParams) => {
    const { uiManager } = extraParams

    // TODO: pass permissions etc...
    const confirmed = await uiManager.changeUIToConnectWallet({})
    if (!confirmed) {
      throw new Error("User rejected connect wallet")
    }
    const currentAccount = AccountStorage.getCurrentAccount()
    console.log("currentAccount in requestAccounts: ", currentAccount)

    assert(currentAccount && currentAccount.completeAddress, "No accounts found")

    const aztecAddress = (await CompleteAddress.fromString(currentAccount.completeAddress)).address

    // TODO: only return selected accounts
    return [aztecAddress.toString()]
  })
