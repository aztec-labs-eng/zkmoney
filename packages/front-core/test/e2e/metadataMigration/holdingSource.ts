/**
 * A vault holding as a migration source: the sandbox profile's ERC-4626 holdings, a funder that
 * mints their shares, and the destination's own portal for the share. Needs `pnpm sandbox:up`,
 * whose config service serves the profile.
 */
import { TestERC20Abi } from "@oxide/l1-contracts"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"
import { createWalletClient, erc4626Abi, http, maxUint256 } from "viem"
import type { Address, PublicClient } from "viem"
import { foundry } from "viem/chains"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import type { OxideTokenSandbox } from "../../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import { holdingCatalog } from "../../../src/engine/holdings"
import type { HoldingListing } from "../../../src/engine/holdings"
import type { DestinationBridge } from "./fixture"
import { deployTokenPortal } from "./frozenSource"
import type { FundUnderlying } from "./frozenSource"

const CONFIG_SERVICE = process.env.CONFIG_SERVICE_URL ?? "http://localhost:8083"
const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"

const json = async (path: string) => {
  const response = await fetch(`${CONFIG_SERVICE}${path}`)
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`)
  return response.json()
}

export interface VaultHolding {
  featureId: string
  /** The vault, which is the holding bridge's underlying. */
  share: Address
}

/** The profile's listed ERC-4626 holdings that hold the vault's asset straight, with no conversion. */
export async function sandboxVaultHoldings(): Promise<VaultHolding[]> {
  const [manifest, profile] = await Promise.all([
    json("/oxide/sandbox.json"),
    json("/profiles/sandbox.json"),
  ])
  const version = profile.versions[profile.current]
  const pinned = { portal: version.oxide.portal as string }
  const { deployment } = pinnedOxideDeployment(manifest, pinned)
  const listings = (version.holdings ?? []) as HoldingListing[]
  return holdingCatalog(deployment, pinned, listings).listed.flatMap((h) =>
    h.kind === "yield" && h.terms === "erc4626" && h.conversion === "None"
      ? [{ featureId: h.featureId, share: h.held.underlying as Address }]
      : [],
  )
}

/** Mints `amount` shares to `to`, through the vault's asset owner, which anvil impersonates. */
export function vaultShareFunder(client: PublicClient, share: Address): FundUnderlying {
  const anvil = client as never as { request(args: unknown): Promise<unknown> }
  return async (to, amount) => {
    const asset = await client.readContract({
      address: share,
      abi: erc4626Abi,
      functionName: "asset",
    })
    const owner = await client.readContract({
      address: asset,
      abi: TestERC20Abi,
      functionName: "owner",
    })
    await anvil.request({ method: "anvil_impersonateAccount", params: [owner] })
    await anvil.request({ method: "anvil_setBalance", params: [owner, "0x3635c9adc5dea00000"] })
    const wallet = createWalletClient({ account: owner, chain: foundry, transport: http(L1_URL) })
    const send = async (request: Parameters<typeof wallet.writeContract>[0]) =>
      client.waitForTransactionReceipt({ hash: await wallet.writeContract(request) })
    try {
      const minter = await client.readContract({
        address: asset,
        abi: TestERC20Abi,
        functionName: "minters",
        args: [owner],
      })
      if (!minter)
        await send({ address: asset, abi: TestERC20Abi, functionName: "addMinter", args: [owner] })
      const assets = await client.readContract({
        address: share,
        abi: erc4626Abi,
        functionName: "previewMint",
        args: [amount],
      })
      await send({ address: asset, abi: TestERC20Abi, functionName: "mint", args: [owner, assets] })
      await send({
        address: asset,
        abi: TestERC20Abi,
        functionName: "approve",
        args: [share, maxUint256],
      })
      await send({ address: share, abi: erc4626Abi, functionName: "mint", args: [amount, to] })
    } finally {
      await anvil.request({ method: "anvil_stopImpersonatingAccount", params: [owner] })
    }
  }
}

/** The destination's portal for `share`: the holding a migrated vault position lands in. */
export async function deployHoldingDestination(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  holding: VaultHolding,
) {
  const portal = await deployTokenPortal(
    sandbox,
    user,
    { ...sandbox, nodeUrl: AZTEC_NODE_URL },
    holding.share,
  )
  const bridge: DestinationBridge = {
    id: holding.featureId,
    portal: portal.tuple.portal,
    token: holding.share,
    l2Token: portal.tuple.l2Token,
    symbol: "SHARE",
  }
  return { ...portal, bridge }
}
