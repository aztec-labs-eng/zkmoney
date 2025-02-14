import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { createPXEClient } from "@aztec/aztec.js"
import { PXE } from "@aztec/circuit-types"
import { getDefaultPXEURL } from "./constants"

export const getTestAccounts = async (pxe?: PXE) => {
  console.log("getTestAccounts...")
  pxe = pxe ?? createPXEClient(localStorage.getItem("obsidion_pxe_url") || getDefaultPXEURL())
  const accs = await getDeployedTestAccountsWallets(pxe)
  return accs
}
