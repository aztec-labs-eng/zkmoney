/**
 * A pot that saves, end to end on a sandbox with Sky savings, both mock TEEs and the real oxide-relayer
 * (`pnpm sandbox:up`). Each member adds DAI through a Sky stake escrow that deposits sUSDS to the pot
 * under their arrival salt; the background pass credits it to their slot; a 2-of-2 close as added
 * pays each slot out through the member's payout ticket, and each member's wallet claims the DAI.
 * Run: pnpm --dir packages/front-core test:e2e:pot-savings
 */
import { describe, expect, it, vi } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { keccak256, toBytes, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import {
  BroadcasterContract,
  ContractService,
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  PaylinkService,
  TokenService,
  derivePotSigningPubkey,
  getBroadcasterArtifact,
  hasClaimFpcSubscription,
  loadTeeSigner,
  newPotProposal,
  potEscrowNonce,
  readPortalWithdrawalState,
  signPotProposal,
  type PaylinkSponsorContext,
  type PayoutTicket,
  type PotProposal,
} from "../../../sdk/src/index.js"
import {
  advanceChain,
  getChainTimestamp,
  setupTest,
  waitForBridgeMessage,
} from "../../../sdk/test/utils/index.js"
import { fundOxideDeposit } from "../../../sdk/test/utils/relayer/oxideDeposit.js"
import {
  TEST_RAIL_REGISTERED,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
} from "../../../sdk/test/utils/claimFpc/claimFpcFixture.js"
import { liveSkySandbox } from "../../../sdk/test/utils/relayer/liveSkySandbox.js"
import {
  buildPotPayoutTicket,
  landPotPayouts,
  scanPotSavings,
  scanPotArrivals,
} from "../../src/core/services/pots/potSavings"
import { buildSavingsMove } from "../../src/core/services/savings/savingsMoveBuild"
import {
  quoteSavingsMove,
  resolveSkyFactory,
} from "../../src/core/services/savings/savingsMoveQuote"
import { SHARE } from "../../src/core/services/savings/savingsMath"
import { readSavingsPrice, readSavingsVault } from "../../src/core/services/savings/savingsPosition"

const ADDED = [200n * 10n ** 18n, 120n * 10n ** 18n]

describe("a pot that saves", () => {
  it("each add lands as sUSDS for its member, and a close credits and pays each member DAI", async () => {
    const { dai, sky, client } = await liveSkySandbox()
    const { wallet, node, accounts, sponsoredFeePaymentMethod } = await setupTest()
    const advance = () => advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
    try {
      const contractService = ContractService.getInstance()
      contractService.overrideArtifact(
        DEFAULT_CONTRACTS.paylinkSplit,
        loadContractArtifact(
          JSON.parse(
            readFileSync(
              resolve(
                __dirname,
                "../../../contracts/src/artifacts/target/paylink_split/paylink_split-PaylinkSplit.json",
              ),
              "utf-8",
            ),
          ) as NoirCompiledContract,
        ),
      )
      const deployments = { main: dai, savings: sky }
      const factory = await resolveSkyFactory(client, deployments)
      const daiL1 = EthAddress.fromString(factory.dai)
      const daiSigner = await loadTeeSigner(dai.enclaveUrl, dai.portal as Hex, client as never)
      const skySigner = await loadTeeSigner(sky.enclaveUrl, sky.portal as Hex, client as never)

      const fixture = await setupClaimFPC(
        wallet,
        accounts[0]!,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({ maxTx: 16 })]),
      )
      const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
      const base: PaylinkSponsorContext = {
        fpcAddress: fixture.fpcAddress,
        fpcArtifact: fixture.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
      }

      const member = async () => {
        const account = await wallet.createObsidionAccount(
          Fr.random(),
          new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
        )
        const { witness } = await makeNameClaimWitness(
          account.getAddress(),
          toBytes(keccak256(toBytes(account.getAddress().toString()))),
          // One Oxide identity per member: the rail subscribes each identity once.
          generatePrivateKey(),
        )
        // The first sponsored tx subscribes the account; later ones ride the subscription.
        const sponsor = async (): Promise<PaylinkSponsorContext> =>
          (await hasClaimFpcSubscription(
            wallet,
            fixture.fpcAddress,
            fixture.fpcArtifact,
            account.getAddress(),
            rail.railId,
          ))
            ? base
            : { ...base, subscribe: { gate: nameClaimGate(witness) } }
        const main = await TokenService.create(
          wallet,
          account,
          AztecAddress.fromStringUnsafe(dai.l2Token),
          daiSigner,
        )
        await TokenService.create(
          wallet,
          account,
          AztecAddress.fromStringUnsafe(sky.l2Token),
          skySigner,
        )
        const master = Fr.random()
        return {
          account,
          sponsor,
          main,
          master,
          pubkey: await derivePotSigningPubkey(master),
          recovery: privateKeyToAccount(generatePrivateKey()).address,
          paylink: new PaylinkService(wallet, account, main, contractService, undefined, daiSigner),
        }
      }
      const a = await member()
      const b = await member()

      const fund = async (m: typeof a, amount: bigint) => {
        const funded = await fundOxideDeposit(m.account.getAddress().toString(), amount)
        await m.main.claimSweptDeposit({
          inboxIndex: BigInt(funded.leafIndex),
          amount: BigInt(funded.amount),
          recipient: m.account.getAddress(),
          sharedSecretSalt: Fr.fromString(funded.messageSecret),
        })
      }
      await fund(a, ADDED[0])
      await fund(b, ADDED[1])

      const params = await a.paylink.mintSplitLink({
        members: [a.account.getAddress(), b.account.getAddress()],
        signerPubkeys: [a.pubkey, b.pubkey],
        threshold: 2,
        token: AztecAddress.fromStringUnsafe(sky.l2Token),
        arrivalPortal: EthAddress.fromString(sky.portal),
        masterSecret: Fr.random(),
      })
      const { pot, commitments, salts } = await a.paylink.splitArrivalCommitments(params)

      const broadcaster = BroadcasterContract.at(
        AztecAddress.fromStringUnsafe(dai.l2Broadcaster!),
        await getBroadcasterArtifact(),
        wallet,
      )
      /** A burn into a stake escrow whose run deposits sUSDS to the pot under the member's salt. */
      const add = async (m: typeof a, slot: number, amount: bigint) => {
        const quoted = await quoteSavingsMove({ client, deployments, factory }, "in", amount)
        const move = await buildSavingsMove(
          {
            broadcaster,
            deployments,
            factory,
            masterSecret: m.master,
            recipient: m.account.getAddress(),
            recoveryAccount: m.recovery,
          },
          quoted,
          {
            recipient: pot,
            recipientSalt: salts[slot]!,
            nonce: potEscrowNonce(m.master, pot, slot, 0),
          },
        )
        expect(move.recipientCommitment.toLowerCase()).toBe(
          commitments[slot]!.toString().toLowerCase(),
        )
        await m.main.exitToL1PrivateSponsored(
          move.escrowOptions.escrow,
          amount.toString(),
          await m.sponsor(),
          {
            userAccount: m.account,
            useRawAmount: true,
            proverTip: 0n,
            withdrawal: {
              tuple: dai,
              portal: await readPortalWithdrawalState(client as never, dai.portal as Address),
              escrow: move.escrowOptions,
            },
          },
        )
      }
      const scanFrom = await client.getBlockNumber()
      await add(a, 0, ADDED[0])
      await add(b, 1, ADDED[1])

      const depositOf = (portal: string, commitment: string, fromBlock: bigint) =>
        vi.waitFor(
          async () => {
            await advance()
            const [log] = await client.getContractEvents({
              address: portal as Address,
              abi: OxidePortalAbi,
              eventName: "Deposit",
              args: { recipientCommitment: commitment as Hex },
              fromBlock,
            })
            if (!log) throw new Error(`no deposit under ${commitment} yet`)
            await waitForBridgeMessage(node, Fr.fromHexString(log.args.key!))
            return log.args
          },
          { timeout: 600_000, interval: 10_000 },
        )
      const arrived = [
        (await depositOf(sky.portal, commitments[0]!.toString(), scanFrom)).amount!,
        (await depositOf(sky.portal, commitments[1]!.toString(), scanFrom)).amount!,
      ]

      // The read-only pass finds both arrivals and parks them for the pot. It sends nothing.
      const pass = await scanPotSavings({
        scan: async () =>
          (
            await scanPotArrivals(client, {
              portal: sky.portal as Address,
              commitments,
              fromBlock: scanFrom,
            })
          ).arrivals,
        credited: (arrivals) => a.paylink.creditedSplitArrivals(params, arrivals),
        park: (one) => a.paylink.parkSplitArrivals(params, [one]),
      })
      expect(pass.parked.map((x) => x.amount)).toEqual(arrived)
      const uncredited = await a.paylink.getSplitLinkStatus(params)
      expect(uncredited.slots).toEqual([0n, 0n])

      // Each member signs where their slot pays out, at a fresh quote.
      const sharePrice = (
        await readSavingsPrice(client, await readSavingsVault(client, sky.portal as Address))
      ).sharePrice
      const out = await quoteSavingsMove({ client, deployments, factory }, "out", arrived[1]!)
      const { l1ChainId, rollupVersion } = await node.getNodeInfo()
      const now = BigInt(await getChainTimestamp(node))
      const ticketFor = (m: typeof a, slot: number) =>
        buildPotPayoutTicket({
          masterSecret: m.master,
          member: m.account.getAddress(),
          recoveryAccount: EthAddress.fromString(m.recovery),
          potAddress: pot,
          chainId: new Fr(l1ChainId),
          version: new Fr(rollupVersion),
          slot,
          k: 1,
          factory: factory.address,
          l1Executor: EthAddress.fromString(sky.plainWithdrawalExecutor!),
          dai: daiL1,
          quote: {
            escrowTip: out.escrowTip,
            releaseTip: out.releaseTip,
            withdrawalCutShares: out.sourceCut,
            depositCut: out.arrivalCut,
            sharePrice,
          },
          now,
        })
      const tickets: PayoutTicket[] = [await ticketFor(a, 0), await ticketFor(b, 1)]

      // Close 2-of-2 as added. The run credits both arrivals in its own tx, which also initialises
      // both slots, then its follow-ups burn each slot to its ticket's escrow with no signature.
      const close: PotProposal = newPotProposal("close", 2, {
        validUntil: now + 7n * 86400n,
        shares: arrived,
        credits: pass.parked,
        slotsTotal: uncredited.potTotal + arrived[0]! + arrived[1]!,
        approvedActions: uncredited.approvedActions,
      })
      const sign = async (m: typeof a, memberIndex: number) => ({
        memberIndex,
        signature: (
          await signPotProposal({
            masterSecret: m.master,
            potAddress: pot,
            chainId: new Fr(l1ChainId),
            version: new Fr(rollupVersion),
            proposal: close,
          })
        ).signature,
      })
      const daiBefore = [await a.main.getBalance(), await b.main.getBalance()]
      const payoutFrom = await client.getBlockNumber()
      const closed = await a.paylink.executeSponsoredPotProposal(
        params,
        close,
        [await sign(a, 0), await sign(b, 1)],
        await a.sponsor(),
        {
          outflow: {
            sky,
            portal: await readPortalWithdrawalState(client as never, sky.portal as Address),
            mainBroadcaster: dai.l2Broadcaster!,
            dai: daiL1,
            teeSigner: skySigner,
          },
          tickets: (slot) => tickets[slot],
        },
      )
      expect(closed.creditTxHashes).toEqual([])
      const followUps = await closed.followUps
      expect(followUps.error).toBeUndefined()
      expect(followUps.txHashes).toHaveLength(2)
      const settled = await a.paylink.getSplitLinkStatus(params)
      expect(settled.ended).toBe("closed")
      expect(settled.slots).toEqual([0n, 0n])

      // Each wallet's background claim lands its payout in its DAI balance; nobody signs anything.
      for (const [i, m] of [a, b].entries()) {
        const ticket = tickets[i]!
        const landed = await depositOf(
          dai.portal,
          ticket.destination.escrowArgs.recipientCommitment,
          payoutFrom,
        )
        expect(landed.amount!).toBeGreaterThan(0n)
        const result = await landPotPayouts({
          client,
          daiPortal: dai.portal as Address,
          fromBlock: payoutFrom,
          tickets: [ticket],
          claimed: new Set(),
          claimer: m.main,
          member: m.account.getAddress(),
          masterSecret: m.master,
        })
        expect(result.error).toBeUndefined()
        expect(result.claimed).toEqual([landed.index!.toString()])
        expect((await m.main.getBalance()) - daiBefore[i]!).toBe(landed.amount!)
        expect(landed.amount! * SHARE).toBeLessThanOrEqual(arrived[i]! * sharePrice)
      }
    } finally {
      await wallet.stop()
    }
  }, 3_600_000)
})
