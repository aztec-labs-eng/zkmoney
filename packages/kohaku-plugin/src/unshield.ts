import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { AssetAmount, Kind } from "@kohaku-eth/plugins"
import type { ClaimSponsorContext, ObsidionAccount, TokenService } from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex, PublicClient } from "viem"
import type { DeferringNode } from "./deferredSubmit"

/** A proven Oxide withdrawal, ready for {@link createZkMoneyBroadcaster}. */
export type ZkMoneyPrivateOperation = Kind<
  "privateOperation",
  {
    kind: "unshield"
    asset: AssetAmount
    to: Address
    txHash: string
    /** The proven `Tx`, serialized. */
    tx: Hex
    /** The tx's kernel expiry: the broadcaster refuses it after this. */
    expiresAtMs: number
  }
>

export interface UnshieldDeps {
  deferring: DeferringNode
  token: TokenService
  account: ObsidionAccount
  tuple: OxideEnvTuple
  l1: PublicClient
  sponsor: () => Promise<ClaimSponsorContext>
}

/**
 * Proves a ClaimFPC-sponsored, TEE-attested burn of `asset.amount` to `to`, paid out in DAI by the
 * deployment's stablecoin withdrawal executor, and holds it for the broadcaster. The passkey prompts
 * once, for the batch's signature.
 */
export async function prepareUnshieldTx(
  deps: UnshieldDeps,
  asset: AssetAmount,
  to: Address,
): Promise<ZkMoneyPrivateOperation> {
  const sponsor = await deps.sponsor()
  let expiresAtMs = 0
  const tx = await deps.deferring.capture(() =>
    deps.token.exitToL1PrivateSponsored(
      EthAddress.fromString(to),
      asset.amount.toString(),
      sponsor,
      {
        userAccount: deps.account,
        useRawAmount: true,
        withdrawal: { tuple: deps.tuple, l1: deps.l1, stablecoin: { route: "DAI" } },
        onTxHash: async (_hash, proven) => {
          expiresAtMs = proven.expiresAtMs
        },
      },
    ),
  )
  return {
    __type: "privateOperation",
    kind: "unshield",
    asset,
    to,
    txHash: (await tx.getTxHash()).toString(),
    tx: `0x${tx.toBuffer().toString("hex")}`,
    expiresAtMs,
  }
}
