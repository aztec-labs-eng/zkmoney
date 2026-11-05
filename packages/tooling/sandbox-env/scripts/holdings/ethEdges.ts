// A spot holding's native-ETH edge on the fork: ETH in, wrapped and deposited into the WETH
// portal. `send.ts` is the way out.
import { Fr } from "@aztec-labs/aztec.js/fields"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { multiStepFeature, holdingFeatures } from "@obsidion/core/oxide"
import type { OxideBridge, SpotFeature } from "@obsidion/core/oxide"
import { assertWrapsNative } from "@obsidion/sdk"
import { depositThroughPortal } from "@obsidion/sdk/test"
import { createWalletClient, http, parseAbi, toHex } from "viem"
import type { Address } from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { L1_RPC_URL } from "./account.js"
import type { Opened } from "./session.js"
import { WalletError } from "@obsidion/core/errors"

const wethAbi = parseAbi(["function deposit() payable"])

function spotHolding(opened: Opened, featureId: string): SpotFeature {
  const holding = holdingFeatures(opened.deployment).holdings.find((h) => h.id === featureId)
  if (holding?.kind !== "spot")
    throw new WalletError("holding.noRoute", `${featureId} is no spot holding`)
  return holding
}

/** Wraps `amount` of a dev account's ETH, deposits it into the holding's portal, and claims it. */
export async function fundWithEth(opened: Opened, featureId: string, amount: bigint) {
  const { session } = opened
  const bridge: OxideBridge = spotHolding(opened, featureId).held
  const token = bridge.underlying as Address
  const { executor: feature } = multiStepFeature(opened.deployment)
  if (!feature) throw new WalletError("holding.noRoute", "the deployment has no multi_step feature")
  await assertWrapsNative(session.l1, feature, token)
  const account = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
  const wallet = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })
  await session.l1.waitForTransactionReceipt({
    hash: await wallet.writeContract({
      address: token,
      abi: wethAbi,
      functionName: "deposit",
      value: amount,
    }),
  })
  const recipient = session.account.getAddress()
  const params = await depositThroughPortal({
    l1RpcUrl: L1_RPC_URL,
    node: session.node,
    token,
    portal: bridge.portal as Address,
    depositorKey: toHex(account.getHdKey().privateKey!),
    recipient: recipient as never,
    amount,
    advance: session.advance,
  })
  const service = await session.tokenService(bridge)
  await session.serial(() =>
    service.claimSweptDeposit({
      inboxIndex: BigInt(params.leafIndex),
      amount: BigInt(params.amount),
      recipient,
      sharedSecretSalt: Fr.fromString(params.messageSecret),
    }),
  )
}
