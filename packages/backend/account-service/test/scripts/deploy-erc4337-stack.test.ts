/**
 * deploy-erc4337-stack (U1) against a local anvil. Requires an external `anvil --odyssey` at
 * ANVIL_RPC_URL (the harness asserts the P-256 precompile) — run via `test:scripts`.
 */

import { beforeAll, describe, expect, it } from "vitest"
import {
  type Address,
  type WalletClient,
  createWalletClient,
  getContractAddress,
  http,
  parseEther,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { OxidePaymasterAbi, deployOxideAccountFactory } from "@oxide/l1-contracts"

import {
  assertEntryPointReady,
  assertNotSeeded,
  deployStack,
  planDeploy,
  resolveDeployer,
} from "../../scripts/deploy-erc4337-stack.js"
import {
  ANVIL_RPC_URL,
  CANONICAL_ENTRY_POINT,
  type HarnessClients,
  createHarnessClients,
  deployCanonicalEntryPoint,
} from "../harness/deployRegistrationSet.js"

let clients: HarnessClients

beforeAll(async () => {
  clients = await createHarnessClients()
  await deployCanonicalEntryPoint(clients.deployerWallet, clients.publicClient)
}, 120_000)

const randomAddress = (): Address => privateKeyToAccount(generatePrivateKey()).address

/** A fresh, funded deployer EOA with a clean nonce so CREATE-address predictions are stable. */
async function fundedDeployer(): Promise<{ address: Address; wallet: WalletClient }> {
  const account = privateKeyToAccount(generatePrivateKey())
  const wallet = createWalletClient({ account, chain: foundry, transport: http(ANVIL_RPC_URL) })
  const hash = await clients.deployerWallet.sendTransaction({
    to: account.address,
    value: parseEther("10"),
  } as any)
  await clients.publicClient.waitForTransactionReceipt({ hash })
  return { address: account.address, wallet }
}

const readPaymaster = (paymaster: Address, functionName: string, args: readonly unknown[] = []) =>
  clients.publicClient.readContract({
    address: paymaster,
    abi: OxidePaymasterAbi,
    functionName,
    args,
  } as any)

describe("deployStack — happy path", () => {
  it("deploys factory + paymaster with signer/bundler baked in and owner == deployer", async () => {
    const dep = await fundedDeployer()
    const signer = randomAddress()
    const bundler = randomAddress()

    const { factory, paymaster } = await deployStack({
      publicClient: clients.publicClient,
      walletClient: dep.wallet,
      entryPoint: CANONICAL_ENTRY_POINT,
      signer,
      bundler,
    })

    expect((await readPaymaster(paymaster, "signer")) as Address).toBe(signer)
    expect(await readPaymaster(paymaster, "$allowedBundler", [bundler])).toBe(true)
    expect(((await readPaymaster(paymaster, "owner")) as Address).toLowerCase()).toBe(
      dep.address.toLowerCase(),
    )
    expect(await clients.publicClient.getCode({ address: factory })).not.toBe(undefined)
  })
})

describe("planDeploy — zero-broadcast dry-run", () => {
  it("predicts the CREATE addresses without sending anything", async () => {
    const dep = await fundedDeployer()
    const pc = clients.publicClient

    const nonceBefore = await pc.getTransactionCount({ address: dep.address, blockTag: "pending" })
    const plan = await planDeploy(pc, dep.address)
    const nonceAfter = await pc.getTransactionCount({ address: dep.address, blockTag: "pending" })

    expect(nonceAfter).toBe(nonceBefore) // nothing broadcast
    expect(plan.deployerNonce).toBe(nonceBefore)
    expect(plan.predictedFactory).toBe(
      getContractAddress({ from: dep.address, nonce: BigInt(nonceBefore) }),
    )

    // A real deploy from the same account lands exactly at the predicted addresses.
    const { factory, paymaster } = await deployStack({
      publicClient: pc,
      walletClient: dep.wallet,
      entryPoint: CANONICAL_ENTRY_POINT,
      signer: randomAddress(),
      bundler: randomAddress(),
    })
    expect(factory.toLowerCase()).toBe(plan.predictedFactory.toLowerCase())
    expect(paymaster.toLowerCase()).toBe(plan.predictedPaymaster.toLowerCase())
  })
})

describe("assertNotSeeded — refuse-if-seeded", () => {
  it("aborts on a seeded live contract without bypass, proceeds with bypass", async () => {
    const dep = await fundedDeployer()
    const { factory, paymaster } = await deployStack({
      publicClient: clients.publicClient,
      walletClient: dep.wallet,
      entryPoint: CANONICAL_ENTRY_POINT,
      signer: randomAddress(),
      bundler: randomAddress(),
    })

    await expect(
      assertNotSeeded(clients.publicClient, { factory, paymaster }, false),
    ).rejects.toThrow(/already has code/)
    await expect(
      assertNotSeeded(clients.publicClient, { factory, paymaster }, true),
    ).resolves.toBeUndefined()
    // an unset / never-deployed target is not "seeded"
    await expect(
      assertNotSeeded(
        clients.publicClient,
        { factory: undefined, paymaster: randomAddress() },
        false,
      ),
    ).resolves.toBeUndefined()
  })
})

describe("deployStack — resume reuses an existing factory", () => {
  it("skips the factory deploy when existingFactory already has code", async () => {
    const dep = await fundedDeployer()
    const factory = await deployOxideAccountFactory(dep.wallet, clients.publicClient)

    const result = await deployStack({
      publicClient: clients.publicClient,
      walletClient: dep.wallet,
      entryPoint: CANONICAL_ENTRY_POINT,
      signer: randomAddress(),
      bundler: randomAddress(),
      existingFactory: factory,
    })
    expect(result.factory).toBe(factory)
  })
})

describe("assertEntryPointReady — catch a wrong EntryPoint before broadcasting the factory", () => {
  it("passes for the canonical EntryPoint, rejects an empty address and a non-EntryPoint contract", async () => {
    const dep = await fundedDeployer()
    await expect(
      assertEntryPointReady(clients.publicClient, CANONICAL_ENTRY_POINT),
    ).resolves.toBeUndefined()

    await expect(assertEntryPointReady(clients.publicClient, randomAddress())).rejects.toThrow(
      /no contract/,
    )

    const notAnEntryPoint = await deployOxideAccountFactory(dep.wallet, clients.publicClient)
    await expect(assertEntryPointReady(clients.publicClient, notAnEntryPoint)).rejects.toThrow(
      /not an ERC-4337 EntryPoint/,
    )
  })
})

describe("resolveDeployer — key policy", () => {
  const RAW = generatePrivateKey()

  it("refuses a raw deployer key on mainnet (chainId 1)", async () => {
    await expect(resolveDeployer({ chainId: 1n, privateKey: RAW })).rejects.toThrow(/mainnet/)
  })

  it("allows a raw deployer key off-mainnet", async () => {
    const signer = await resolveDeployer({ chainId: 11155111n, privateKey: RAW })
    expect(signer.address).toBe(privateKeyToAccount(RAW).address)
  })

  it("fails fast when no deployer key material is set", async () => {
    await expect(resolveDeployer({ chainId: 31337n })).rejects.toThrow(
      /neither privateKey nor kmsKeyArn/,
    )
  })
})
