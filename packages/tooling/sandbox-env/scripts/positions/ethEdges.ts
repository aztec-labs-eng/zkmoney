// A token position's native-ETH edges on the fork: ETH in, wrapped and deposited into the WETH
// portal; WETH out of the portal, unwrapped to an L1 address.
import { Fr } from "@aztec-labs/aztec.js/fields"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { multiStepFeature, positionFeatures } from "@obsidion/core/oxide"
import type { OxideBridge, PositionFeature } from "@obsidion/core/oxide"
import {
  assertWrapsNative,
  buildSend,
  nextOperationId,
  quoteSend,
  readVaultRouteDeployment,
} from "@obsidion/sdk"
import { depositThroughPortal } from "@obsidion/sdk/test"
import {
  bytesToHex,
  createWalletClient,
  formatUnits,
  http,
  parseAbi,
  toHex,
  type Address,
} from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { L1_RPC_URL } from "./account.js"
import { ethUsdFeed, type Opened } from "./session.js"

const WAIT_MS = 300_000
const POLL_MS = 3_000

const wethAbi = parseAbi(["function deposit() payable"])

function tokenPosition(opened: Opened, featureId: string): PositionFeature {
  const position = positionFeatures(opened.deployment).positions.find((p) => p.id === featureId)
  if (position?.kind !== "token") throw new Error(`${featureId} is no token position`)
  return position
}

/** Wraps `amount` of a dev account's ETH, deposits it into the position's portal, and claims it. */
export async function fundWithEth(opened: Opened, featureId: string, amount: bigint) {
  const { session } = opened
  const bridge: OxideBridge = tokenPosition(opened, featureId).position
  const token = bridge.underlying as Address
  const { executor: feature } = multiStepFeature(opened.deployment)
  if (!feature) throw new Error("the deployment has no multi_step feature")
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

/** Burns `amount` of the position and waits until `to` holds it as ETH, less the relayer tip. */
export async function withdrawAsEth(
  opened: Opened,
  featureId: string,
  amount: bigint,
  to: Address,
  unit: { symbol: string; decimals: number },
  log: (line: string) => void,
) {
  const shown = (value: bigint) => `${formatUnits(value, unit.decimals)} ${unit.symbol}`
  const { session, account } = opened
  const position = tokenPosition(opened, featureId)
  const { executor: feature } = multiStepFeature(opened.deployment)
  if (!feature) throw new Error("the deployment has no multi_step feature")
  const chainId = BigInt(await session.l1.getChainId())
  const deployment = await readVaultRouteDeployment(session.l1, {
    chainId,
    executor: feature,
    position,
  })
  const eth = { feed: await ethUsdFeed(session, opened.main) }
  const target = { position, native: true }
  const { relayerTip } = await quoteSend(session.l1, deployment, feature, {
    source: position,
    target,
    amount,
    recipient: to,
    eth,
  })
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const salts = account.salts(nonce)
  const move = buildSend(
    deployment,
    feature,
    { target, recipient: to, minOut: 0n },
    {
      from: account.address,
      amount,
      proverTip: 0n,
      relayerTip,
      recovery: { salt: salts.recovery, account: account.recoveryAccount },
      nonce,
    },
  )
  log(`withdraw ${shown(amount)} to ${to} on L1`)
  log(`  relayer tip   ${shown(relayerTip)}`)
  log(`  route         ${move.calls.map((c) => c.call).join(" -> ")} -> ${to}`)
  const before = await session.l1.getBalance({ address: to })
  const burned = await account.burn(
    {
      operationId: nextOperationId("withdraw"),
      source: position.position,
      amount,
      multiStep: { feature, operation: move.operation },
    },
    async () => {},
  )
  log(`  L2 burn       ${burned.txHash} (block ${burned.blockNumber})`)
  const deadline = Date.now() + WAIT_MS
  while (Date.now() < deadline) {
    const now = await session.l1.getBalance({ address: to })
    if (now > before) {
      log(`  received      ${formatUnits(now - before, 18)} ETH at ${to}`)
      return
    }
    await session.advance()
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  throw new Error(`${to} received no ETH within ${WAIT_MS / 1000}s`)
}
