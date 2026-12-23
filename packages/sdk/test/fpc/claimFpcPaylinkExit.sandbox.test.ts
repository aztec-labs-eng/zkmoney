/**
 * Paylink vouchers end to end on the real token: the creator gifts the link a voucher in the create
 * batch, and a wallet holding nothing but the link (no account, no subscription, no registration)
 * burns the escrow to an Ethereum address through the voucher rail, enclave-signed. The burn's batch
 * requests its release from aztec-relay, which the voucher pays for and the relayer runs. A claim
 * that burns a slice to a registration's deposit address also carries what publishes that address.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { encodeRegistrationIntentData } from "@obsidion/l1-contracts/intent.js"
import { predictSIPA } from "@obsidion/l1-contracts/sipa_factory.js"
import { keccak256, toBytes, toHex, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { emptyTransferMeta } from "@obsidion/core/constants"
import { buildClaimSubscribePayload } from "../../src/feePaymentMethod/index.js"
import { SipaSelfResolver, buildSipaEvent, epochDay, fetchSipaEvents } from "../../src/index.js"
import type { TxHashCallback } from "../../src/obsidion/ObsidionWallet.js"
import { registerSponsorFpc } from "../../src/services/claimFpc/claimSponsor.js"
import { noticeboardPostInteractions } from "../../src/services/noticeboard/noticeboard.js"
import { OidcKeyRegistryServer } from "../../src/services/oidc/OidcKeyRegistryServer.js"
import { paylinkL1Caller } from "../../src/services/paylink/claim/paylinkL1Claim.js"
import { buildExecutorPayout } from "../../src/oxide/withdrawal/executorPayout.js"
import { TIMEOUT, GOOGLE_CLIENT_ID, getChainTimestamp, restoreFetch } from "../utils/index.js"
import { generateZkJwtFixtureForCaller } from "../utils/jwt/generateZkJwtFixture.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../utils/jwt/zkJwtFixtureHelpers.js"
import { makeNameClaimWitness, nameClaimGate } from "../utils/claimFpc/claimFpcFixture.js"
import {
  VOUCHER_WORTH,
  setupPaylinkVouchers,
  type PaylinkVoucherFixture,
} from "../utils/claimFpc/paylinkVoucherFixture.js"
import { signUpRecoveryEntries } from "../utils/claimFpc/signUpRecoveryEntries.js"
import { readEscrowL1Claim } from "../utils/paylink/paylinkL1Claim.js"
import { finalizePaylinkWithdrawal } from "../utils/paylink/finalizePaylinkWithdrawal.js"
import { relayBalanceOf } from "../utils/relay/relayFixture.js"
import { HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"

const L1_RECIPIENT = EthAddress.fromString("0x2222222222222222222222222222222222222222")
const PAYLINK_AMOUNT = 10n ** 18n
/** A burn beside a claim: above the release's fee, below the link's amount. */
const SLICE = 5n * 10n ** 17n

/** What a send reports of its tx. */
type SentTx = Parameters<TxHashCallback>[1]

describe("ClaimFPC vouchers: a paylink exits to L1 with no account behind it (e2e)", () => {
  let v: PaylinkVoucherFixture

  beforeAll(async () => {
    v = await setupPaylinkVouchers({ funds: PAYLINK_AMOUNT * 10n, vouchers: 6 })
  }, TIMEOUT * 2)

  afterAll(() => restoreFetch())

  /** A tx-hash callback that keeps what each send reports of its tx. */
  function sentTxs() {
    const sent: SentTx[] = []
    const onTxHash: TxHashCallback = (_hash, tx) => {
      sent.push(tx)
      return Promise.resolve()
    }
    return { sent, onTxHash }
  }

  /** Has the relayer run the one release `tx` requested, and returns what Ethereum paid `recipient`. */
  async function released(tx: SentTx, recipient: EthAddress): Promise<bigint> {
    expect(tx.relays).toHaveLength(1)
    const holder = recipient.toString() as Hex
    const before = await v.l1Balance(holder)
    await v.runRelease(tx.relays![0]!)
    return (await v.l1Balance(holder)) - before
  }

  it(
    "gifts the link a voucher on create, which a wallet holding only the link spends on an exit to Ethereum",
    async () => {
      const { sandbox } = v
      const params = await v.createLink({ amount: PAYLINK_AMOUNT, voucher: true })
      expect(params.escrowTagSecret).toBeUndefined()

      const holder = await v.linkHolder()
      expect(await v.voucherUses(holder, params)).toBe(1)

      const relayBalance = await relayBalanceOf(v.relay, v.fpc.fpcAddress)
      const { sent, onTxHash } = sentTxs()
      const result = await v.exitLink(holder, params, L1_RECIPIENT, { onTxHash })
      const published = await readEscrowL1Claim(
        sandbox,
        TxHash.fromString(result.txHash),
        params,
        holder,
      )
      expect(published).toHaveLength(1)
      const withdrawal = published[0]!
      expect(withdrawal.recipient.toString().toLowerCase()).toBe(
        L1_RECIPIENT.toString().toLowerCase(),
      )
      expect(withdrawal.amount).toBe(PAYLINK_AMOUNT)
      expect(withdrawal.relayerTip).toBe(0n)
      expect(withdrawal.proverTip).toBe(0n)
      expect(withdrawal.signedByEnclave).toBe(true)

      expect(await v.paylinkService.isPaylinkClaimed(params)).toBe(true)
      // The voucher is spent with the escrow; nothing is left to pay a second attempt.
      expect(await v.voucherUses(holder, params)).toBe(0)
      await expect(v.exitLink(holder, params, L1_RECIPIENT)).rejects.toThrow(
        /no allowance on this rail/,
      )

      // The burn's batch requested its release: the voucher covered the request's max cost, which
      // the ledger holds out of the FPC's relay balance.
      const { relays, finalizationRequests } = sent[0]!
      expect(relays).toHaveLength(1)
      const release = relays![0]!
      expect(release.maxCost).toBeGreaterThan(0n)
      expect(release.maxCost).toBeLessThan(VOUCHER_WORTH)
      expect(await relayBalanceOf(v.relay, v.fpc.fpcAddress)).toBe(relayBalance - release.maxCost)

      // The request the burn reported releases it, with no wallet and no link keys.
      expect(finalizationRequests).toHaveLength(1)
      await finalizePaylinkWithdrawal(
        sandbox,
        result.txHash as Hex,
        finalizationRequests![0]!,
        L1_RECIPIENT.toString() as Hex,
        PAYLINK_AMOUNT - HARNESS_WITHDRAWAL_FEE,
      )
    },
    TIMEOUT * 3,
  )

  it(
    "claims into a fresh account and burns a slice to L1 in the same voucher batch",
    async () => {
      const { sandbox, voucherRail } = v
      const params = await v.createLink({ amount: PAYLINK_AMOUNT, voucher: true })
      const holder = await v.linkHolder()
      const fresh = await v.freshAccount(holder)

      // The escrow refuses a split that leaves either side empty, and the token a prover tip above
      // the slice. The SDK's payout plan refuses the first and last itself, so these simulate the
      // escrow call directly, as the creator.
      const { contract: escrow } = await v.paylinkService.reconstructPaylinkContract(params)
      const direct = (withdrawal: bigint, proverTip = 0n, terms = params.terms!) =>
        escrow.methods.claim_with_withdrawal!(
          fresh.account.getAddress(),
          withdrawal,
          L1_RECIPIENT,
          Fr.ZERO,
          proverTip,
          emptyTransferMeta(),
          terms,
        ).simulate({ from: v.creator.getAddress(), additionalScopes: [escrow.address] })
      await expect(direct(SLICE, 0n, Fr.random())).rejects.toThrow(
        /link terms do not match the escrow/,
      )
      await expect(direct(0n)).rejects.toThrow(/withdrawal required/)
      await expect(direct(PAYLINK_AMOUNT)).rejects.toThrow(/withdrawal must leave a payout/)
      await expect(direct(SLICE, SLICE + 1n)).rejects.toThrow(/prover tip exceeds amount/)

      // An address this burn alone pays, so no other test's release moves its balance.
      const recipient = EthAddress.fromString(privateKeyToAccount(generatePrivateKey()).address)
      const { sent, onTxHash } = sentTxs()
      const txHash = await fresh.paylinks.claimSponsoredPaylink(params, v.sponsorOn(voucherRail), {
        voucher: {
          railId: voucherRail.railId,
          withdraw: {
            l1Recipient: recipient,
            amount: SLICE,
            proverTip: 0n,
            withdrawal: await v.withdrawal(),
          },
        },
        onTxHash,
      })

      expect(await fresh.tokens.getBalance()).toBe(PAYLINK_AMOUNT - SLICE)
      // The escrow is the burn's `from`, so the token delivers the recovery events to it.
      const published = await readEscrowL1Claim(sandbox, TxHash.fromString(txHash), params, holder)
      expect(published).toHaveLength(1)
      expect(published[0]!.amount).toBe(SLICE)
      expect(published[0]!.recipient.equals(recipient)).toBe(true)
      expect(published[0]!.signedByEnclave).toBe(true)
      expect(await v.voucherUses(holder, params)).toBe(0)

      // The relayer runs the release the batch requested, and the executor pays the recipient all
      // but its fee.
      expect(await released(sent[0]!, recipient)).toBe(SLICE - HARNESS_WITHDRAWAL_FEE)

      // The escrow is spent, not just its voucher: its nullifier is out and a payout on the creator's
      // own allowance finds no balance left.
      expect(await fresh.paylinks.isPaylinkClaimed(params)).toBe(true)
      await expect(
        v.paylinkService.claimSponsoredPaylinkToL1(
          params,
          L1_RECIPIENT,
          { proverTip: 0n, withdrawal: await v.withdrawal() },
          v.sponsorOn(v.registeredRail),
        ),
      ).rejects.toThrow(/Balance too low/)
    },
    TIMEOUT * 3,
  )

  /**
   * What a transaction puts in front of everyone: its effects, and the public calls the node holds
   * with their calldata, where a relay's L1 call lives.
   */
  async function publicFootprint(txHash: string) {
    const hash = TxHash.fromString(txHash)
    const effect = (await v.sandbox.node.getTxEffect(hash))!.data
    const tx = (await v.sandbox.node.getTxByHash(hash))!
    const calls = tx.getPublicCallRequestsWithCalldata()
    return {
      noteHashes: effect.noteHashes.length,
      nullifiers: effect.nullifiers.length,
      l2ToL1Msgs: effect.l2ToL1Msgs.length,
      publicDataWrites: effect.publicDataWrites.length,
      privateLogs: effect.privateLogs.length,
      publicLogs: effect.publicLogs.map((log) => log.contractAddress.toString()),
      publicCalls: calls.map(({ request }) => ({
        to: request.contractAddress.toString(),
        from: request.msgSender.toString(),
      })),
      publicFields: [
        ...calls.flatMap(({ calldata }) => calldata),
        ...effect.publicLogs.flatMap((log) => log.fields),
        ...effect.publicDataWrites.flatMap((write) => [write.leafSlot, write.value]),
      ].map((field) => field.toString()),
      // Each call's calldata and each log's fields, private logs included (the token's DA logs are
      // plain text), as the bytes a relay packs 31 to a field, so a value an L1 call carries reads
      // back whole wherever it straddles two fields.
      packedBytes: [
        ...calls.map(({ calldata }) => calldata),
        ...effect.publicLogs.map((log) => log.fields),
        ...effect.privateLogs.map((log) => log.fields),
      ].map((fields) => fields.map((f) => f.toBuffer().subarray(1).toString("hex")).join("")),
    }
  }

  /** Byte-aligned occurrences of `needle` (hex, no 0x) in a footprint's packed bytes. */
  function publicHits(fp: { packedBytes: string[] }, needle: string): number {
    const target = needle.toLowerCase()
    let hits = 0
    for (const bytes of fp.packedBytes) {
      for (let at = bytes.indexOf(target); at !== -1; at = bytes.indexOf(target, at + 1)) {
        if (at % 2 === 0) hits++
      }
    }
    return hits
  }

  it(
    "carries the registration address's publish in the voucher claim batch, publishing nothing the two separate txs do not",
    async () => {
      const { sandbox, voucherRail, registeredRail, fpc } = v
      const holder = await v.linkHolder()
      const fresh = await v.freshAccount(holder)
      const user = fresh.account.getAddress()

      // Both addresses are registration SIPAs as a ticket sign-up derives them, whose intent carries
      // the account's record. Each is published once: one by its own batch, one by the claim's.
      const { l1Deployment, publicClient, relayerWallet } = sandbox.oxideStack
      const resolver = new SipaSelfResolver({
        stealthScalar: Fr.random().toBigInt(),
        selfSipaKey: Fr.random(),
      })
      const day = epochDay(await getChainTimestamp(sandbox.node))
      const l1Account = () => privateKeyToAccount(generatePrivateKey()).address
      const registrationSipa = async (nonce: number) => {
        const resolution = await resolver.resolve(
          user,
          day,
          nonce,
          EthAddress.fromString(relayerWallet.account!.address),
        )
        const intentHash = keccak256(
          encodeRegistrationIntentData({
            owner: l1Account(),
            nameHash: keccak256(toBytes(`claim-publish-${nonce}`)),
            record: {
              l2Address: user.toString() as Hex,
              rollupVersion: sandbox.rollupVersion,
              publicKey: resolver.userPublicKey,
              resolverOperator: l1Account(),
            },
            fee: 5n * 10n ** 17n,
            recipientCommitment: resolution.recipientHash.toString() as Hex,
            namePortalRecipient: toHex(fpc.fpcAddress.toBuffer(), { size: 32 }),
          }),
        )
        const address = await predictSIPA(publicClient, l1Deployment.registrationSIPAFactory, {
          intentHash,
          recoveryCommitment: resolution.recoveryCommitment.toString() as Hex,
          resweepable: false,
        })
        return { address, intentHash, messageSecret: resolution.messageSecret }
      }
      type RegistrationSipa = Awaited<ReturnType<typeof registrationSipa>>
      const entries = await signUpRecoveryEntries()
      /** What publishes `sipa`: its event to the account, and the sign-up's recovery entries. */
      const publish = async (sipa: RegistrationSipa): Promise<ContractFunctionInteraction[]> => [
        buildSipaEvent(sandbox.tokenContract, {
          recipient: user,
          sharedSecretSalt: sipa.messageSecret,
          resweepable: false,
          intentHash: sipa.intentHash,
        }),
        ...(await noticeboardPostInteractions(holder, sandbox.contractService, entries)),
      ]
      const burnTo = async (sipa: RegistrationSipa) => ({
        l1Recipient: EthAddress.fromString(sipa.address),
        amount: SLICE,
        proverTip: 0n,
        withdrawal: await v.withdrawal(),
      })
      const separate = await registrationSipa(4242)
      const batched = await registrationSipa(4243)

      // Apart: the publish subscribes the account on its own rail, then the claim burns to the
      // address.
      const { witness } = await makeNameClaimWitness(
        user,
        toBytes(keccak256(toBytes("claim-publish"))),
        generatePrivateKey(),
      )
      await registerSponsorFpc(holder, v.sponsorOn(registeredRail))
      const publishCalls = await Promise.all(
        (await publish(separate)).map(async (call) => (await call.request()).calls[0]!),
      )
      const publishOnly = (await holder.sendTx(
        await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: registeredRail.railId,
          policy: registeredRail.policy,
          user,
          innerCalls: publishCalls,
          gate: nameClaimGate(witness),
        }),
        { from: NO_FROM, sendMessagesAs: user, additionalScopes: [user] },
      )) as { receipt: { txHash: TxHash } }
      const claimOnly = await fresh.paylinks.claimSponsoredPaylink(
        await v.createLink({ amount: PAYLINK_AMOUNT, voucher: true }),
        v.sponsorOn(voucherRail),
        { voucher: { railId: voucherRail.railId, withdraw: await burnTo(separate) } },
      )

      // Together: one voucher batch claims, burns the slice and publishes the address it burns to.
      const params = await v.createLink({ amount: PAYLINK_AMOUNT, voucher: true })
      const merged = await fresh.paylinks.claimSponsoredPaylink(params, v.sponsorOn(voucherRail), {
        voucher: { railId: voucherRail.railId, withdraw: await burnTo(batched) },
        broadcasts: await publish(batched),
      })

      expect(await fresh.tokens.getBalance()).toBe(2n * (PAYLINK_AMOUNT - SLICE))
      const [burn] = await readEscrowL1Claim(sandbox, TxHash.fromString(merged), params, holder)
      expect(burn!.amount).toBe(SLICE)
      expect(burn!.recipient.toString().toLowerCase()).toBe(batched.address.toLowerCase())
      expect(burn!.signedByEnclave).toBe(true)
      // The account discovers its `SIPA` event as it would from the separate publish.
      const salts = (await fetchSipaEvents(holder, sandbox.tokenContract.address, user)).map((e) =>
        e.sharedSecretSalt.toString(),
      )
      expect(salts).toContain(separate.messageSecret.toString())
      expect(salts).toContain(batched.messageSecret.toString())

      const a = await publicFootprint(claimOnly)
      const b = await publicFootprint(publishOnly.receipt.txHash.toString())
      const c = await publicFootprint(merged)
      const account = user.toBuffer().toString("hex")
      const sipaOf = (sipa: RegistrationSipa) => sipa.address.slice(2)
      const hits = {
        account: [a, b, c].map((fp) => publicHits(fp, account)),
        separateSipa: [a, b, c].map((fp) => publicHits(fp, sipaOf(separate))),
        batchedSipa: [a, b, c].map((fp) => publicHits(fp, sipaOf(batched))),
      }

      // The claim's own effects plus the publish's, and nothing else: no second fee payment, no
      // subscription, no account call. The publish is private logs, the event's and one per recovery
      // entry, and the event's nullifier (aztec-nr pushes a private event's randomized commitment as
      // one). Sent apart it also subscribes, which adds a nullifier and the allowance's note with
      // its log, beside its tx's own nullifier.
      expect(c.noteHashes).toBe(a.noteHashes)
      expect(b.noteHashes).toBe(1)
      expect(c.nullifiers).toBe(a.nullifiers + 1)
      expect(b.nullifiers).toBe(3)
      expect(c.l2ToL1Msgs).toBe(a.l2ToL1Msgs)
      expect(c.publicDataWrites).toBe(a.publicDataWrites)
      expect(c.privateLogs).toBe(a.privateLogs + entries.length + 1)
      expect(b.privateLogs).toBe(entries.length + 2)
      expect(c.publicLogs).toEqual([...a.publicLogs, ...b.publicLogs])
      // A claim's one public call is the ledger's call to itself, which takes the request for the
      // burn's release. The publish makes none.
      const ledger = v.relay.ledger.address.toString()
      expect(a.publicCalls).toEqual([{ to: ledger, from: ledger }])
      expect(b.publicCalls).toEqual([])
      expect(c.publicCalls).toEqual(a.publicCalls)
      // No transaction names the account, as a field or in the bytes of an L1 call: the publish
      // requests no sweep, whose L1 call carries the registration's record.
      const accountField = user.toField().toString()
      for (const fp of [a, b, c]) expect(fp.publicFields).not.toContain(accountField)
      expect(hits.account).toEqual([0, 0, 0])
      // A claim's release names the address its burn pays, with the publish in its batch or without
      // it. The publish names the address nowhere: its event is encrypted.
      expect(hits.separateSipa[0]).toBeGreaterThan(0)
      expect(hits.separateSipa).toEqual([hits.separateSipa[0], 0, 0])
      expect(hits.batchedSipa).toEqual([0, 0, hits.separateSipa[0]])
    },
    TIMEOUT * 4,
  )

  it(
    "pays an L2 claim into a fresh, unregistered account with the link's voucher",
    async () => {
      const { voucherRail } = v
      const params = await v.createLink({ amount: PAYLINK_AMOUNT, voucher: true })
      const holder = await v.linkHolder()
      const fresh = await v.freshAccount(holder)
      expect(await v.voucherUses(holder, params)).toBe(1)

      const claim = () =>
        fresh.paylinks.claimSponsoredPaylink(params, v.sponsorOn(voucherRail), {
          voucher: { railId: voucherRail.railId },
        })
      await claim()

      expect(await fresh.tokens.getBalance()).toBe(PAYLINK_AMOUNT)
      expect(await v.voucherUses(holder, params)).toBe(0)
      await expect(claim()).rejects.toThrow(/no allowance on this rail/)
    },
    TIMEOUT * 3,
  )

  it("gifts and redeems an email voucher, then supports an unvouchered registered email exit", async () => {
    const { sandbox } = v
    const caller = await paylinkL1Caller(
      buildExecutorPayout(sandbox.withdrawal.executorPayout, {
        from: sandbox.accounts[0]!.getAddress(),
        recipient: L1_RECIPIENT,
        amount: PAYLINK_AMOUNT,
        proverTip: 0n,
      }),
    )
    const emailFixture = await generateZkJwtFixtureForCaller(caller.toString(), { persist: false })
    const registryServer = new OidcKeyRegistryServer(
      sandbox.wallet as never,
      sandbox.accounts[0]!,
      Fr.random().toString(),
      sandbox.contractService,
    )
    const registry = await registryServer.deployOidcKeyRegistryAndInitialize(GOOGLE_CLIENT_ID)
    const registryArtifact = await sandbox.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oidcKeyRegistry,
    )
    await registerFixtureRegistryEntries({
      registryServer,
      contractService: sandbox.contractService,
      wallet: sandbox.wallet,
      oidcKeyRegistryAddress: registry.address,
      registryArtifact,
      deployerAccount: sandbox.accounts[0]!,
      fixture: emailFixture,
    })
    const { zkProof } = toZkProofClaimInput(emailFixture)
    const emailLink = (voucher: boolean) =>
      v.createLink({
        amount: PAYLINK_AMOUNT,
        voucher,
        email: {
          address: "johnny@obsidion.xyz",
          registryAddress: registry.address,
          vkeyHash: fixtureVkeyHash(emailFixture),
        },
      })

    const params = await emailLink(true)
    const holder = await v.linkHolder()
    await holder.pxe.registerContractClass(registryArtifact)
    await holder.pxe.registerContract((await sandbox.node.getContract(registry.address))!)
    expect(await v.voucherUses(holder, params)).toBe(1)
    // Client-side rejection must leave both the voucher and escrow available.
    await expect(
      v.exitLink(holder, params, L1_RECIPIENT, {
        zkProof: { ...zkProof, public_inputs: ["0x01", ...zkProof.public_inputs.slice(1)] },
      }),
    ).rejects.toThrow(/not bound to the withdrawal payout/)
    expect(await v.voucherUses(holder, params)).toBe(1)
    const voucherExit = sentTxs()
    const result = await v.exitLink(holder, params, L1_RECIPIENT, {
      zkProof,
      onTxHash: voucherExit.onTxHash,
    })
    const [published] = await readEscrowL1Claim(
      sandbox,
      TxHash.fromString(result.txHash),
      params,
      holder,
    )
    expect(published!.recipient.equals(L1_RECIPIENT)).toBe(true)
    expect(published!.signedByEnclave).toBe(true)
    expect(await v.voucherUses(holder, params)).toBe(0)
    await expect(v.exitLink(holder, params, L1_RECIPIENT, { zkProof })).rejects.toThrow(
      /no allowance on this rail/,
    )
    // The relayer releases each exit to the recipient its proof names, less the executor's fee.
    expect(await released(voucherExit.sent[0]!, L1_RECIPIENT)).toBe(
      PAYLINK_AMOUNT - HARNESS_WITHDRAWAL_FEE,
    )

    const registered = await emailLink(false)
    const registeredExit = sentTxs()
    const burn = await v.paylinkService.claimSponsoredPaylinkToL1(
      registered,
      L1_RECIPIENT,
      { proverTip: 0n, withdrawal: await v.withdrawal() },
      v.sponsorOn(v.registeredRail),
      { zkProof, onTxHash: registeredExit.onTxHash },
    )
    const [registeredWithdrawal] = await readEscrowL1Claim(
      sandbox,
      TxHash.fromString(burn.txHash),
      registered,
    )
    expect(registeredWithdrawal!.recipient.equals(L1_RECIPIENT)).toBe(true)
    expect(await released(registeredExit.sent[0]!, L1_RECIPIENT)).toBe(
      PAYLINK_AMOUNT - HARNESS_WITHDRAWAL_FEE,
    )
  }, 1_200_000)
})
