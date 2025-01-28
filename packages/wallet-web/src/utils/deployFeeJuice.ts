//When testing locally, this will auto deploy.
//when testing on testnet/ our hosted pxe, this will be already deployed.
//make one of these for deploying the registry account
//make one for the fee paying contract.
//that should be the task of the week.

//these contracts should be deployed in another pxe instance, this
//will replicate the real world.

import {
  AccountWalletWithSecretKey,
  AztecAddress,
  createPXEClient,
  Fr,
  PXE,
  L1FeeJuicePortalManager,
  createLogger,
  waitForPXE,
  GrumpkinScalar,
} from "@aztec/aztec.js"
import { getSchnorrAccount } from "@aztec/accounts/schnorr"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { AccountManager, deriveMasterIncomingViewingSecretKey } from "@aztec/aztec.js"
import {
  createPublicClient,
  createWalletClient,
  http,
  PublicClient,
  WalletClient,
  HttpTransport,
  Chain,
  Account,
} from "viem"
import { foundry } from "viem/chains"
import { mnemonicToAccount } from "viem/accounts"

const MONEYMONEY = 10000000000000000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const logger = createLogger("FeeJuice")

function getL1WalletClient(rpcUrl: string, index = 0) {
  const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: index })
  return createWalletClient({
    account: hdAccount,
    chain: foundry,
    transport: http(rpcUrl),
  })
}

//create a schnorr account that will represent the obsidion account
//this needs to be stored in localstorage
export const createObsidionAccount = async (pxe: PXE) => {
  const secretKey = Fr.random()
  const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
  const accountContract = new SingleKeyAccountContract(encryptionPrivateKey)

  // Create a new AccountManager instance
  const account = await AccountManager.create(pxe, secretKey, accountContract)

  //deploy the account
  const wallet = await account.register() // Returns AccountWalletWithSecretKey

  //deploy
  const deployedAccount = await account.deploy().wait()
  console.log("deployedAccount", deployedAccount)
  // Store both the address and the secret key
  localStorage.setItem("obsidionAccountAddress", wallet.getAddress().toString())

  logger.info("Obsidion account created:", {
    address: wallet.getAddress().toString(),
  })

  return wallet
}

export async function deployAndFundFeeJuice() {
  const PXE_URL2 = "http://localhost:8081"
  const pxe2 = createPXEClient(PXE_URL2)
  await waitForPXE(pxe2)

  //create a schnorr account that will represent the obsidion account
  //this needs to be stored in localstorage
  const obsidionAccount = await createObsidionAccount(pxe2)

  // Get contract addresses
  const { protocolContractAddresses, l1ContractAddresses } = await pxe2.getNodeInfo()
  const feeJuiceAddress = protocolContractAddresses.feeJuice
  const feeJuicePortalAddress = l1ContractAddresses.feeJuicePortalAddress
  const feeTokenL1 = l1ContractAddresses.feeJuiceAddress

  // Setup L1 clients using viem
  const rpcUrl = "http://localhost:8545" //needs to be dynamic, based on prod environment
  const walletClient: WalletClient<HttpTransport, Chain, Account> = getL1WalletClient(rpcUrl)
  const publicClient: PublicClient<HttpTransport, Chain> = createPublicClient({
    chain: foundry,
    transport: http(rpcUrl),
  })

  // Create portal manager
  const portalManager = new L1FeeJuicePortalManager(
    feeJuicePortalAddress,
    feeTokenL1,
    publicClient,
    walletClient,
    logger,
  )

  // Bridge tokens from L1 to L2
  const { claimAmount, claimSecret, messageHash, messageLeafIndex } =
    await portalManager.bridgeTokensPublic(obsidionAccount.getAddress(), MONEYMONEY, true)

  logger.info("Waiting for L1->L2 message inclusion...")
  await waitForMessageInclusion(pxe2, feeJuiceAddress, messageHash, claimSecret)

  // Claim the tokens on L2
  const obsidionFeeJuiceContract = await FeeJuiceContract.at(feeJuiceAddress, obsidionAccount)

  // Dummy transactions to ensure L1->L2 message inclusion
  await obsidionFeeJuiceContract.methods.check_balance(0n).send().wait()
  await obsidionFeeJuiceContract.methods.check_balance(0n).send().wait()

  try {
    await obsidionFeeJuiceContract.methods.set_portal(feeJuicePortalAddress).send().wait()
  } catch (error) {
    logger.info("Portal already set or other error occurred:", error)
  }

  await obsidionFeeJuiceContract.methods
    .claim(obsidionAccount.getAddress(), claimAmount, claimSecret, messageLeafIndex)
    .send()
    .wait()

  const balance = await obsidionFeeJuiceContract.methods
    .balance_of_public(obsidionAccount.getAddress())
    .simulate()

  logger.info(`Obsidion account funded with ${balance.toString()} fee juice`)

  // Store addresses in localStorage
  localStorage.setItem("feeJuiceAddress", feeJuiceAddress.toString())
  localStorage.setItem("portalAddress", feeJuicePortalAddress.toString())
  localStorage.setItem("obsidionAccount", obsidionAccount.toString())
  localStorage.setItem("obsidianAddress", obsidionAccount.getAddress().toString())

  return {
    obsidionAccount,
    feeJuiceAddress,
    feeJuicePortalAddress,
    balance,
  }
}

async function waitForMessageInclusion(
  pxe: PXE,
  feeJuiceAddress: AztecAddress,
  messageHash: string,
  claimSecret: Fr,
  interval = 5000,
) {
  let witness
  while (!witness) {
    await new Promise((resolve) => setTimeout(resolve, interval))
    try {
      witness = await pxe.getL1ToL2MembershipWitness(
        feeJuiceAddress,
        Fr.fromHexString(messageHash),
        claimSecret,
      )
    } catch (err) {
      logger.info(`Error getting witness: ${err}`)
    }
    if (!witness) {
      logger.info(`No L1->L2 message found, checking again in ${interval / 1000}s...`)
    }
  }
  logger.info("Message included on L2")
}
