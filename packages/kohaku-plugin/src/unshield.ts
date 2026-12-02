import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { AssetAmount, Kind } from "@kohaku-eth/plugins"
import {
  txExpiresAtMs,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex, PublicClient } from "viem"
import type { DeferringNode } from "./deferredSubmit"
import type { ZkMoneySponsorship } from "./sponsorship"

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
  wallet: ObsidionWallet
  token: TokenService
  account: ObsidionAccount
  tuple: OxideEnvTuple
  l1: PublicClient
  sponsorship: ZkMoneySponsorship
}

/**
 * Proves a TEE-attested burn of `asset.amount` to `to`, paid out by the deployment's stablecoin
 * withdrawal executor, and holds it for the broadcaster. The account's sponsorship pays the L2 fee.
 * The account signs the batch once.
 */
export async function prepareUnshieldTx(
  deps: UnshieldDeps,
  asset: AssetAmount,
  to: Address,
): Promise<ZkMoneyPrivateOperation> {
  const { wallet, account, sponsorship } = deps
  const recipient = EthAddress.fromString(to)
  const amount = asset.amount.toString()
  const options = {
    userAccount: account,
    useRawAmount: true,
    withdrawal: { tuple: deps.tuple, l1: deps.l1, stablecoin: { route: "DAI" as const } },
  }
  const tx = await deps.deferring.capture(async () =>
    sponsorship.kind === "claimFpc"
      ? deps.token.exitToL1PrivateSponsored(
          recipient,
          amount,
          await sponsorship.context({ wallet, contractService: wallet.contractService }),
          options,
        )
      : (
          await deps.token.exitToL1Private(recipient, amount, {
            ...options,
            resolveSpendMetadata: await account.makeSpendMetadataResolver(),
            sendOptions: {
              from: account.getAddress(),
              fee: { paymentMethod: await sponsorship.paymentMethod(wallet) },
            },
          })
        ).txPromise,
  )
  return {
    __type: "privateOperation",
    kind: "unshield",
    asset,
    to,
    txHash: (await tx.getTxHash()).toString(),
    tx: `0x${tx.toBuffer().toString("hex")}`,
    expiresAtMs: txExpiresAtMs(tx.data.expirationTimestamp),
  }
}
