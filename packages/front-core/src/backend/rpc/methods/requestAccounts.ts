import { z } from "zod"
import { assert } from "ts-essentials"
import { UIManager } from "../popupUIManager"

export const requestAccounts = z
  .function()
  .args(
    z.object({
      uiManager: z.instanceof(UIManager),
    }),
  )
  .implement(async (extraParams) => {
    const { uiManager } = extraParams

    // Ask user to approve connection and select account
    const result = await uiManager.changeUIToConnectWallet({})
    assert(result.approved, "User rejected connect wallet")

    // Use the selected account address if provided
    assert(result.address, "No account selected")
    const aztecAddress = result.address

    return [aztecAddress]
  })
