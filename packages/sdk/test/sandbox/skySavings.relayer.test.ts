/**
 * Requires `pnpm sandbox:up --no-ticker`, which deploys Sky savings as the second bridge of the DAI deployment, with
 * the mock TEE and the real oxide-relayer. Each move is one burn into a Sky escrow; only the relayer releases it and
 * runs the escrow, whose deposit the account then claims at the other bridge.
 * Run: pnpm --dir packages/sdk test:paylink-relayer test/sandbox/skySavings.relayer.test.ts
 */
import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import {
  createPublicClient,
  erc4626Abi,
  fallback,
  http,
  keccak256,
  toBytes,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { buildSkyEscrowWithdrawal } from "@oxide/experiments/sky/withdraw_escrow.js"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  BroadcasterContract,
  EcdsaK256AlphaAuthProvider,
  TokenService,
  getBroadcasterArtifact,
  hasClaimFpcSubscription,
  loadTeeSigner,
  quoteSkyEscrowTip,
  quoteSkyReleaseTip,
  readExecutorSubsidy,
  readPlainWithdrawalFee,
} from "../../src/index.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"
import { advanceChain, setupTest, waitForBridgeMessage } from "../utils/index.js"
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
import { liveSkySandbox } from "../utils/relayer/liveSkySandbox.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"

const FUNDED = 20n * 10n ** 18n

it("moves DAI into Sky savings and back through the running relayer", async () => {
  const { dai, sky, factory, skyExecutor, sUsds, client, balance } = await liveSkySandbox()
  shareStackTokenImmutables(client, dai, sky)
  const { wallet, node, accounts, sponsoredFeePaymentMethod } = await setupTest()
  try {
    const signerClient = createPublicClient({
      chain: foundry,
      transport: fallback([http(process.env.L1_RPC_URL ?? "http://localhost:8545")]),
    }) as unknown as Parameters<typeof loadTeeSigner>[2]
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 4 })]),
    )
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const account = await wallet.createObsidionAccount(
      Fr.random(),
      new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
    )
    const { witness } = await makeNameClaimWitness(
      account.getAddress(),
      toBytes(keccak256(toBytes(account.getAddress().toString()))),
      generatePrivateKey(),
    )
    // The first sponsored burn subscribes the account; later ones ride the subscription.
    const sponsor = async (): Promise<ClaimSponsorContext> => {
      const base = {
        fpcAddress: fixture.fpcAddress,
        fpcArtifact: fixture.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
      }
      const subscribed = await hasClaimFpcSubscription(
        wallet,
        fixture.fpcAddress,
        fixture.fpcArtifact,
        account.getAddress(),
        rail.railId,
      )
      return subscribed ? base : { ...base, subscribe: { gate: nameClaimGate(witness) } }
    }
    const tokenService = async (tuple: typeof dai) =>
      TokenService.create(
        wallet,
        account,
        AztecAddress.fromStringUnsafe(tuple.l2Token),
        await loadTeeSigner(tuple.enclaveUrl, tuple.portal as Hex, signerClient),
      )
    const main = await tokenService(dai)
    const savings = await tokenService(sky)
    // Main's relayer runs every Sky escrow: it watches the DAI each escrow waits for.
    const runner = BroadcasterContract.at(
      AztecAddress.fromStringUnsafe(dai.l2Broadcaster!),
      await getBroadcasterArtifact(),
      wallet,
    )
    const recoveryAccount = EthAddress.fromString(privateKeyToAccount(generatePrivateKey()).address)

    const funded = await fundOxideDeposit(account.getAddress().toString(), FUNDED)
    await main.claimSweptDeposit({
      inboxIndex: BigInt(funded.leafIndex),
      amount: BigInt(funded.amount),
      recipient: account.getAddress(),
      sharedSecretSalt: Fr.fromString(funded.messageSecret),
    })

    /** Burns `amount` into a Sky escrow and claims the deposit its run makes; returns what was deposited. */
    const move = async (route: SkyRoute, amount: bigint) => {
      const staking = route === SkyRoute.Stake
      const [source, destination] = staking ? [dai, sky] : [sky, dai]
      // A stake releases through main's plain executor; an unstake through the Sky executor, which
      // charges no fee. Each release claims its executor's own subsidy.
      const executor = staking ? (dai.plainWithdrawalExecutor as Address) : skyExecutor
      const subsidy = await readExecutorSubsidy(client as never, executor)
      const { relayerTip: releaseTip } = await quoteSkyReleaseTip(client as never, subsidy, route)
      const released = staking
        ? amount
        : await client.readContract({
            address: sUsds,
            abi: erc4626Abi,
            functionName: "convertToAssets",
            args: [amount],
          })
      const withdrawalFee = staking
        ? await readPlainWithdrawalFee(client, EthAddress.fromString(executor))
        : 0n
      const escrowFunding = released - withdrawalFee - releaseTip
      const { relayerTip } = await quoteSkyEscrowTip(
        client as never,
        {
          skyEscrowFactory: factory,
          operationExecutor: dai.operationExecutor as Address,
          dai: dai.token as Address,
          withdrawalSubsidy: subsidy,
        },
        { route, escrowFunding, sender: factory },
      )
      const secret = Fr.random()
      const built = buildSkyEscrowWithdrawal({
        broadcaster: runner,
        skyEscrowFactory: EthAddress.fromString(factory),
        dai: EthAddress.fromString(dai.token),
        from: account.getAddress(),
        withdrawalExecutor: { address: EthAddress.fromString(executor), fee: withdrawalFee },
        amount,
        withdrawalRelayerTip: releaseTip,
        proverTip: 0n,
        portal: EthAddress.fromString(source.portal),
        route,
        recipientCommitment: (
          await computeRecipientCommitment(secret, account.getAddress())
        ).toString() as Hex,
        recoveryAccount,
        relayerTip,
      })
      if (built.operation.kind !== "withdraw") throw new Error("the Sky escrow built no withdrawal")
      const fromBlock = await client.getBlockNumber()
      await (staking ? main : savings).exitToL1PrivateSponsored(
        built.escrow,
        amount.toString(),
        await sponsor(),
        {
          userAccount: account,
          useRawAmount: true,
          proverTip: 0n,
          withdrawal: {
            tuple: source,
            l1: client,
            escrow: {
              escrow: built.escrow,
              userPayload: built.operation.userPayload,
              l1Operation: built.l1Operation,
              broadcaster: dai.l2Broadcaster!,
              sky: { ...built.escrowArgs, factory },
              executor,
              withdrawalFee,
            },
          },
        },
      )
      const deposit = await vi.waitFor(
        async () => {
          await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
          const [log] = await client.getContractEvents({
            address: destination.portal as Address,
            abi: OxidePortalAbi,
            eventName: "Deposit",
            args: { recipientCommitment: built.escrowArgs.recipientCommitment },
            fromBlock,
          })
          if (!log) throw new Error(`escrow ${built.escrow} has not deposited yet`)
          return { ...log.args, blockNumber: log.blockNumber }
        },
        { timeout: 360_000, interval: 10_000 },
      )
      expect(await balance(dai.token as Address, built.escrow.toString() as Address)).toBe(0n)
      await waitForBridgeMessage(node, Fr.fromHexString(deposit.key!))
      await (staking ? savings : main).claimSweptDeposit({
        inboxIndex: deposit.index!,
        amount: deposit.amount!,
        recipient: account.getAddress(),
        sharedSecretSalt: secret,
      })
      return {
        deposited: deposit.amount!,
        staked: escrowFunding - relayerTip,
        depositBlock: deposit.blockNumber,
      }
    }

    const mainBefore = await main.getBalance()
    const stake = await move(SkyRoute.Stake, FUNDED)
    // sUSDS accrues by the second, so its price is read where the escrow deposited.
    expect(stake.deposited).toBe(
      await client.readContract({
        address: sUsds,
        abi: erc4626Abi,
        functionName: "convertToShares",
        args: [stake.staked],
        blockNumber: stake.depositBlock,
      }),
    )
    expect(await savings.getBalance()).toBe(stake.deposited)
    expect(await main.getBalance()).toBe(mainBefore - FUNDED)

    const back = await move(SkyRoute.Unstake, stake.deposited)
    expect(back.deposited).toBeGreaterThan(0n)
    expect(await savings.getBalance()).toBe(0n)
    expect(await main.getBalance()).toBe(mainBefore - FUNDED + back.deposited)
  } finally {
    await wallet.stop()
  }
}, 1_200_000)
