/**
 * Requires `pnpm sandbox:up --no-ticker`, including mock TEE and the real oxide-relayer. A DAI
 * claim to L1 through the stablecoin withdrawal executor is released only by the relayer, through
 * the executor's subsidy, which pays it.
 * Run: pnpm --dir packages/sdk exec vitest run -c vitest.relayer.config.ts test/sandbox/stablecoinWithdrawal.relayer.test.ts
 */
import { expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { createPublicClient, fallback, http, keccak256, toBytes, type Address } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  TokenService,
  PaylinkService,
  loadTeeSigner,
  readPlainWithdrawalFee,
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
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"

it("a DAI claim to L1 through the stablecoin executor is released and paid through its subsidy", async () => {
  const { tuple, portal, token, client, balance } = await liveSwapSandbox()
  const subsidy = tuple.stablecoinWithdrawalSubsidy as Address | undefined
  if (!tuple.stablecoinWithdrawalExecutor || !subsidy) {
    throw new Error("Sandbox manifest has no stablecoin withdrawal executor; wipe and redeploy")
  }
  shareStackTokenImmutables(client, tuple)
  const { wallet, node, accounts, contractService, sponsoredFeePaymentMethod } = await setupTest()
  try {
    const tokenAddress = AztecAddress.fromStringUnsafe(tuple.l2Token)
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
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 4 })]),
    )
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const createAccount = async () => {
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
    const creator = await createAccount()
    const recipient = await createAccount()
    const l1Recipient = privateKeyToAccount(generatePrivateKey()).address
    const amount = 20n * 10n ** 18n
    const fee = await readPlainWithdrawalFee(
      client,
      EthAddress.fromString(tuple.stablecoinWithdrawalExecutor),
    )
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
          untilClaimable: BigInt(await getChainTimestamp(node)) + 86400n,
          refundableUntil: 0n,
        },
      },
      creator.sponsor,
    )
    await waitForPaylinkDepositMined(node, link)
    const [before, subsidyBefore] = await Promise.all([
      balance(token, l1Recipient),
      balance(token, subsidy),
    ])
    await recipient.paylink.claimSponsoredPaylinkToL1(
      link,
      EthAddress.fromString(l1Recipient),
      {
        proverTip: 0n,
        withdrawal: { tuple, l1: client, stablecoin: { route: "DAI" } },
      },
      recipient.sponsor,
    )
    await expect
      .poll(
        async () => {
          await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
          return (await balance(token, l1Recipient)) - before
        },
        { timeout: 240_000, interval: 10_000 },
      )
      .toBe(amount - fee - WITHDRAW_RELAYER_TIP)
    expect(await balance(token, subsidy)).toBeLessThan(subsidyBefore)
  } finally {
    await wallet.stop()
  }
}, 600_000)
