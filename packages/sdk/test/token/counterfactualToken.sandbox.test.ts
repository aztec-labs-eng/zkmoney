/**
 * An oxide token that was never published: the node holds no instance, so a token service registers the instance its
 * immutables commit to. The sandbox's published DAI token still registers from the node.
 *
 * Requires `pnpm sandbox:up --with-enclave`.
 * Run: pnpm --dir packages/sdk test:sandbox test/token/counterfactualToken.sandbox.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ViemClient } from "@aztec-labs/ethereum/types"
import { feeTokenBridge, oxideManifestEntries, pinnedOxideDeployment } from "@obsidion/core/oxide"
import { OxidePortalContract } from "@oxide/l1-contracts"
import { parseUnits } from "viem"
import type { Address } from "viem"
import {
  DEFAULT_CONTRACTS,
  TokenService,
  predictOxideTokenInstanceWithArtifact,
  readOxideTokenImmutables,
} from "../../src/index.js"
import type { OxideTokenContract } from "../../src/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import type { OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"

const L1_RECIPIENT = EthAddress.fromString(`0x${"11".repeat(20)}`)

/** The sandbox's fee-token bridge, from the manifest config-service serves. */
async function sandboxDai(): Promise<{ l2Token: AztecAddress; portal: string }> {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest = await response.json()
  const entries = oxideManifestEntries(manifest) as { portal: string }[]
  const { deployment } = pinnedOxideDeployment(manifest, { portal: entries.at(-1)!.portal })
  const bridge = feeTokenBridge(deployment)
  if (!bridge) throw new Error("The sandbox deployment has no fee-token bridge")
  return { l2Token: AztecAddress.fromStringUnsafe(bridge.l2Token), portal: bridge.portal }
}

describe("an unpublished oxide token", () => {
  let sandbox: OxideTokenSandbox
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let relayer: BaseAccount
  let recipient: BaseAccount
  let token: AztecAddress
  let dai: AztecAddress
  let service: TokenService
  const asked: string[] = []

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({
      counterfactual: true,
      tokenName: "Counterfactual",
      tokenSymbolOnChain: "CFT",
    })
    ;({ wallet, node } = sandbox)
    relayer = sandbox.accounts[0]!
    recipient = sandbox.accounts[1]!
    token = sandbox.tokenContract.address
    const daiBridge = await sandboxDai()
    dai = daiBridge.l2Token

    // The wallet's source: each token's immutables, read off its L1 portal.
    const portals = new Map([
      [token.toString(), sandbox.oxideStack.l1Deployment.tokenPortal as string],
      [dai.toString(), daiBridge.portal],
    ])
    const client = sandbox.oxideStack.publicClient as unknown as ViemClient
    TokenService.setImmutablesSource(async (address) => {
      asked.push(address.toString())
      const portal = portals.get(address.toString())
      if (!portal) throw new Error(`No portal for token ${address}`)
      return readOxideTokenImmutables(new OxidePortalContract(client, portal as Address))
    })
    console.log(`[OX-1564] unpublished token ${token}, portal ${portals.get(token.toString())}`)
    console.log(`[OX-1564] sandbox DAI ${dai}, portal ${daiBridge.portal}`)
  })

  it("is known to neither the node nor the PXE", async () => {
    expect(await node.getContract(token)).toBeUndefined()
    expect(await wallet.pxe.getContractInstance(token)).toBeUndefined()
    // Its portal is bound to it all the same.
    expect((await sandbox.oxideStack.l1Deployment.portal.getL2Token()).equals(token)).toBe(true)
  })

  it("registers the published DAI token from the node", async () => {
    const published = await node.getContract(dai)
    expect(published).toBeDefined()

    const daiService = await TokenService.create(wallet, recipient, dai)

    expect(asked).not.toContain(dai.toString())
    const registered = await wallet.pxe.getContractInstance(dai)
    expect(registered?.originalContractClassId.equals(published!.originalContractClassId)).toBe(
      true,
    )
    expect(await daiService.getBalance(recipient)).toBeGreaterThanOrEqual(0n)
  })

  it("registers the unpublished token from its immutables", async () => {
    service = await TokenService.create(wallet, relayer, token, sandbox.teeSigner)

    expect(asked).toContain(token.toString())
    const artifact = await sandbox.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oxideToken,
    )
    const predicted = await predictOxideTokenInstanceWithArtifact(
      artifact,
      sandbox.oxideStack.l1Deployment.immutables,
    )
    const registered = await wallet.pxe.getContractInstance(token)
    expect(registered?.address.equals(token)).toBe(true)
    expect(registered?.originalContractClassId.equals(predicted.originalContractClassId)).toBe(true)
    expect(await node.getContract(token)).toBeUndefined()
  })

  it("reads metadata and an empty balance", async () => {
    const info = await service.fetchTokenInformation()
    expect(info.address).toBe(token.toString())
    expect(info.decimals).toBe(18)
    expect(await service.getBalance(relayer)).toBe(0n)
  })

  it("stores an L1 deposit", async () => {
    await sandbox.fundPrivateBalance({ amount: parseUnits("100", 18) })

    expect(await service.getBalance(relayer)).toBe(parseUnits("100", 18))
  })

  it("spends the deposit in a private transfer", async () => {
    const result = await service.sendToken(recipient.getAddress(), "25", {
      userAccount: relayer,
      resolveSpendMetadata: sandbox.resolveSpendMetadata,
      resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
    })
    const { txHash } = await result.txPromise
    console.log(`[OX-1564] transfer on the unpublished token: ${txHash}`)

    expect(await service.getBalance(relayer)).toBe(parseUnits("75", 18))
    expect(await service.getBalance(recipient)).toBe(parseUnits("25", 18))
  })

  it("burns for an L1 withdrawal", async () => {
    const amount = parseUnits("10", 18)
    const result = await service.exitToL1Private(L1_RECIPIENT, amount.toString(), {
      withdrawal: sandbox.withdrawal,
      userAccount: relayer,
      useRawAmount: true,
      resolveSpendMetadata: sandbox.resolveSpendMetadata,
      resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
    })
    const settled = await result.txPromise
    console.log(`[OX-1564] withdrawal burn on the unpublished token: ${settled.txHash}`)

    expect(await service.getBalance(relayer)).toBe(parseUnits("65", 18))
  })

  it("cannot lock its class-update delay", async () => {
    const contract = (await service.getTokenContract()) as unknown as OxideTokenContract
    const lock = contract.methods.lock_update_delay().send({
      from: relayer.getAddress(),
      fee: { paymentMethod: sandbox.sponsoredFeePaymentMethod },
    })

    const error = await lock.then(
      () => undefined,
      (e: unknown) => e,
    )
    console.log(`[OX-1564] lock_update_delay on the unpublished token: ${String(error)}`)
    // The instance registry takes `set_update_delay` only from a published contract.
    expect(String(error)).toMatch(/msg.sender is not deployed/)
  })
})
