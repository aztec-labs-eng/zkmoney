/**
 * The people of onchainRequests.e2e.ts, each on a device of their own, over the sdk's and
 * front-core's request code. This file only stands in for what the test has no app or server for:
 * the devices, the name registry, the sponsor, the relayer and an Ethereum wallet.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import {
  AccountMessages,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaSweepCall,
  type ClaimFpcMeasuredTx,
  type ClaimFpcRailPolicy,
  claimFpcSponsoredFee,
  createTransferEventSource,
  EcdsaK256AlphaAuthProvider,
  epochDay,
  fillerPost,
  findLinkRecord,
  giftVoucherInteraction,
  linkAnnounceInteractions,
  LinkKind,
  linkRecordPayloads,
  type NoticeboardPost,
  noticeboardPostInteractions,
  readAnswers,
  readDepositFee,
  registerSponsorFpc,
  requestPayerSecret,
  type SelfResolvedSipa,
  SipaSelfResolver,
  TokenService,
} from "@obsidion/sdk"
import {
  createWalletClient,
  erc20Abi,
  http,
  keccak256,
  parseEther,
  parseUnits,
  toBytes,
  type Address,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import type { ObsidionWalletTest } from "../../../sdk/src/obsidion/ObsidionWalletTest.js"
import { waitForSandboxL1ToL2Message } from "../../../sdk/src/utils/helper.js"
import { measureProof } from "../../../sdk/test/utils/bench/proofTimer.js"
import { inspectTransaction } from "../../../sdk/test/utils/bench/txInspector.js"
import {
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
  TEST_RAIL_VOUCHER,
  voucherRailSpec,
} from "../../../sdk/test/utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasCapture } from "../../../sdk/test/utils/claimFpc/claimFpcGasRecorder.js"
import { additionalWallet, registerSponsoredFpc } from "../../../sdk/test/utils/helper.js"
import { getChainTimestamp, L1_RPC_URL } from "../../../sdk/test/utils/index.js"
import {
  l1DepositAndClaimPrivateBalance,
  setupOxideTokenSandbox,
} from "../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import { readDepositMessageKey, readSweepEvents } from "../../../sdk/test/utils/oxide/sipaSweeps.js"
import { mintTestTokens } from "../../../sdk/test/utils/tee/oxidePortalHarness.js"
import {
  decodeRequestMessage,
  encodeRequestMessage,
  type RequestInlinePacket,
  type RequestMessage,
} from "../../src/core/paymentRequest"
import { decodeSplit, encodeSplit, type Split, splitLinkKey } from "../../src/core/split"
import {
  type PaymentRequest,
  type RequestPayments,
  requestTransition,
  resolveRequests,
  type StoredRequest,
} from "../../src/engine/messaging/requests"
import { scannedRow } from "../../src/engine/transfers/transferEvents"

/** The sponsor contract's refusal of a voucher that has no use left. */
export const VOUCHER_SPENT = /allowance exhausted/i

/** What one sponsored transaction carries. */
export interface Outgoing {
  posts?: Promise<NoticeboardPost>[]
  split?: { index: number; version: number; split: Split }
  /** The request ids whose payers may each send one transaction on the sender's allowance. */
  vouchersFor?: string[]
}

/** What anyone can see of a transaction. */
export interface PublicShape {
  nullifiers: number
  noteHashes: number
  privateLogs: number
}

interface Sponsored {
  wallet: ObsidionWalletTest
  address: AztecAddress
  rail: ClaimFpcRailPolicy
}

export type RequestWorld = Awaited<ReturnType<typeof startRequestWorld>>
export type Person = Awaited<ReturnType<RequestWorld["person"]>>

export async function startRequestWorld() {
  const sandbox = await setupOxideTokenSandbox()
  const { node, contractService, tokenDecimals, rollupVersion } = sandbox
  const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
  const tokenAddress = sandbox.tokenContract.address
  const networkId = (await node.getNodeInfo()).l1ContractAddresses.rollupAddress.toString()
  const fpc = await setupClaimFPC(
    sandbox.wallet,
    sandbox.accounts[0]!,
    sandbox.sponsoredFeePaymentMethod,
    await makeTestClaimFpcConfig([openRailSpec({ maxTx: 100 }), voucherRailSpec()]),
  )
  const sponsor = { fpcAddress: fpc.fpcAddress, fpcArtifact: fpc.fpcArtifact }
  const accountRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
  const voucherRail = fixtureRail(fpc, TEST_RAIL_VOUCHER)
  const registry = new Map<string, AztecAddress>()
  const measurements: Record<string, string | number>[] = []

  const token = { address: tokenAddress.toString(), decimals: tokenDecimals, symbol: "DAI" }
  const units = (amount: string) => parseUnits(amount, tokenDecimals)

  // ---- People with a zk.money account ----

  /** `tag`'s account on a device that starts empty. Everything it reads comes from the chain. */
  async function openDevice(tag: string, masterSecret: Fr, signer: EcdsaK256AlphaAuthProvider) {
    const wallet = await additionalWallet({ node, contractService }, `pxe-${tag}-${Fr.random()}`)
    await registerSponsorFpc(wallet, { ...sponsor, ...accountRail })
    await registerSponsoredFpc(wallet)
    const account = await wallet.createObsidionAccount(masterSecret, signer)
    const address = account.getAddress()
    registry.set(tag, address)
    const tokens = await TokenService.create(wallet, account, tokenAddress, sandbox.teeSigner)
    const messages = new AccountMessages({ account, masterSecret, node, contractService })
    const sponsored = { wallet, address, rail: accountRail }
    const deposits: RequestPayments["deposits"][number][] = []

    async function transfers() {
      const source = createTransferEventSource({
        wallet,
        tokenAddress: token.address,
        accountAddress: address.toString(),
      })
      const read = async () => source.listIncoming(1, (await source.headBlock()) + 1)
      return (await wallet.atAnchor(read, { fresh: true })).value
    }

    /** Requests this account sent, from the copies it keeps on chain. */
    async function sentRequests() {
      return (await messages.ownCopies()).flatMap((bytes) => {
        const message = decodeRequestMessage(bytes)
        return message?.type === "ownCopy" ? [message] : []
      })
    }

    /**
     * Everyone who surely reads the tags they share with this account: the people it has a transfer
     * with, and the people who asked it or whom it asked for funds.
     */
    async function history(): Promise<AztecAddress[]> {
      const paid = (await transfers()).flatMap(({ from, to }) => [from, to])
      const asked = (await sentRequests()).map(({ to }) => to.address)
      const askers = (await messages.received([])).flatMap(({ from, bytes }) => {
        const type = decodeRequestMessage(bytes)?.type
        return type === "request" || type === "splitShare" ? [from] : []
      })
      return [...[...paid, ...asked].map((a) => AztecAddress.fromStringUnsafe(a)), ...askers]
    }

    /** The people this account tagged in its splits, who may answer under the tags they share. */
    async function splitPayers(): Promise<AztecAddress[]> {
      const payers: AztecAddress[] = []
      for (let index = 0; ; index++) {
        const split = await readSplit(splitLinkKey(masterSecret, index).seed)
        if (!split) return payers
        payers.push(
          ...split.shares.flatMap(({ payer }) =>
            "tag" in payer ? registry.get(payer.tag) ?? [] : [],
          ),
        )
      }
    }

    const person = {
      tag,
      address,
      sentRequests,

      send: async (label: string, outgoing: Outgoing) => {
        if (!(await hasAllowance(sponsored))) await openAllowance(sponsored)
        return send(sponsored, label, await callsOf(sponsored, masterSecret, outgoing), outgoing)
      },

      /** `message` for whoever holds `to`, under the tag that the two accounts' history calls for. */
      messageTo: async (to: string, message: RequestMessage) =>
        messages.postFor(registry.get(to)!, encodeRequestMessage(message), await history()),

      newRequest: (amount: string, note: string): RequestInlinePacket => ({
        requestId: Fr.random().toString(),
        requesterTag: tag,
        amountAtomic: units(amount),
        networkId,
        note,
        tokenAddress: token.address,
      }),

      request: (to: string, request: RequestInlinePacket): Promise<PublicShape> => {
        const address = registry.get(to)!.toString()
        const copy = { type: "ownCopy", request, to: { tag: to, address } } as const
        return person.send("Request to one person", {
          posts: [
            person.messageTo(to, { type: "request", request }),
            messages.ownCopy(encodeRequestMessage(copy)),
          ],
        })
      },

      decline: (from: string, requestId: string): Promise<PublicShape> =>
        person.send("Decline", {
          posts: [person.messageTo(from, { type: "declined", requestId }), fillerPost()],
        }),

      /** What others sent this account, with who sent it. */
      async inbox() {
        const tagOf = (from: AztecAddress) =>
          [...registry].find(([, address]) => address.equals(from))?.[0]
        const senders = [...(await history()), ...(await splitPayers())]
        return (await messages.received(senders)).flatMap(({ from, first, bytes }) => {
          const message = decodeRequestMessage(bytes)
          return message ? [{ from: tagOf(from), first, message }] : []
        })
      },

      /** A zk.money transfer, which carries `requestId` when it answers a request. */
      async pay(to: string, amountAtomic: bigint, requestId?: string) {
        await l1DepositAndClaimPrivateBalance({
          oxideStack: sandbox.oxideStack,
          wallet,
          recipient: address,
          amount: amountAtomic,
          sharedSecretFr: Fr.random(),
          tokenContract: sandbox.tokenContract,
        })
        const { txPromise } = await tokens.sendToken(registry.get(to)!, amountAtomic.toString(), {
          useRawAmount: true,
          resolveSpendMetadata: await account.makeSpendMetadataResolver(),
          resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
          senderTag: tag,
          recipientTag: to,
          ...(requestId && { requestId }),
        })
        await txPromise
      },

      /** `rows` with what their payers answered and paid folded in, as the app resolves them. */
      async resolve(rows: readonly StoredRequest[]): Promise<PaymentRequest[]> {
        const inbox = await person.inbox()
        const declinedBy = (row: StoredRequest) =>
          inbox.some(
            ({ from, message }) =>
              message.type === "declined" &&
              message.requestId === row.id &&
              row.kind === "contact" &&
              from === row.contactTag,
          )
        const answered = await Promise.all(
          rows.map(async (row) => {
            const reported = await withReports(row)
            return declinedBy(row)
              ? requestTransition(reported, { type: "decline" }, "pending") ?? reported
              : reported
          }),
        )
        return resolveRequests(answered, { rows: (await transfers()).map(transactionOf), deposits })
      },

      balance: () => wallet.atAnchor(() => tokens.getBalance(account), { fresh: true }),

      /** A deposit address of this account's, as a split's open places show it. */
      newDepositAddress: async (): Promise<SelfResolvedSipa> =>
        new SipaSelfResolver({
          stealthScalar: Fr.random().toBigInt(),
          selfSipaKey: Fr.random(),
        }).resolveAddress({
          user: address,
          recoveryAccount: relayerWallet.account!.address,
          day: epochDay(await getChainTimestamp(node)),
          nonce: 0,
          publicClient,
          generation: l1Deployment.generation,
          rollupVersion,
        }),

      /** Claims what the relayer swept from `deposit`. */
      async claimDeposit({ sipaAddress, resolution }: SelfResolvedSipa) {
        const [sweep] = await readSweepEvents(publicClient, sipaAddress)
        const { index, amount, txHash } = sweep!
        const portal = l1Deployment.tokenPortal as Address
        const message = await readDepositMessageKey(publicClient, portal, txHash, index)
        await waitForSandboxL1ToL2Message(node, message!, { timeoutSeconds: 300 })
        await tokens.claimSweptDeposit({
          inboxIndex: index,
          amount,
          recipient: address,
          sharedSecretSalt: resolution.messageSecret,
        })
        deposits.push({
          phase: "claimed",
          sipaAddress,
          amountAtomic: amount.toString(),
          netAmount: amount.toString(),
          sweepTxHash: txHash,
          inboxIndex: index.toString(),
        })
      },

      seedOf: (splitIndex: number) => splitLinkKey(masterSecret, splitIndex).seed,

      /** The same account on another device. */
      onNewDevice: () => openDevice(tag, masterSecret, signer),
    }

    const transactionOf = (event: Awaited<ReturnType<typeof transfers>>[number]) =>
      scannedRow({
        action: event.from === address.toString() ? "send" : "receive",
        txHash: event.txHash,
        from: event.senderTag ?? event.from,
        to: event.recipientTag ?? event.to,
        senderL2Address: event.from,
        recipientL2Address: event.to,
        token: { ...token, name: token.symbol, logo: "" },
        timestamp: Date.now(),
        blockNumber: event.blockNumber,
        requestId: event.requestId,
        amountAtomic: BigInt(event.amount),
        networkId,
      })

    return person
  }

  /** `row` with what payers said under its id. Anyone with the link can write there. */
  async function withReports(row: StoredRequest): Promise<StoredRequest> {
    let answered = row
    const [answers] = await readAnswers(node, contractService, [row.id])
    for (const { bytes } of answers!) {
      const answer = decodeRequestMessage(bytes)
      if (answer?.type === "paidAnotherWay") {
        const claim = { type: "claimPaid", method: answer.method, at: Date.now() } as const
        answered = requestTransition(answered, claim, "pending") ?? answered
      }
    }
    return answered
  }

  // ---- People without one ----

  /** Someone who opens the link of request `id` in a browser, with no account and no wallet. */
  async function payerWithoutAccount(id: string) {
    const wallet = await additionalWallet({ node, contractService }, `pxe-payer-${Fr.random()}`)
    await registerSponsorFpc(wallet, { ...sponsor, ...voucherRail })
    const address = await registerPayerKey(wallet, id)
    const uses = Contract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet).methods.get_subscription_uses!
    const as = { from: NO_FROM as typeof NO_FROM, additionalScopes: [address] }
    return {
      send: async (label: string, outgoing: Outgoing) => {
        const sponsored = { wallet, address, rail: voucherRail }
        return send(sponsored, label, await callsOf(sponsored, Fr.ZERO, outgoing), outgoing)
      },
      isDeployed: async () => (await node.getContract(address)) !== undefined,
      vouchersLeft: async () =>
        Number((await uses(address, voucherRail.railId).simulate(as)).result),
    }
  }

  /** The key request `id` gives its payer: an address with no contract behind it. */
  async function registerPayerKey(wallet: ObsidionWalletTest, id: string): Promise<AztecAddress> {
    const keys = await deriveKeys(requestPayerSecret(id))
    return (await wallet.pxe.registerAccount(keys, Fr.ZERO)).address
  }

  /** Someone with only an Ethereum wallet sends tokens to `sipa`, and the relayer sweeps them. */
  async function payFromEthereum(sipa: SelfResolvedSipa, amountAtomic: bigint) {
    const l1Token = l1Deployment.testToken as Address
    const relayer = relayerWallet.account!.address
    const fee = await readDepositFee(publicClient, {
      forwardingTable: l1Deployment.forwardingTable,
      token: l1Token,
      rowKey: l1Deployment.depositSIPAFactory,
    })
    const payer = privateKeyToAccount(generatePrivateKey())
    const wallet = createWalletClient({
      account: payer,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })
    await mined(
      relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: foundry,
        to: payer.address,
        value: parseEther("1"),
      }),
    )
    await mintTestTokens(relayerWallet, publicClient, l1Token, payer.address, amountAtomic + fee)
    await mined(
      wallet.writeContract({
        address: l1Token,
        abi: erc20Abi,
        functionName: "transfer",
        args: [sipa.sipaAddress, amountAtomic + fee],
      }),
    )
    const sweep = buildSipaSweepCall({
      deployed: false,
      sipaFactory: l1Deployment.depositSIPAFactory,
      sipa: sipa.sipaAddress,
      deployArgs: sipa.sipaArgs,
      sweepArgs: {
        token: l1Token,
        relayer,
        intentData: sipa.intent.intentData,
        proofs: sipa.intent.proofs,
      },
    })
    await mined(
      relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: foundry,
        ...sweep,
      }),
    )
  }

  async function mined(sent: Promise<`0x${string}`>) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash: await sent })
    if (receipt.status !== "success") throw new Error(`${receipt.transactionHash} reverted`)
  }

  // ---- Sponsored transactions ----

  async function callsOf(
    { wallet, address, rail }: Sponsored,
    masterSecret: Fr,
    { posts = [], split, vouchersFor = [] }: Outgoing,
  ): Promise<ContractFunctionInteraction[]> {
    const calls: ContractFunctionInteraction[] = []
    if (split) {
      const key = splitLinkKey(masterSecret, split.index)
      const parts = linkRecordPayloads({ version: split.version, bytes: encodeSplit(split.split) })
      calls.push(
        ...(await linkAnnounceInteractions(wallet, contractService, LinkKind.Split, key, parts)),
      )
    }
    calls.push(
      ...(await noticeboardPostInteractions(wallet, contractService, await Promise.all(posts))),
    )
    for (const id of vouchersFor) {
      const payer = await registerPayerKey(wallet, id)
      const from = { ...sponsor, ...rail }
      calls.push(giftVoucherInteraction(wallet, from, address, payer, voucherRail.railId))
    }
    return calls
  }

  async function hasAllowance({ wallet, address, rail }: Sponsored): Promise<boolean> {
    const { has_subscription } = Contract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet).methods
    const read = () => has_subscription!(address, rail.railId).simulate({ from: address })
    return Boolean((await wallet.atAnchor(read, { fresh: true })).value.result)
  }

  /** An account's first sponsored transaction, which proves its name and opens its allowance. */
  async function openAllowance(sponsored: Sponsored): Promise<void> {
    const { wallet, address, rail } = sponsored
    const nameHash = toBytes(keccak256(address.toBuffer()))
    const { witness } = await makeNameClaimWitness(address, nameHash, keccak256(nameHash))
    const [call] = await callsOf(sponsored, Fr.ZERO, { posts: [fillerPost()] })
    const payload = await buildClaimSubscribePayload({
      ...sponsor,
      railId: rail.railId,
      policy: rail.policy,
      user: address,
      innerCalls: [(await call!.request()).calls[0]!],
      gate: nameClaimGate(witness),
    })
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [address],
      fee: claimFpcSponsoredFee(rail.policy, []),
    })
  }

  async function send(
    { wallet, address, rail }: Sponsored,
    label: string,
    calls: ContractFunctionInteraction[],
    { vouchersFor = [] }: Outgoing,
  ): Promise<PublicShape> {
    const innerCalls = (await Promise.all(calls.map((c) => c.request()))).map((r) => r.calls[0]!)
    const payload = await buildClaimSponsorPayload({
      ...sponsor,
      railId: rail.railId,
      policy: rail.policy,
      user: address,
      innerCalls,
    })
    const payers = await Promise.all(vouchersFor.map((id) => registerPayerKey(wallet, id)))
    const as = {
      from: NO_FROM as typeof NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [address, ...payers],
    }
    const proof = process.env.BENCH ? await measureProof(wallet, payload, as) : undefined
    let gas: ClaimFpcMeasuredTx | undefined
    const fee = claimFpcSponsoredFee(rail.policy, innerCalls)
    const sent = await wallet.sendTx(
      payload,
      withClaimFpcGasCapture(payload, { ...as, fee }, (used) => (gas = used)),
    )
    const { txHash } = (sent as { receipt: { txHash: TxHash } }).receipt
    const seen = await inspectTransaction(txHash, node, gas)
    if (proof) measurements.push({ label, ...proof, daGas: seen.daGas!, l2Gas: seen.l2Gas! })
    return {
      nullifiers: seen.nullifierCount,
      noteHashes: seen.noteHashCount,
      privateLogs: seen.privateLogCount,
    }
  }

  /** The newest version of a split, as anyone with its link reads it. */
  async function readSplit(seed: Uint8Array): Promise<Split | undefined> {
    const record = await findLinkRecord(node, contractService, LinkKind.Split, seed)
    return record && decodeSplit(record.bytes)
  }

  return {
    networkId,
    token,
    units,
    payerWithoutAccount,
    payFromEthereum,

    /** Someone with a new account that holds `tag`, who has sent and received nothing. */
    person: (tag: string) =>
      openDevice(tag, Fr.random(), new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())),

    readSplit,

    printMeasurements() {
      if (measurements.length > 0) console.table(measurements)
    },
  }
}
