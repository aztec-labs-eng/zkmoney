/**
 * A direct DAI withdrawal over the network's maximum, in one transaction of several messages, through
 * the running relayer: it releases each, and the recipient holds what the settlement the sender was
 * given leaves. Needs `pnpm sandbox:up`.
 */
import { expect, it } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { StablecoinWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { decodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { keccak256, toBytes, type Address } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { EcdsaK256AlphaAuthProvider, TokenService, loadTeeSigner } from "../../src/index.js"
import { readWithdrawalExecutor } from "../../src/oxide/withdrawal/withdrawalExecutor.js"
import { L1WithdrawalFinalizationReader } from "../../src/oxide/withdrawal/withdrawalFinalization.js"
import {
  isWholeBurn,
  type WithdrawalIdentity,
} from "../../src/oxide/withdrawal/withdrawalIdentity.js"
import { createWithdrawEventSource } from "../../src/services/withdrawal/withdrawEventSource.js"
import {
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../utils/claimFpc/claimFpcFixture.js"
import { additionalWallet, advanceChain, setupTest } from "../utils/index.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"
import { liveSwapSandbox } from "../utils/relayer/liveSwapSandbox.js"
import { fundOxideDeposit } from "../utils/relayer/oxideDeposit.js"

/** What names a message on both chains, in an order that does not depend on the message's place. */
const named = (messages: readonly WithdrawalIdentity[]) =>
  messages
    .map(({ withdrawalId, messageHash, amount, finalizationRequest }) => ({
      withdrawalId,
      messageHash,
      amount,
      finalizationRequest,
    }))
    .sort((a, b) => a.withdrawalId.localeCompare(b.withdrawalId))

it("releases every message of a withdrawal, equal and untipped ones included", async () => {
  const { tuple, portal, token, client, balance } = await liveSwapSandbox()
  shareStackTokenImmutables(client, tuple)
  const { wallet, node, accounts, contractService, sponsoredFeePaymentMethod } = await setupTest()
  const fresh = await additionalWallet({ node, contractService }, `pxe-fresh-${Date.now()}`)
  try {
    const l1 = client as unknown as Parameters<typeof loadTeeSigner>[2]
    const signer = await loadTeeSigner(tuple.enclaveUrl, portal, l1)
    const l2Token = AztecAddress.fromStringUnsafe(tuple.l2Token)
    const [secret, auth] = [Fr.random(), new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())]
    const account = await wallet.createObsidionAccount(secret, auth)
    const service = await TokenService.create(wallet, account, l2Token, signer)
    const withdrawal = { tuple, l1: client, stablecoin: { route: "DAI" as const } }

    const settlement = await service.withdrawalSettlement(withdrawal)
    const executor = tuple.stablecoinWithdrawalExecutor as Address
    expect(settlement.executor.fee).toBe(
      await client.readContract({
        address: executor,
        abi: StablecoinWithdrawalExecutorAbi,
        functionName: "FEE",
      }),
    )
    const fees = settlement.executor.fee + settlement.relayerTip
    const l1Portal = new OxidePortalContract(
      client as unknown as ConstructorParameters<typeof OxidePortalContract>[0],
      portal,
    )
    // A total over the most one message may carry.
    const cap = await l1Portal.getTxAmountCap()
    const messages = [
      { amount: cap, proverTip: fees },
      { amount: cap, proverTip: 0n },
      { amount: cap / 3n, proverTip: 1n },
    ]
    const total = messages.reduce((sum, { amount }) => sum + amount, 0n)
    const proverTips = messages.reduce((sum, { proverTip }) => sum + proverTip, 0n)

    for (const { amount } of messages) {
      const deposit = await fundOxideDeposit(account.getAddress().toString(), amount)
      await service.claimSweptDeposit({
        inboxIndex: BigInt(deposit.leafIndex),
        amount: BigInt(deposit.amount),
        recipient: account.getAddress(),
        sharedSecretSalt: Fr.fromString(deposit.messageSecret),
      })
    }
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 4 })]),
    )
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const { witness } = await makeNameClaimWitness(
      account.getAddress(),
      toBytes(keccak256(toBytes(account.getAddress().toString()))),
      generatePrivateKey(),
    )

    const recipient = privateKeyToAccount(generatePrivateKey()).address
    const fromBlock = await node.getBlockNumber()
    let reported: WithdrawalIdentity[] = []
    const { txHash } = await service.exitMessagesToL1Sponsored(
      EthAddress.fromString(recipient),
      messages,
      {
        fpcAddress: fixture.fpcAddress,
        fpcArtifact: fixture.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
        subscribe: { gate: nameClaimGate(witness) },
      },
      {
        settlement,
        userAccount: account,
        onTxHash: async (_hash, tx) => void (reported = tx.withdrawals ?? []),
      },
    )
    // In the order they were planned: the equal amounts differ in their prover tips.
    const requested = reported.map(({ finalizationRequest }) =>
      decodeFinalizationData(Buffer.from(finalizationRequest.slice(2), "hex")),
    )
    expect(requested.map(({ amount, proverTip }) => ({ amount, proverTip }))).toEqual(messages)
    expect(reported.map(({ amount }) => amount)).toEqual(messages.map(({ amount }) => amount))
    expect(await service.getBalance()).toBe(0n)

    // Only the relayer releases: nothing here calls the portal.
    const ids = reported.map(({ withdrawalId }) => withdrawalId)
    const releases = new L1WithdrawalFinalizationReader(client, { portal })
    await expect
      .poll(
        async () => {
          await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
          return Promise.all(ids.map((id) => releases.isSpent(id)))
        },
        { timeout: 480_000, interval: 10_000 },
      )
      .toEqual(messages.map(() => true))
    expect(await balance(token, recipient)).toBe(
      total - BigInt(messages.length) * fees - proverTips,
    )

    // A device that holds only the account's keys finds the same messages, and knows it has them all.
    const restored = await fresh.createObsidionAccount(secret, auth)
    await (await TokenService.create(fresh, restored, l2Token, signer)).getTokenContract()
    const source = createWithdrawEventSource({
      wallet: fresh,
      portal: await l1Portal.getPortalDomain(),
      accountAddress: restored.getAddress().toString(),
      readExecutor: (address) => readWithdrawalExecutor(client, address, "plain"),
    })
    const scan = await source.scanWithdrawals(fromBlock, (await source.headBlock()) + 1)
    expect(scan.unread).toEqual([])
    expect(named(scan.withdrawals)).toEqual(named(reported))
    expect(isWholeBurn(scan.withdrawals, scan.attested.get(txHash)!)).toBe(true)
  } finally {
    await fresh.stop()
    await wallet.stop()
  }
}, 600_000)
