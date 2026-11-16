/**
 * Requires `pnpm sandbox:up --no-ticker` in web-wallet, including mock TEE and the real
 * oxide-relayer. No manual release/deploy calls: only the relayer can deliver the L1 payout.
 * Run: pnpm --dir packages/sdk test:paylink-relayer
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { createPublicClient, fallback, http, keccak256, toBytes, type Address } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  TokenService,
  PaylinkService,
  loadTeeSigner,
  fetchWithdrawalIds,
  planSwapOnWithdraw,
  readPlainWithdrawalFee,
  SwapOnWithdrawSimulator,
} from "../../src/index.js"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  setupTest,
  getChainTimestamp,
  waitForPaylinkDepositMined,
  advanceChain,
} from "../utils/index.js"
import { fundOxideDeposit } from "../utils/relayer/oxideDeposit.js"
import {
  setupClaimFPC,
  makeTestClaimFpcConfig,
  openRailSpec,
  fixtureRail,
  TEST_RAIL_REGISTERED,
  makeNameClaimWitness,
  nameClaimGate,
} from "../utils/claimFpc/claimFpcFixture.js"
import { liveSwapSandbox } from "../utils/relayer/liveSwapSandbox.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"
import { quoteFundedSandboxSwap } from "../utils/relayer/quoteFundedSandboxSwap.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"

describe("an account holder claims a direct paylink to L1 through the running relayer", () => {
  let live: Awaited<ReturnType<typeof liveSwapSandbox>>
  let env: Awaited<ReturnType<typeof setupTest>>
  let tokenAddress: AztecAddress
  let createAccount: () => Promise<{
    account: Awaited<ReturnType<typeof env.wallet.createObsidionAccount>>
    token: TokenService
    sponsor: ClaimSponsorContext
    paylink: PaylinkService
  }>

  beforeAll(async () => {
    live = await liveSwapSandbox()
    const { tuple, portal, client } = live
    shareStackTokenImmutables(client, tuple)
    env = await setupTest()
    const { wallet, accounts, contractService, sponsoredFeePaymentMethod } = env
    tokenAddress = AztecAddress.fromStringUnsafe(tuple.l2Token)
    await contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, tokenAddress)
    const signerClient = createPublicClient({
      chain: foundry,
      transport: fallback([http(process.env.L1_RPC_URL ?? "http://localhost:8545")]),
    }) as unknown as Parameters<typeof loadTeeSigner>[2]
    const signer = await loadTeeSigner(tuple.enclaveUrl, portal, signerClient)
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 8 })]),
    )
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    createAccount = async () => {
      const auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
      const account = await wallet.createObsidionAccount(Fr.random(), auth)
      const { witness } = await makeNameClaimWitness(
        account.getAddress(),
        toBytes(keccak256(toBytes(account.getAddress().toString()))),
        generatePrivateKey(),
      )
      const sponsor: ClaimSponsorContext = {
        fpcAddress: fixture.fpcAddress,
        fpcArtifact: fixture.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
        subscribe: { gate: nameClaimGate(witness) },
      }
      const token = await TokenService.create(wallet, account, tokenAddress, signer)
      return {
        account,
        token,
        sponsor,
        paylink: new PaylinkService(wallet, account, token, contractService, undefined, signer),
      }
    }
  }, 600_000)

  afterAll(async () => {
    await env?.wallet.stop()
  })

  /** A sponsored link of `amount` from a new account, its deposit mined. */
  async function fundedLink(amount: bigint) {
    const creator = await createAccount()
    const deposit = await fundOxideDeposit(creator.account.getAddress().toString(), amount)
    await (
      await creator.token.getTokenContract()
    ).methods.store_deposit!(
      new Fr(BigInt(deposit.leafIndex)),
      BigInt(deposit.amount),
      creator.account.getAddress(),
      Fr.fromString(deposit.messageSecret),
    ).simulate({ from: creator.account.getAddress() })
    const link = await creator.paylink.createSponsoredPaylink(
      {
        amount,
        token: tokenAddress,
        masterSecret: Fr.random(),
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt(await getChainTimestamp(env.node)) + 86400n,
          refundableUntil: 0n,
        },
      },
      creator.sponsor,
    )
    await waitForPaylinkDepositMined(env.node, link)
    return link
  }

  /** Advances the chain until `delta` reaches `expected`: nothing but the relayer pays out. */
  const relayerPays = (delta: () => Promise<bigint>, expected: bigint) =>
    expect
      .poll(
        async () => {
          await advanceChain(env.wallet, env.accounts[0]!, env.sponsoredFeePaymentMethod)
          return delta()
        },
        { timeout: 240_000, interval: 10_000 },
      )
      .toBe(expected)

  it("as ETH, which its escrow swaps", async () => {
    const { tuple, token, client, factory, balance } = live
    const ethBalance = (address: Address) => client.getBalance({ address })
    const broadcasterAddress = AztecAddress.fromStringUnsafe(tuple.l2Broadcaster!)
    const l1Recipient =
      (process.env.E2E_L1_RECIPIENT as `0x${string}` | undefined) ??
      privateKeyToAccount(generatePrivateKey()).address
    const deductions = {
      withdrawalFee: await readPlainWithdrawalFee(
        client,
        EthAddress.fromString(tuple.plainWithdrawalExecutor!),
      ),
      withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
      proverTip: 0n,
    }
    const { amount, quote } = await quoteFundedSandboxSwap(
      new SwapOnWithdrawSimulator(client, {
        swapEscrowFactoryV2: factory,
        operationExecutor: tuple.operationExecutor as `0x${string}`,
        token,
      }),
      { output: "ETH", amount: 20n * 10n ** 18n, recipient: l1Recipient, deductions },
    )
    const link = await fundedLink(amount)
    const recipient = await createAccount()
    const plan = planSwapOnWithdraw({
      swapEscrowFactoryV2: factory,
      output: "ETH",
      l1Recipient,
      recovery: { account: l1Recipient, salt: Fr.random() },
      nonce: Fr.random().toString() as `0x${string}`,
      amount,
      ...deductions,
      relayerTip: quote.relayerTip,
    })
    expect(quote.amountOut).toBeGreaterThan(0n)
    const before = await ethBalance(l1Recipient)
    const sent = await recipient.paylink.claimSponsoredPaylinkToL1(
      link,
      EthAddress.fromString(plan.escrow),
      {
        proverTip: deductions.proverTip,
        withdrawal: { tuple, l1: client, swap: plan },
      },
      recipient.sponsor,
    )
    expect(
      await fetchWithdrawalIds(env.node, TxHash.fromString(sent.txHash), tokenAddress),
    ).toHaveLength(1)
    const effect = await env.node.getTxEffect(TxHash.fromString(sent.txHash))
    expect(
      effect!.data.publicLogs.some((log) => log.contractAddress.equals(broadcasterAddress)),
    ).toBe(true)
    await relayerPays(async () => (await ethBalance(l1Recipient)) - before, quote.amountOut)
    expect(await balance(token, plan.escrow)).toBe(0n)
    expect(await recipient.paylink.isPaylinkClaimed(link)).toBe(true)
  }, 600_000)

  it("as DAI, through the stablecoin withdrawal executor", async () => {
    const { tuple, token, client, balance } = live
    const executor = tuple.stablecoinWithdrawalExecutor as Address | undefined
    if (!executor || !tuple.stablecoinWithdrawalSubsidy) {
      throw new Error("Sandbox manifest has no stablecoin withdrawal executor; wipe and redeploy")
    }
    const amount = 20n * 10n ** 18n
    const fee = await readPlainWithdrawalFee(client, EthAddress.fromString(executor))
    const link = await fundedLink(amount)
    const recipient = await createAccount()
    const l1Recipient = privateKeyToAccount(generatePrivateKey()).address
    const before = await balance(token, l1Recipient)
    await recipient.paylink.claimSponsoredPaylinkToL1(
      link,
      EthAddress.fromString(l1Recipient),
      {
        proverTip: 0n,
        withdrawal: { tuple, l1: client, stablecoin: { route: "DAI" } },
      },
      recipient.sponsor,
    )
    await relayerPays(
      async () => (await balance(token, l1Recipient)) - before,
      amount - fee - WITHDRAW_RELAYER_TIP,
    )
    expect(await recipient.paylink.isPaylinkClaimed(link)).toBe(true)
  }, 600_000)
})
