/**
 * Requires `pnpm sandbox:up --no-ticker` with a vault position and the `multi_step` feature, the mock TEE and the
 * real oxide-relayer. Each move is one burn to the `MultiStepExecutor`; the relayer releases it, and the route
 * deposits into the other bridge's portal, where the account claims it.
 * Run: pnpm --dir packages/sdk test:paylink-relayer test/sandbox/vaultMoves.relayer.test.ts
 */
import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  createPublicClient,
  fallback,
  http,
  keccak256,
  toBytes,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  EcdsaK256AlphaAuthProvider,
  TokenService,
  buildVaultMove,
  hasClaimFpcSubscription,
  loadTeeSigner,
  quoteVaultMove,
  readExecutorSubsidy,
  type VaultMoveDirection,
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
import { liveVaultSandbox, sandboxVaultPositions } from "../utils/relayer/liveVaultSandbox.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"

const FUNDED = 20n * 10n ** 18n

const { positions } = await sandboxVaultPositions()

it.each(positions.map((p) => p.id))(
  "moves DAI into %s and back through the running relayer",
  async (featureId) => {
    const {
      main: mainTuple,
      position: positionTuple,
      feature,
      route,
      conversion,
      client,
      balance,
    } = await liveVaultSandbox(featureId)
    shareStackTokenImmutables(client, mainTuple, positionTuple)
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
      const tokenService = async (tuple: typeof mainTuple) =>
        TokenService.create(
          wallet,
          account,
          AztecAddress.fromStringUnsafe(tuple.l2Token),
          await loadTeeSigner(tuple.enclaveUrl, tuple.portal as Hex, signerClient),
        )
      const main = await tokenService(mainTuple)
      const position = await tokenService(positionTuple)
      const recoveryAccount = privateKeyToAccount(generatePrivateKey()).address
      // The sandbox's ETH/USD feed: the one its withdrawal subsidies price with.
      const feed = await client.readContract({
        address: await readExecutorSubsidy(
          client as never,
          mainTuple.plainWithdrawalExecutor as Address,
        ),
        abi: PlainWithdrawalSubsidyAbi,
        functionName: "PRICE_FEED",
      })

      const funded = await fundOxideDeposit(account.getAddress().toString(), FUNDED)
      await main.claimSweptDeposit({
        inboxIndex: BigInt(funded.leafIndex),
        amount: BigInt(funded.amount),
        recipient: account.getAddress(),
        sharedSecretSalt: Fr.fromString(funded.messageSecret),
      })

      /** Burns `amount` into the route and claims the deposit it makes; returns the quote and what was deposited. */
      const move = async (direction: VaultMoveDirection, amount: bigint) => {
        const moving = direction === "in"
        const [sourceTuple, destination] = moving
          ? [mainTuple, positionTuple]
          : [positionTuple, mainTuple]
        const quoted = await quoteVaultMove(client as never, route, conversion, {
          direction,
          amount,
          eth: { feed },
        })
        const secret = Fr.random()
        const recipientCommitment = (
          await computeRecipientCommitment(secret, account.getAddress())
        ).toString() as Hex
        const built = buildVaultMove(route, conversion, {
          direction,
          minOut: quoted.minOut,
          conversionMinOut: quoted.conversionMinOut,
          recipientCommitment,
          from: account.getAddress(),
          amount,
          proverTip: 0n,
          relayerTip: quoted.relayerTip,
          recovery: { salt: Fr.random(), account: recoveryAccount },
          nonce: Fr.random().toString() as Hex,
        })
        const fromBlock = await client.getBlockNumber()
        await (moving ? main : position).exitToL1PrivateSponsored(
          EthAddress.fromString(route.executor),
          amount.toString(),
          await sponsor(),
          {
            userAccount: account,
            useRawAmount: true,
            proverTip: 0n,
            withdrawal: {
              tuple: sourceTuple,
              l1: client,
              multiStep: { feature, operation: built.operation },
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
              args: { recipientCommitment },
              fromBlock,
            })
            if (!log) throw new Error(`the ${direction} route has not deposited yet`)
            return log
          },
          { timeout: 360_000, interval: 10_000 },
        )
        const release = await client.getTransactionReceipt({ hash: deposit.transactionHash })
        console.log(
          `vault move ${direction}: release gas ${release.gasUsed}, quoted ${quoted.gasUsed} ` +
            `(route ${quoted.routeGas}), tip ${quoted.relayerTip}`,
        )
        expect(await balance(sourceTuple.token as Address, route.executor)).toBe(0n)
        await waitForBridgeMessage(node, Fr.fromHexString(deposit.args.key!))
        await (moving ? position : main).claimSweptDeposit({
          inboxIndex: deposit.args.index!,
          amount: deposit.args.amount!,
          recipient: account.getAddress(),
          sharedSecretSalt: secret,
        })
        return { quoted, deposited: deposit.args.amount! }
      }

      const mainBefore = await main.getBalance()
      const moveIn = await move("in", FUNDED)
      expect(moveIn.deposited).toBeGreaterThanOrEqual(moveIn.quoted.minOut)
      expect(await position.getBalance()).toBe(moveIn.deposited)
      expect(await main.getBalance()).toBe(mainBefore - FUNDED)

      const moveOut = await move("out", moveIn.deposited)
      expect(moveOut.deposited).toBeGreaterThanOrEqual(moveOut.quoted.minOut)
      expect(await position.getBalance()).toBe(0n)
      expect(await main.getBalance()).toBe(mainBefore - FUNDED + moveOut.deposited)
    } finally {
      await wallet.stop()
    }
  },
  1_200_000,
)
