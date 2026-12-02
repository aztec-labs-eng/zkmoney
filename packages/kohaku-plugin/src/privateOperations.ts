/**
 * Unshields and private transfers: TEE-attested Oxide token operations that the plugin proves and
 * holds for the broadcaster. The account's sponsorship pays the L2 fee, and the account signs the
 * batch once.
 */
import { EthAddress, type AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import type { AssetAmount, Kind } from "@kohaku-eth/plugins"
import {
  ObsidionAccount,
  txExpiresAtMs,
  type WithdrawalOptions,
  type ClaimSponsorContext,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex, PublicClient } from "viem"
import type { ActingAccount } from "./account"
import type { DeferringNode } from "./deferredSubmit"
import type { ZkMoneySponsorship } from "./sponsorship"

/** A proven private operation, ready for {@link createZkMoneyBroadcaster}. */
export type ZkMoneyPrivateOperation = Kind<
  "privateOperation",
  {
    kind: "unshield" | "transfer"
    asset: AssetAmount
    /** The L1 recipient of an unshield, or the Aztec recipient of a transfer. */
    to: string
    txHash: string
    /** The proven `Tx`, serialized. */
    tx: Hex
    /** The tx's kernel expiry: the broadcaster refuses it after this. */
    expiresAtMs: number
  }
>

export interface PrivateSendDeps {
  deferring: DeferringNode
  wallet: ObsidionWallet
  /** The token service of the asset's bridge, with its TEE signer set. */
  token: TokenService
  account: ActingAccount
  sponsorship: ZkMoneySponsorship
}

interface PaidSend {
  userAccount: ActingAccount
  resolveSpendMetadata: Awaited<ReturnType<ActingAccount["makeSpendMetadataResolver"]>>
  resolveDepositSpendMetadata: Awaited<
    ReturnType<ActingAccount["makeDepositSpendMetadataResolver"]>
  >
  sendOptions: SendInteractionOptions
}

/** Proves the send on the account's sponsorship and holds the tx instead of submitting it. */
async function hold(
  deps: PrivateSendDeps,
  fields: Pick<ZkMoneyPrivateOperation, "kind" | "asset" | "to">,
  send: {
    sponsored(sponsor: ClaimSponsorContext, userAccount: ObsidionAccount): Promise<unknown>
    paid(options: PaidSend): Promise<{ txPromise: Promise<unknown> }>
  },
): Promise<ZkMoneyPrivateOperation> {
  const { wallet, account, sponsorship } = deps
  const tx = await deps.deferring.capture(async () => {
    if (sponsorship.kind === "claimFpc") {
      if (!(account instanceof ObsidionAccount)) {
        throw new Error("ClaimFPC sponsors zk.money accounts only; pass a fee payment method")
      }
      return send.sponsored(
        await sponsorship.context({ wallet, contractService: wallet.contractService }),
        account,
      )
    }
    return (
      await send.paid({
        userAccount: account,
        resolveSpendMetadata: await account.makeSpendMetadataResolver(),
        resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
        sendOptions: {
          from: account.getAddress(),
          fee: { paymentMethod: await sponsorship.paymentMethod(wallet) },
        },
      })
    ).txPromise
  })
  return {
    __type: "privateOperation",
    ...fields,
    txHash: (await tx.getTxHash()).toString(),
    tx: `0x${tx.toBuffer().toString("hex")}`,
    expiresAtMs: txExpiresAtMs(tx.data.expirationTimestamp),
  }
}

/**
 * A burn of `asset.amount` to `to` on L1, paid out by the deployment's stablecoin withdrawal
 * executor, or into `deps.withdrawal`'s escrow, such as an Across bridge-out.
 */
export function prepareUnshieldTx(
  deps: PrivateSendDeps & {
    tuple: OxideEnvTuple
    l1: PublicClient
    withdrawal?: WithdrawalOptions
  },
  asset: AssetAmount,
  to: Address,
): Promise<ZkMoneyPrivateOperation> {
  const recipient = EthAddress.fromString(to)
  const amount = asset.amount.toString()
  const options = {
    useRawAmount: true,
    withdrawal: deps.withdrawal ?? {
      tuple: deps.tuple,
      l1: deps.l1,
      stablecoin: { route: "DAI" as const },
    },
  }
  return hold(
    deps,
    { kind: "unshield", asset, to },
    {
      sponsored: (sponsor, userAccount) =>
        deps.token.exitToL1PrivateSponsored(recipient, amount, sponsor, {
          ...options,
          userAccount,
        }),
      paid: (paid) => deps.token.exitToL1Private(recipient, amount, { ...options, ...paid }),
    },
  )
}

/** A private transfer of `asset.amount` to the Aztec account `to`. */
export function prepareTransferTx(
  deps: PrivateSendDeps,
  asset: AssetAmount,
  to: AztecAddress,
): Promise<ZkMoneyPrivateOperation> {
  const amount = asset.amount.toString()
  const options = { useRawAmount: true }
  return hold(
    deps,
    { kind: "transfer", asset, to: to.toString() },
    {
      sponsored: (sponsor, userAccount) =>
        deps.token.sendTokenSponsored(to, amount, sponsor, { ...options, userAccount }),
      paid: (paid) => deps.token.sendToken(to, amount, { ...options, ...paid }),
    },
  )
}
