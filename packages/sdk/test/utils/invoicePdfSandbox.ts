/** A fresh local PXE, random lab account, and synthetic Oxide asset. No public chain or shared PXE. */
import { mkdtemp, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTestClient, http } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

import { generateSchnorrAccounts } from "@aztec/accounts/testing"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { ContractService, NodeContractServiceStorage, Network } from "@obsidion/contracts"
import { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } from "../../src/feePaymentMethod/sponsored_fpc.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { ensurePublicChecksPublished } from "./standardContracts.js"
import { setupOxideTokenSandbox } from "./oxideTokenSandbox.js"

export const INVOICE_SANDBOX_NODE = "http://localhost:8080"
export const INVOICE_SANDBOX_L1 = "http://localhost:8545"

/** Inspect both endpoints before any deployment, mint, or test transaction. */
export async function assertInvoiceSandbox() {
  for (const [name, expected] of [["AZTEC_NODE_URL", INVOICE_SANDBOX_NODE], ["SANDBOX_L1_RPC_URL", INVOICE_SANDBOX_L1]] as const) {
    if (process.env[name] && new URL(process.env[name]!).href !== new URL(expected).href)
      throw new Error(`${name} must point at ${expected} for this local-only invoice test`)
  }
  const node = createAztecNodeClient(INVOICE_SANDBOX_NODE)
  const info = await node.getNodeInfo()
  const response = await fetch(INVOICE_SANDBOX_L1, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
  })
  const result = await response.json() as { result?: string }
  if (Number(info.l1ChainId) !== 31337 || result.result !== "0x7a69")
    throw new Error("Invoice integration requires the local Anvil chain 31337 on both endpoints")
  return node
}

export async function setupInvoicePdfSandbox() {
  const node = await assertInvoiceSandbox()
  // This test alone owns the deployer's nonce. Funding is an Anvil state operation, not a transfer
  // from a shared account that other local services may be using concurrently.
  const l1RelayerPrivateKey = generatePrivateKey()
  const l1Deployer = privateKeyToAccount(l1RelayerPrivateKey)
  const anvil = createTestClient({ mode: "anvil", chain: foundry, transport: http(INVOICE_SANDBOX_L1) })
  await anvil.setBalance({ address: l1Deployer.address, value: 1_000n * 10n ** 18n })
  const directory = await mkdtemp(join(tmpdir(), "obsidion-invoice-pdf-"))
  await mkdir(join(directory, "pxe"), { recursive: true })
  const wallet = await ObsidionWalletTest.create(node, {
    dataDirectory: join(directory, "pxe"),
    proverEnabled: true,
    autoSync: false,
  })
  try {
    const accountData = await generateSchnorrAccounts(1, "schnorr_initializerless")
    const accounts = await Promise.all(accountData.map(async (data) => {
      const manager = await wallet.createSchnorrAccount(data.secret, data.salt, data.signingKey, data.type)
      return manager.getAccountContract().getAccount(await manager.getCompleteAddress()) as BaseAccount
    }))
    await wallet.setAccounts(accounts)
    ContractService.resetInstance()
    const contractService = ContractService.getInstance(
      new NodeContractServiceStorage(Network.SANDBOX), node, wallet.pxe, Network.SANDBOX,
      { source: "local-ledger", oxideEnvProfile: null },
    )
    await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
    await wallet.pxe.registerContract(await getSponsoredFPCInstance())
    const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
    await ensurePublicChecksPublished(wallet, accounts[0]!.getAddress())
    const setup = { node, wallet, pxe: wallet.pxe, accounts, secretKeys: accountData.map((a) => a.secret), contractService, sponsoredFeePaymentMethod }
    const sandbox = await setupOxideTokenSandbox({
      setup, accountData, l1RelayerPrivateKey, holderAccountIndex: 0, relayerAccountIndex: 0,
      initialFundHuman: "10", tokenName: "Invoice Lab Asset", tokenSymbolOnChain: "LAB",
    })
    return { ...sandbox, directory }
  } catch (error) {
    await wallet.pxe.stop()
    throw error
  }
}
