/**
 * A bridge-out's memo is what a rescan rebuilds an Across escrow from, so the args the wallet
 * derives from it must be the ones oxide's builder committed the escrow to.
 */
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { buildAcrossBridgeOnWithdraw } from "@obsidion/app-client/withdraw_escrows/across_bridge.js"
import { getAddress, type Address, type Hex } from "viem"
import { acrossBridgeRoute } from "../../../src/oxide/escrow/acrossBridgeOnWithdraw.js"
import { memoDerivesEscrow } from "../../../src/services/withdrawal/withdrawalMemo.js"

type Broadcaster = Parameters<typeof buildAcrossBridgeOnWithdraw>[0]["broadcaster"]

const address = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
const eth = (byte: string) => EthAddress.fromString(address(byte))
/** Builds every broadcast call as an empty interaction. */
const broadcaster = { methods: new Proxy({}, { get: () => () => ({}) }) } as Broadcaster

describe("an Across escrow's memo", () => {
  it.each([
    ["USDC", 8453],
    ["USDT", 56],
  ] as const)("derives the %s escrow on chain %i that oxide builds", (token, chainId) => {
    const route = acrossBridgeRoute(token, chainId)
    if (!route) throw new Error(`no ${token} route to ${chainId}`)
    const nonce = `0x${"77".repeat(32)}` as Hex
    const terms = { acrossFee: 500_000n, relayerTip: 2n * 10n ** 18n }
    const built = buildAcrossBridgeOnWithdraw({
      broadcaster,
      dai: eth("da"),
      from: AztecAddress.fromBigIntUnsafe(20n),
      plainWithdrawalExecutor: { address: eth("e0"), fee: 10n ** 17n },
      amount: 100n * 10n ** 18n,
      withdrawalRelayerTip: 10n ** 17n,
      proverTip: 0n,
      recoveryAccount: eth("5a"),
      portal: eth("0c"),
      nonce,
      recoverySalt: new Fr(9n),
      acrossBridgeEscrowFactory: eth("fa"),
      route,
      recipient: eth("b0"),
      ...terms,
    })
    const memo = {
      bridge: {
        provider: "across" as const,
        chainId,
        token,
        recipient: address("b0"),
        factory: address("fa"),
        fee: terms.acrossFee,
        minReceived: 97_000_000n,
        recoveryCommitment: built.escrowArgs.recoveryCommitment as Hex,
        relayerTip: terms.relayerTip,
        nonce,
      },
    }
    expect(memoDerivesEscrow(memo, built.escrow.toString() as Address)).toBe(true)
  })
})
