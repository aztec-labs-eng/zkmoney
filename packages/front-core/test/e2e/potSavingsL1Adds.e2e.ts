/**
 * A pot that saves, fed from an Ethereum wallet, on a sandbox with Sky savings, both mock TEEs and the
 * real oxide-relayer. Member 1 sends DAI twice to the deposit addresses the wallet shows; both adds
 * show in the computed balance with nothing signed or sent. Member 0 then runs a 2-of-2 close that
 * credits both adds and pays both members out under its one signature.
 * Run: pnpm --dir packages/front-core exec vitest run -c vitest.e2e.config.ts test/e2e/potSavingsL1Adds.e2e.ts
 */
import { describe, expect, it, vi } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import {
  createWalletClient,
  erc20Abi,
  http,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  PaylinkService,
  TokenService,
  broadcastL1Operation,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  derivePotSigningPubkey,
  hasClaimFpcSubscription,
  loadTeeSigner,
  newPotProposal,
  potEscrowTipRung,
  readPortalWithdrawalState,
  registerBroadcaster,
  signPotProposal,
  type PaylinkSponsorContext,
  type PayoutTicket,
} from "../../../sdk/src/index.js"
import {
  advanceChain,
  getChainTimestamp,
  setupTest,
  waitForBridgeMessage,
} from "../../../sdk/test/utils/index.js"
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
import { potBalance } from "../../src/core/services/pots/potBalance"
import {
  buildPotDepositEscrow,
  buildPotPayoutTicket,
  landPotPayouts,
  scanPotArrivals,
  scanPotSavings,
} from "../../src/core/services/pots/potSavings"
import {
  quoteSavingsMove,
  resolveSkyFactory,
} from "../../src/core/services/savings/savingsMoveQuote"
import { readSavingsPrice, readSavingsVault } from "../../src/core/services/savings/savingsPosition"

/** Anvil #8: deployed the sandbox DAI and mints it. */
const DAI_MINTER = "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97" as Hex
const ADDS = [50n * 10n ** 18n, 30n * 10n ** 18n]
const REFERENCE_DAI = 100n * 10n ** 18n

describe("a pot that saves, fed from an Ethereum wallet", () => {
  it("shows both adds at once, and one close signature credits and pays both members", async () => {
    const { dai, sky, client } = await liveSkySandbox()
    const { wallet, node, accounts, sponsoredFeePaymentMethod } = await setupTest()
    const advance = () => advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
    const l1 = (key: Hex) =>
      createWalletClient({
        account: privateKeyToAccount(key),
        chain: foundry,
        transport: http(process.env.L1_RPC_URL),
      })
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
      const broadcaster = await registerBroadcaster(wallet, contractService, dai.l2Broadcaster!)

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
        const auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
        const signs = vi.spyOn(auth, "createAuthWit")
        const account = await wallet.createObsidionAccount(Fr.random(), auth)
        const { witness } = await makeNameClaimWitness(
          account.getAddress(),
          toBytes(keccak256(toBytes(account.getAddress().toString()))),
          generatePrivateKey(),
        )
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
          signs,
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

      const params = await a.paylink.mintSplitLink({
        members: [a.account.getAddress(), b.account.getAddress()],
        signerPubkeys: [a.pubkey, b.pubkey],
        threshold: 2,
        token: AztecAddress.fromStringUnsafe(sky.l2Token),
        arrivalPortal: EthAddress.fromString(sky.portal),
        masterSecret: Fr.random(),
      })
      const { pot, commitments } = await a.paylink.splitArrivalCommitments(params)

      /** The deposit address the wallet shows member `m` for counter `k`, its run broadcast unsigned. */
      const shownAddress = async (m: typeof a, slot: number, k: number) => {
        const quoted = await quoteSavingsMove({ client, deployments, factory }, "in", REFERENCE_DAI)
        const rung = potEscrowTipRung(quoted.escrowTip)
        if (rung === undefined) throw new Error("Waiting for cheaper fees.")
        const { escrow, run } = await buildPotDepositEscrow({
          masterSecret: m.master,
          potAddress: pot,
          memberIndex: slot,
          k,
          arrivalCommitment: commitments[slot]!,
          recoveryAccount: EthAddress.fromString(m.recovery),
          factory: factory.address,
          relayerTip: rung,
          dai: daiL1,
        })
        const sponsor = await m.sponsor()
        const innerCalls = (await broadcastL1Operation(broadcaster, run).request()).calls
        const user = m.account.getAddress()
        const common = {
          fpcAddress: sponsor.fpcAddress,
          fpcArtifact: sponsor.fpcArtifact,
          railId: sponsor.railId,
          policy: sponsor.policy,
          user,
          innerCalls,
          classWitnesses: [],
        }
        const payload = sponsor.subscribe
          ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
          : await buildClaimSponsorPayload(common)
        await wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user,
          additionalScopes: [user],
          fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
        })
        return escrow
      }

      const payer = l1(generatePrivateKey())
      await fetch(process.env.L1_RPC_URL!, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "anvil_setBalance",
          params: [payer.account.address, "0x56BC75E2D63100000"],
        }),
      })
      /** An Ethereum wallet sends DAI to `to`. */
      const send = async (to: Address, amount: bigint) => {
        const mint = await l1(DAI_MINTER).writeContract({
          address: factory.dai,
          abi: parseAbi(["function mint(address to, uint256 amount)"]),
          functionName: "mint",
          args: [payer.account.address, amount],
        })
        await client.waitForTransactionReceipt({ hash: mint })
        const hash = await payer.writeContract({
          address: factory.dai,
          abi: erc20Abi,
          functionName: "transfer",
          args: [to, amount],
        })
        await client.waitForTransactionReceipt({ hash })
      }

      const depositsOf = (portal: string, commitment: string, fromBlock: bigint, count: number) =>
        vi.waitFor(
          async () => {
            await advance()
            const logs = await client.getContractEvents({
              address: portal as Address,
              abi: OxidePortalAbi,
              eventName: "Deposit",
              args: { recipientCommitment: commitment as Hex },
              fromBlock,
            })
            if (logs.length < count)
              throw new Error(`${logs.length} deposits under ${commitment} yet`)
            for (const log of logs)
              await waitForBridgeMessage(node, Fr.fromHexString(log.args.key!))
            return logs.map((l) => l.args)
          },
          { timeout: 900_000, interval: 10_000 },
        )

      // Member 1 adds twice from an Ethereum wallet, each to a fresh address.
      const scanFrom = await client.getBlockNumber()
      await send(await shownAddress(b, 1, 0), ADDS[0]!)
      await depositsOf(sky.portal, commitments[1]!.toString(), scanFrom, 1)
      await send(await shownAddress(b, 1, 1), ADDS[1]!)
      const arrived = (await depositsOf(sky.portal, commitments[1]!.toString(), scanFrom, 2)).map(
        (d) => d.amount!,
      )
      const added = arrived[0]! + arrived[1]!

      // Both adds show in the computed balance; the scan signs and sends nothing.
      const sends = vi.spyOn(wallet, "sendTx")
      const scan = await scanPotSavings({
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
      expect(scan.parked).toHaveLength(2)
      const uncredited = await a.paylink.getSplitLinkStatus(params)
      expect(uncredited.slots).toEqual([0n, 0n])
      const balance = potBalance({
        slots: uncredited.slots,
        held: uncredited.held,
        ended: false,
        arrivals: scan.pending.map((p) => ({
          memberIndex: p.memberIndex,
          amount: p.amount,
          parked: scan.parked.includes(p),
        })),
        byAddress: [],
        inFlight: [],
      })
      expect(balance.total).toBe(added)
      expect(balance.perMember).toEqual([0n, added])
      expect(balance.spendable).toBe(added)
      expect(sends).not.toHaveBeenCalled()
      sends.mockRestore()
      expect(a.signs).not.toHaveBeenCalled()
      expect(b.signs).not.toHaveBeenCalled()

      // Both members sign where their slot pays out.
      const half = added / 2n
      const shares = [half, added - half]
      const sharePrice = (
        await readSavingsPrice(client, await readSavingsVault(client, sky.portal as Address))
      ).sharePrice
      const out = await quoteSavingsMove({ client, deployments, factory }, "out", half)
      const { l1ChainId, rollupVersion } = await node.getNodeInfo()
      const now = BigInt(await getChainTimestamp(node))
      const ticketFor = (m: typeof a, slot: number, k: number) =>
        buildPotPayoutTicket({
          masterSecret: m.master,
          member: m.account.getAddress(),
          recoveryAccount: EthAddress.fromString(m.recovery),
          potAddress: pot,
          chainId: new Fr(l1ChainId),
          version: new Fr(rollupVersion),
          slot,
          k,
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
      // Member 1's counters 0 and 1 are its deposit addresses.
      const tickets: PayoutTicket[] = [await ticketFor(a, 0, 0), await ticketFor(b, 1, 2)]

      // A 2-of-2 close that splits the pot, counting the parked adds. Member 0 runs it from one tap.
      const close = newPotProposal("close", 2, {
        validUntil: now + 7n * 86400n,
        shares,
        credits: scan.parked,
        slotsTotal: uncredited.potTotal + added,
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
          origin: "tap",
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
      const followUps = await closed.followUps
      console.log(
        `[pot-l1] close ${closed.txHash}; credit txs ${closed.creditTxHashes.length}; follow-ups ${followUps.txHashes.length}`,
      )
      expect(followUps.error).toBeUndefined()
      // The credit rides the close; each slot is pushed to its ticket after it.
      expect(closed.creditTxHashes).toEqual([])
      expect(followUps.txHashes).toHaveLength(2)
      expect(a.signs).toHaveBeenCalledTimes(1)
      expect(b.signs).not.toHaveBeenCalled()
      const settled = await a.paylink.getSplitLinkStatus(params)
      expect(settled.ended).toBe("closed")
      expect(settled.slots).toEqual([0n, 0n])

      // Each wallet's claim lands its payout as DAI, with no signature.
      for (const [i, m] of [a, b].entries()) {
        const ticket = tickets[i]!
        const [landed] = await depositsOf(
          dai.portal,
          ticket.destination.escrowArgs.recipientCommitment,
          payoutFrom,
          1,
        )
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
        expect((await m.main.getBalance()) - daiBefore[i]!).toBe(landed!.amount!)
        expect(landed!.amount!).toBeGreaterThan(0n)
      }
      expect(a.signs).toHaveBeenCalledTimes(1)
      expect(b.signs).not.toHaveBeenCalled()
    } finally {
      await wallet.stop()
    }
  }, 3_600_000)
})
