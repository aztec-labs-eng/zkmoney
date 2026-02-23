import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import type { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { NodeContractServiceStorage } from "../../../../aztec-contracts/dist/services/contractService/storage.js"
import { CONTRACT_SERVICE_VERSION } from "../../../../aztec-contracts/src/services/contractService/constants.js"
import "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"

interface Placeholder {
  wallet: ObsidionWalletTest
  adminAccount: AccountWithSecretKey
  contractService: ContractService
}
export async function placeholder(): Promise<Placeholder> {
  const nodeUrl = process.env.AZTEC_NODE_URL || "http://localhost:8080"
  const node = createAztecNodeClient(nodeUrl)
  const wallet = await ObsidionWalletTest.create(node)

  const accountsData = await getInitialTestAccountsData()
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      const account = await (
        await wallet.createSchnorrAccount(accountData.secret, accountData.salt)
      ).getAccount()
      await wallet.setAccounts([account])
      return account
    }),
  )
  const adminAccount = accounts[0]

  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "testnet")

  // clear the contract service instance if exits
  ContractService.resetInstance()

  const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, "sandbox", {
    useHardcodedArtifact: true,
    useLocalArtifactForToken: true,
  })

  return { wallet, adminAccount, contractService }
}
