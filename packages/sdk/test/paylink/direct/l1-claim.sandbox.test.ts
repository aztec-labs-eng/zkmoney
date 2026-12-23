/**
 * PaylinkDirect.claim_to_l1 through `exitPaylinkWithVoucher`: a bearer's claim straight to an
 * Ethereum address, paid by the link's voucher.
 *
 * Proves the burn publishes one enclave-signed withdrawal for the escrow amount, which the relayer
 * releases on Ethereum, consumes the escrow nullifier, and that a rejected claim leaves the voucher
 * and the creator's refund path open.
 */
import { beforeAll, it, describe, expect } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { PaylinkWindow } from "@obsidion/core/types"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { decodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { getAddress, hexToBytes } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"

import { TIMEOUT, getChainTimestamp } from "../../utils/index.js"
import {
  setupPaylinkVouchers,
  type PaylinkVoucherFixture,
} from "../../utils/claimFpc/paylinkVoucherFixture.js"
import {
  escrowBalance,
  escrowInstance,
  readEscrowL1Claim,
} from "../../utils/paylink/paylinkL1Claim.js"
import {
  HARNESS_FEE_BENEFICIARY,
  HARNESS_WITHDRAWAL_FEE,
} from "../../utils/tee/oxidePortalHarness.js"
import { readRetiredExecutor } from "../../../src/oxide/withdrawal/retiredExecutor.js"
import { readPaylinkEscrowNote } from "../../../src/services/paylink/claim/paylinkVoucher.js"
import { registerEscrow } from "../../../src/services/paylink/escrow/escrowRegistration.js"
import type { PaylinkParams } from "../../../src/services/paylink/PaylinkService.js"
import { createWithdrawEventSource } from "../../../src/services/withdrawal/withdrawEventSource.js"
import type { RequestedRelay } from "../../../src/relay/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"

const L1_RECIPIENT = EthAddress.fromString("0x1111111111111111111111111111111111111111")
// Above the release's fee, which the executor pays out of the burn.
const AMOUNT = 10n ** 18n

describe("PaylinkDirect: claim_to_l1", () => {
  let v: PaylinkVoucherFixture

  beforeAll(async () => {
    v = await setupPaylinkVouchers({ funds: AMOUNT * 8n, vouchers: 7 })
  }, 600_000)

  /** A vouchered link, and a wallet that holds it alone. */
  async function vouchered(window?: PaylinkWindow) {
    const params = await v.createLink({ amount: AMOUNT, voucher: true, window })
    return { params, holder: await v.linkHolder() }
  }

  /** The holder's exit, and the releases its batch requested. */
  async function exitToL1(
    holder: ObsidionWalletTest,
    params: PaylinkParams,
    exit: { l1Recipient?: EthAddress; proverTip?: bigint } = {},
  ): Promise<{ txHash: TxHash; relays: RequestedRelay[] }> {
    const { l1Recipient = L1_RECIPIENT, ...tips } = exit
    const relays: RequestedRelay[] = []
    const { txHash } = await v.exitLink(holder, params, l1Recipient, {
      ...tips,
      onTxHash: (_hash, tx) => {
        relays.push(...(tx.relays ?? []))
        return Promise.resolve()
      },
    })
    return { txHash: TxHash.fromString(txHash), relays }
  }

  const claimToL1 = async (...exit: Parameters<typeof exitToL1>): Promise<TxHash> =>
    (await exitToL1(...exit)).txHash

  const isClaimed = (params: PaylinkParams) => v.paylinkService.isPaylinkClaimed(params)

  it(
    "burns the escrow to L1 with an enclave-signed withdrawal that carries the caller's prover tip, and the relayer releases it",
    async () => {
      const { params, holder } = await vouchered()
      expect(await isClaimed(params)).toBe(false)
      // The creator's wallet holds the escrow's keys.
      const { address: escrow } = await escrowInstance(v.paylinkService, params)
      const escrowFunds = () => escrowBalance(v.creatorTokens, escrow, v.creator.getAddress())
      expect(await escrowFunds()).toBe(AMOUNT)

      // An address nothing else pays: what it holds on Ethereum is this burn's payout.
      const recipient = privateKeyToAccount(generatePrivateKey()).address
      const { txHash, relays } = await exitToL1(holder, params, {
        l1Recipient: EthAddress.fromString(recipient),
        proverTip: 1n,
      })

      expect(await isClaimed(params)).toBe(true)
      const published = await readEscrowL1Claim(v.sandbox, txHash, params, holder)
      expect(published).toHaveLength(1)
      const w = published[0]!
      expect(w.recipient.toString().toLowerCase()).toBe(recipient.toLowerCase())
      expect(w.amount).toBe(AMOUNT)
      expect(w.relayerTip).toBe(0n)
      expect(w.proverTip).toBe(1n)
      expect(w.signedByEnclave).toBe(true)

      // The creator's wallet reads at the block of its own last send, which the exit follows.
      await v.sandbox.wallet.advance()
      expect(await escrowFunds()).toBe(0n)

      // The relayer runs the release the exit requested. The portal keeps the prover's tip, and the
      // executor pays the recipient the rest but its fee.
      expect(relays).toHaveLength(1)
      await v.runRelease(relays[0]!)
      expect(await v.l1Balance(recipient)).toBe(AMOUNT - 1n - HARNESS_WITHDRAWAL_FEE)
    },
    TIMEOUT * 3,
  )

  it(
    "gives the burn's recovery data to a wallet that holds only the link",
    async () => {
      const { params, holder } = await vouchered()
      const { contractService, tokenContract, portalDomain, oxideStack } = v.sandbox
      // Neither the link's creator nor its claimer: a fresh PXE with no account, anchored before the burn.
      const wallet = await v.linkHolder()
      await wallet.ensureTokenImmutablesStored(contractService, tokenContract.address)
      await wallet.advance()
      const txHash = await claimToL1(holder, params)

      // The wallet's rescan. The note outlives the claim, and its read moves the anchor to the burn.
      const note = await readPaylinkEscrowNote({ wallet, contractService }, params)
      // Then the scan, with the escrow as the owner, finds the burn and its release's request.
      const { instance } = await registerEscrow({ wallet, contractService }, params)
      const source = createWithdrawEventSource({
        wallet,
        portal: portalDomain,
        accountAddress: instance.address.toString(),
        readExecutor: (address) => readRetiredExecutor(oxideStack.publicClient, address),
        multiStepExecutor: oxideStack.l1Deployment.multiStepExecutor,
        feeJar: HARNESS_FEE_BENEFICIARY,
      })
      const burns = await source.listWithdrawals(1, (await source.headBlock()) + 1)
      // A cash-out burns the whole note, which tells it from a signup's slice.
      expect(burns).toMatchObject([
        {
          txHash: txHash.toString(),
          l1Recipient: getAddress(L1_RECIPIENT.toString()),
          amount: note.amount,
        },
      ])
      const request = decodeFinalizationData(Buffer.from(hexToBytes(burns[0]!.finalizationRequest)))
      expect(request.executor.toString().toLowerCase()).toBe(burns[0]!.executor.toLowerCase())

      const [w] = await readEscrowL1Claim(v.sandbox, txHash, params, wallet)
      expect(w!.recipient.equals(L1_RECIPIENT)).toBe(true)
      expect(w!.amount).toBe(AMOUNT)
      expect(w!.signedByEnclave).toBe(true)
    },
    TIMEOUT * 3,
  )

  it(
    "rejects a second claim of any kind after the L1 claim",
    async () => {
      const { params, holder } = await vouchered()
      await claimToL1(holder, params)

      // The exit spent the voucher with the escrow.
      await expect(claimToL1(holder, params)).rejects.toThrow(/no allowance on this rail/)
      // Nor does a registered account's own allowance buy a claim of the spent escrow.
      await expect(
        v.paylinkService.claimSponsoredPaylink(params, v.sponsorOn(v.registeredRail)),
      ).rejects.toThrow(/Balance too low/)
    },
    TIMEOUT * 4,
  )

  it.each([
    {
      name: "after the window closes and leaves the expired refund open",
      window: (): PaylinkWindow => ({ fromClaimable: 0n, untilClaimable: 1n, refundableUntil: 0n }),
      // The claim's tx expires with the window, so the node takes none after it.
      refusal: /expiration timestamp/,
    },
    {
      name: "before the window opens and leaves the in-window refund open",
      window: (now: bigint): PaylinkWindow => ({
        fromClaimable: now + 86400n,
        untilClaimable: now + 86500n,
        refundableUntil: now + 86500n,
      }),
      refusal: /window not open/,
    },
  ])(
    "rejects a claim $name",
    async ({ window, refusal }) => {
      const now = BigInt(await getChainTimestamp(v.sandbox.node))
      const { params, holder } = await vouchered(window(now))
      await expect(claimToL1(holder, params)).rejects.toThrow(refusal)
      expect(await isClaimed(params)).toBe(false)
      expect(await v.voucherUses(holder, params)).toBe(1)

      const before = await v.creatorTokens.getBalance()
      await v.paylinkService.refundSponsoredPaylink(params, v.sponsorOn(v.registeredRail))
      expect(await v.creatorTokens.getBalance()).toBe(before + AMOUNT)
    },
    TIMEOUT * 3,
  )

  it.each([
    {
      name: "a zero L1 recipient",
      exit: { l1Recipient: EthAddress.ZERO },
      refusal: /must not be zero/,
    },
    {
      name: "a prover tip above the amount",
      exit: { proverTip: AMOUNT + 1n },
      refusal: /prover tip exceeds/,
    },
  ])(
    "rejects $name without consuming the note",
    async ({ exit, refusal }) => {
      const { params, holder } = await vouchered()
      await expect(claimToL1(holder, params, exit)).rejects.toThrow(refusal)
      expect(await isClaimed(params)).toBe(false)
      expect(await v.voucherUses(holder, params)).toBe(1)

      const txHash = await claimToL1(holder, params)
      const [w] = await readEscrowL1Claim(v.sandbox, txHash, params, holder)
      expect(w!.signedByEnclave).toBe(true)
      expect(await isClaimed(params)).toBe(true)
    },
    TIMEOUT * 4,
  )
})
