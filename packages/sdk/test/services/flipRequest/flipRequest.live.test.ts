/**
 * Double or nothing on a payment request, end to end on the local sandbox against live api.drand.sh.
 * Run by hand on a clock-aligned sandbox:
 *   ETHEREUM_SLOT_DURATION=1 AZTEC_SLOT_DURATION=12 pnpm sandbox:up --no-ticker
 *   cd packages/sdk && pnpm test:sandbox test/services/flipRequest/flipRequest.live.test.ts
 *
 * Covers the whole journey: an unopened request refuses to flip,
 * the requester opens it, the payer escrows twice the amount through a DoublerBet one-time account in one
 * ClaimFPC-sponsored TEE batch, a second flip is refused, a fresh PXE reads the pending flip from the link alone,
 * the real drand evmnet round settles it, and the winner's balance moves by twice the request.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256, toBytes } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
  type ClaimFpcRailPolicy,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ClaimSponsorContext } from "../../../src/services/claimFpc/claimSponsor.js"
import type { DoublerDeps } from "../../../src/services/doubler/doublerClient.js"
import {
  DRAND_EVMNET_GENESIS,
  roundPublishedAt,
} from "../../../src/services/doubler/doublerGame.js"
import {
  createFlipRequestClient,
  flipRequestClassId,
  openFlipRequest,
  type FlipRequestLink,
} from "../../../src/services/flipRequest/index.js"
import { TIMEOUT } from "../../utils/index.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../../utils/claimFpc/claimFpcFixture.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"

const AMOUNT = 20n * 10n ** 18n

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("flip request (e2e)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let fpc: ClaimFPCFixture
  let openRail: ClaimFpcRailPolicy
  let requester: ObsidionAccount
  let payer: ObsidionAccount
  const requesterMasterSecret = Fr.random()
  const payerMasterSecret = Fr.random()

  const sponsor = (): ClaimSponsorContext => ({
    fpcAddress: fpc.fpcAddress,
    fpcArtifact: fpc.fpcArtifact,
    railId: openRail.railId,
    gate: openRail.gate,
    policy: openRail.policy,
  })

  const depsOf = (account: ObsidionAccount, masterSecret: Fr): DoublerDeps => ({
    wallet: sandbox.wallet,
    contractService: sandbox.contractService,
    account,
    masterSecret,
    sponsor: sponsor(),
    teeSigner: sandbox.teeSigner,
  })

  async function subscribeAccount(label: string): Promise<ObsidionAccount> {
    const { wallet } = sandbox
    const provider = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    const account = await wallet.createObsidionAccount(Fr.random(), provider)
    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const accountContract = Contract.at(account.getAddress(), accountArtifact, wallet)
    const accountWitness = await classWitnessFor(await account.getContractInstance())
    const nameHash = toBytes(keccak256(toBytes(label)))
    const { witness } = await makeNameClaimWitness(
      account.getAddress(),
      nameHash,
      generatePrivateKey(),
    )
    const authorizeCall = (
      await accountContract.methods.authorize_intents!(padIntentHashes([])).request()
    ).calls[0]!
    await wallet.sendTx(
      await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: openRail.railId,
        policy: openRail.policy,
        user: account.getAddress(),
        innerCalls: [authorizeCall],
        classWitnesses: [accountWitness],
        combinedAuthWitness: await provider.createAuthWit(
          await computeIntentsOnlyAuthWitHash(
            account.getAddress(),
            { chainId: account.getChainId(), version: account.getVersion() },
            [],
          ),
        ),
        gate: nameClaimGate(witness),
      }),
      {
        from: NO_FROM,
        sendMessagesAs: account.getAddress(),
        additionalScopes: [account.getAddress()],
        fee: claimFpcSponsoredFee(openRail.policy, []),
      },
    )
    return account
  }

  async function balanceOf(account: ObsidionAccount): Promise<bigint> {
    const { result } = await sandbox.tokenContract.methods.balance_of!(
      account.getAddress(),
    ).simulate({ from: account.getAddress() })
    return BigInt(result as bigint)
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    fpc = await setupClaimFPC(
      sandbox.wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 16 })]),
    )
    openRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    requester = await subscribeAccount(`flip-req-${Date.now()}`)
    payer = await subscribeAccount(`flip-pay-${Date.now()}`)
    await sandbox.fundPrivateBalance({ amount: AMOUNT * 4n, recipient: payer.getAddress() })
  }, TIMEOUT * 3)

  it(
    "opens a flip request, escrows twice the amount, settles with drand, and pays the winner",
    async () => {
      const link: FlipRequestLink = {
        requestId: Fr.random(),
        requester: requester.getAddress(),
        token: sandbox.tokenContract.address,
        amount: AMOUNT,
        classId: await flipRequestClassId(),
      }
      const readDeps = { wallet: sandbox.wallet, contractService: sandbox.contractService }
      const payerClient = await createFlipRequestClient(readDeps, link, async () =>
        depsOf(payer, payerMasterSecret),
      )

      // Before the requester opts in, the flip is unopened and refuses a play.
      expect(await payerClient.state()).toEqual({ status: "unopened", stake: 0n, mine: false })
      await expect(payerClient.flip()).rejects.toMatchObject({ code: "flipRequest.notOptedIn" })

      // Requester opts in by opening the request's flip.
      const opened = await openFlipRequest(depsOf(requester, requesterMasterSecret), link)
      expect(opened.address.equals(payerClient.address)).toBe(true)
      expect(opened.txHash).toMatch(/^0x/)
      expect(await payerClient.state()).toEqual({ status: "open", stake: 0n, mine: false })

      const requesterBefore = await balanceOf(requester)
      const payerBefore = await balanceOf(payer)

      // Payer escrows 2x from a fresh DoublerBet one-time account in one sponsored TEE batch.
      await payerClient.prepare()
      const flipped = await payerClient.flip()
      expect(flipped.txHash).toMatch(/^0x/)
      expect(await balanceOf(payer)).toBe(payerBefore - AMOUNT * 2n)

      // A second flip on a pending request is refused.
      await expect(payerClient.flip()).rejects.toMatchObject({ code: "flipRequest.alreadyFlipped" })

      // Both the payer and a fresh PXE holding only the request link see the pending flip.
      const pending = await payerClient.state()
      expect(pending.status).toBe("pending")
      expect(pending.stake).toBe(AMOUNT * 2n)
      expect(pending.mine).toBe(true)
      expect(pending.targetRound).toBeDefined()

      const visitorWallet = await ObsidionWalletTest.create(
        sandbox.node,
        { dataDirectory: `pxe-flip-visitor-${Date.now()}` },
        undefined,
        { contractService: () => sandbox.contractService },
      )
      const visitorClient = await createFlipRequestClient(
        { wallet: visitorWallet, contractService: sandbox.contractService },
        link,
      )
      const visitorPending = await visitorClient.state()
      expect(visitorPending.status).toBe("pending")
      expect(visitorPending.stake).toBe(AMOUNT * 2n)
      expect(visitorPending.mine).toBe(false)
      expect(visitorPending.targetRound).toBe(pending.targetRound)

      // Wait until drand evmnet publishes the target round, then settle on chain.
      const publishedAtMs =
        Number(roundPublishedAt(DRAND_EVMNET_GENESIS, pending.targetRound!)) * 1000
      const waitMs = publishedAtMs - Date.now() + 2_000
      if (waitMs > 420_000) {
        throw new Error(
          `Anvil clock is ${Math.round(waitMs / 1000)}s ahead of real drand evmnet (targetRound=${
            pending.targetRound
          }); start anvil without the block ticker or behind wall clock`,
        )
      }
      if (waitMs > 0) await sleep(waitMs)

      const settlerClient = await createFlipRequestClient(readDeps, link, async () =>
        depsOf(payer, payerMasterSecret),
      )
      const settled = await settlerClient.settle()
      expect(settled.stake).toBe(AMOUNT * 2n)

      const finalState = await payerClient.state()
      expect(finalState.status).toBe(settled.heads ? "heads" : "tails")
      expect(finalState.stake).toBe(AMOUNT * 2n)
      const [requesterAfter, payerAfter] = await Promise.all([
        balanceOf(requester),
        balanceOf(payer),
      ])
      if (settled.heads) {
        expect(requesterAfter).toBe(requesterBefore + AMOUNT * 2n)
        expect(payerAfter).toBe(payerBefore - AMOUNT * 2n)
      } else {
        expect(requesterAfter).toBe(requesterBefore)
        expect(payerAfter).toBe(payerBefore)
      }

      // Neither a second flip nor a second settle is allowed once settled.
      await expect(payerClient.flip()).rejects.toMatchObject({ code: "flipRequest.alreadyFlipped" })
      await expect(payerClient.settle()).rejects.toMatchObject({
        code: "flipRequest.noFlipPending",
      })
    },
    TIMEOUT * 3,
  )
})
