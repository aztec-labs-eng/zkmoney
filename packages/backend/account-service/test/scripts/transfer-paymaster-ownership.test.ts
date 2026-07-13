/**
 * transfer-paymaster-ownership (R11) against a local anvil. Requires an external `anvil --odyssey`
 * at ANVIL_RPC_URL — run via `test:scripts`.
 */

import { beforeAll, describe, expect, it } from "vitest"
import { type Address, type WalletClient, createWalletClient, http, parseEther } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { OxidePaymasterAbi, deployOxidePaymaster } from "@oxide/l1-contracts"

import { readOwnership, transferPaymasterOwnership } from "../../scripts/transfer-paymaster-ownership.js"
import {
  ANVIL_RPC_URL,
  CANONICAL_ENTRY_POINT,
  type HarnessClients,
  createHarnessClients,
  deployCanonicalEntryPoint,
} from "../harness/deployRegistrationSet.js"

const ZERO = "0x0000000000000000000000000000000000000000"

let clients: HarnessClients

beforeAll(async () => {
  clients = await createHarnessClients()
  await deployCanonicalEntryPoint(clients.deployerWallet, clients.publicClient)
}, 120_000)

const randomAddress = (): Address => privateKeyToAccount(generatePrivateKey()).address

/** A fresh paymaster owned by the harness deployer + a funded gated EOA that can sign acceptOwnership. */
async function freshPaymasterAndGated(): Promise<{
  paymaster: Address
  gated: ReturnType<typeof privateKeyToAccount>
  gatedWallet: WalletClient
}> {
  const paymaster = await deployOxidePaymaster(
    clients.deployerWallet,
    clients.publicClient,
    CANONICAL_ENTRY_POINT,
    randomAddress(),
    randomAddress(),
  )
  const gated = privateKeyToAccount(generatePrivateKey())
  const gatedWallet: WalletClient = createWalletClient({
    account: gated,
    chain: foundry,
    transport: http(ANVIL_RPC_URL),
  })
  const fund = await clients.deployerWallet.sendTransaction({
    to: gated.address,
    value: parseEther("1"),
  } as any)
  await clients.publicClient.waitForTransactionReceipt({ hash: fund })
  return { paymaster, gated, gatedWallet }
}

describe("transfer-paymaster-ownership — happy path", () => {
  it("transfers deployer → gated in one run and clears pendingOwner", async () => {
    const { paymaster, gated, gatedWallet } = await freshPaymasterAndGated()
    const report = await transferPaymasterOwnership({
      publicClient: clients.publicClient,
      paymaster,
      deployer: clients.accounts.deployer.address,
      gated: gated.address,
      execute: true,
      currentOwnerWallet: clients.deployerWallet,
      gatedWallet,
    })
    expect(report.done).toBe(true)
    expect(report.actions).toHaveLength(2)
    const state = await readOwnership(clients.publicClient, paymaster)
    expect(state.owner.toLowerCase()).toBe(gated.address.toLowerCase())
    expect(state.pendingOwner).toBe(ZERO)
  })
})

describe("transfer-paymaster-ownership — idempotent", () => {
  it("no-ops when the gated key already owns the paymaster", async () => {
    const { paymaster, gated, gatedWallet } = await freshPaymasterAndGated()
    const base = {
      publicClient: clients.publicClient,
      paymaster,
      deployer: clients.accounts.deployer.address,
      gated: gated.address,
      execute: true,
      currentOwnerWallet: clients.deployerWallet,
      gatedWallet,
    }
    await transferPaymasterOwnership(base)
    const second = await transferPaymasterOwnership(base)
    expect(second.done).toBe(true)
    expect(second.actions).toHaveLength(0)
  })
})

describe("transfer-paymaster-ownership — resume", () => {
  it("sends only acceptOwnership when the transfer was already initiated", async () => {
    const { paymaster, gated, gatedWallet } = await freshPaymasterAndGated()
    const hash = await clients.deployerWallet.writeContract({
      address: paymaster,
      abi: OxidePaymasterAbi,
      functionName: "transferOwnership",
      args: [gated.address],
    } as any)
    await clients.publicClient.waitForTransactionReceipt({ hash })

    const report = await transferPaymasterOwnership({
      publicClient: clients.publicClient,
      paymaster,
      deployer: clients.accounts.deployer.address,
      gated: gated.address,
      execute: true,
      gatedWallet, // no currentOwnerWallet — step 1 already landed
    })
    expect(report.done).toBe(true)
    expect(report.actions).toHaveLength(1)
    expect(report.actions[0]).toMatch(/acceptOwnership/)
  })
})

describe("transfer-paymaster-ownership — multisig", () => {
  it("initiates the transfer and leaves the accept to the multisig", async () => {
    const { paymaster } = await freshPaymasterAndGated()
    const multisig = randomAddress()
    const report = await transferPaymasterOwnership({
      publicClient: clients.publicClient,
      paymaster,
      deployer: clients.accounts.deployer.address,
      gated: multisig,
      execute: true,
      currentOwnerWallet: clients.deployerWallet, // no gatedWallet — the Safe accepts off-script
    })
    expect(report.done).toBe(false)
    expect(report.awaitingMultisigAccept).toBe(true)
    const state = await readOwnership(clients.publicClient, paymaster)
    expect(state.pendingOwner.toLowerCase()).toBe(multisig.toLowerCase())
  })
})

describe("transfer-paymaster-ownership — refuses an unexpected owner", () => {
  it("throws rather than sending blindly when the deployer no longer owns the paymaster", async () => {
    const { paymaster, gated, gatedWallet } = await freshPaymasterAndGated()
    await transferPaymasterOwnership({
      publicClient: clients.publicClient,
      paymaster,
      deployer: clients.accounts.deployer.address,
      gated: gated.address,
      execute: true,
      currentOwnerWallet: clients.deployerWallet,
      gatedWallet,
    })
    await expect(
      transferPaymasterOwnership({
        publicClient: clients.publicClient,
        paymaster,
        deployer: clients.accounts.deployer.address,
        gated: randomAddress(),
        execute: true,
        currentOwnerWallet: clients.deployerWallet,
      }),
    ).rejects.toThrow(/unexpected paymaster owner/)
  })
})

describe("transfer-paymaster-ownership — report mode", () => {
  it("reports the current owner without transferring", async () => {
    const { paymaster, gated } = await freshPaymasterAndGated()
    const report = await transferPaymasterOwnership({
      publicClient: clients.publicClient,
      paymaster,
      deployer: clients.accounts.deployer.address,
      gated: gated.address,
      execute: false,
    })
    expect(report.done).toBe(false)
    expect(report.actions).toHaveLength(0)
    expect(report.state.owner.toLowerCase()).toBe(clients.accounts.deployer.address.toLowerCase())
  })
})
