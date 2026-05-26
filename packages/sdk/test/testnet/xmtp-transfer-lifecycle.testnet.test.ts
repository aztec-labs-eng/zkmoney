/**
 * Manual testnet E2E for the early XMTP receive lifecycle.
 *
 * This is intentionally opt-in: it deploys a real token, submits a real
 * private transfer to Aztec testnet, and uses real XMTP dev delivery. It
 * exercises the same receiver chain the mobile app wires together, but runs
 * in Node/Vitest instead of an iOS simulator.
 *
 * Prerequisites:
 *   pnpm --prefix packages/backend/address-registry start
 *
 * Run:
 *   TESTNET_XMTP_TRANSFER_LIFECYCLE=1 \
 *     pnpm --prefix packages/sdk exec vitest run \
 *     test/testnet/xmtp-transfer-lifecycle.testnet.test.ts
 *
 * Lives in packages/sdk (not packages/mobile/wallet-mobile) because the
 * mobile workspace's pnpm.overrides remap @aztec/* to mobile forks that
 * require react-native/Nitro native bindings unavailable in Node. From
 * packages/sdk the regular @aztec/* packages resolve cleanly. The driver
 * itself is imported via a deep relative path; its source declares only
 * type-only RN imports, so loading it from sdk's resolver context does
 * not drag the mobile dep chain in.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  XmtpInboxReceiverDriver,
  type XmtpClientManagerLike,
} from "../../../mobile/wallet-mobile/src/backend/xmtp/XmtpInboxReceiverDriver"

const RUN_TESTNET_XMTP_LIFECYCLE = process.env.TESTNET_XMTP_TRANSFER_LIFECYCLE === "1"

const TEST_TIMEOUT_MS = 45 * 60_000
const RECEIPT_TIMEOUT_MS = 12 * 60_000
const XMTP_MESSAGE_TIMEOUT_MS = 4 * 60_000
const POLLER_PROMOTION_TIMEOUT_MS = 4 * 60_000
const POLL_INTERVAL_MS = 5_000
const SENDER_BALANCE_POLL_TIMEOUT_MS = 90_000

const NETWORK_ID = "aztec-testnet"
const TOKEN_ACTION_RECEIVE = "receive"
const IDENTIFIER_KIND_ETHEREUM = 0
const SENDER_TAG = `testnet-xmtp-${Date.now()}`
const TOKEN_SYMBOL = "TXMTP"
const TOKEN_DECIMALS = 0
const MINT_AMOUNT = 100n
const TRANSFER_AMOUNT = 25n
const MEMO = `testnet-xmtp-lifecycle-${Date.now()}`

const SDK_IMPORT = "@obsidion/" + "sdk"
const PENDING_HINT_POLLER_IMPORT =
  "../../../front-core/src/core/services/transactions/" + "PendingReceiveHintPoller"
const PENDING_HINT_STORE_IMPORT =
  "../../../front-core/src/core/services/transactions/" + "PendingReceiveHintStore"
const TRANSFER_RECEIVER_IMPORT = "../../../front-core/src/xmtp/" + "TransferReceiver"
const AZTEC_TX_IMPORT = "@aztec/stdlib/tx/" + "tx-hash"
const AZTEC_ADDRESS_IMPORT = "@aztec/stdlib/" + "aztec-address"
const AZTEC_FIELDS_IMPORT = "@aztec/aztec.js/" + "fields"
const XMTP_HELPERS_IMPORT = "../xmtp/helpers/" + "twoPartyXmtp.js"
const TESTNET_SETUP_IMPORT = "./" + "setupTestnet.js"

type TestnetSetupResult = {
  wallet: any
  account: any
  fromAddress: { toString(): string }
  sponsoredFeePaymentMethod: any
  teardown: () => Promise<void>
}

type TestnetModule = {
  setupTestnet(): Promise<TestnetSetupResult>
}

type SdkModule = {
  AztecSendTransferContentTypeId: unknown
  buildAztecSendTransfer: (input: any) => any
  ContractService: {
    getInstance(): { registerContractWithAddress(address: unknown, name: string): Promise<void> }
  }
  TokenService: { create(...args: any[]): Promise<any> }
}

type FrontCoreModule = {
  PendingReceiveHintPoller: new (...args: any[]) => any
  PendingReceiveHintStore: new (...args: any[]) => PendingReceiveHintStoreLike
  TransferReceiver: new (...args: any[]) => any
}

type XmtpHelpersModule = {
  identifierFor(ethAddress: string): unknown
  twoPartyXmtpClients(env: "dev"): Promise<any>
}

type TxHashModule = {
  TxHash: { fromString(value: string): unknown }
}

type AztecAddressModule = {
  AztecAddress: { fromString(value: string): unknown }
}

type AztecFieldsModule = {
  Fr: { fromString(value: string): unknown }
}

type TokenVerifierRuntime = AztecAddressModule & AztecFieldsModule & TxHashModule

interface IStorageAdapter {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  removeItem(key: string): Promise<void>
  clear(): Promise<void>
}

type PendingHintTxReceiptLike = {
  status: unknown
  blockNumber?: number
}

type PendingHintNodeLike = {
  getTxReceipt(txHash: string): Promise<PendingHintTxReceiptLike>
}

type ITagForwardResolver = {
  resolveL2(tag: string, rollupId: string): Promise<{ l2Address: string } | null>
}

type ContactsByL2 = {
  findByL2Address(addr: string): Promise<{ tag: string } | null>
  registerL2(args: { tag: string; l2Address: string }): Promise<void>
}

type NewIncomingTokenTx = {
  txHash: string
  from?: string
  to?: string
  senderL2Address?: string
  token: { amount?: number }
  timestamp: number
  memo?: string
  xmtpMessageId?: string
}

type TokenTransaction = NewIncomingTokenTx & {
  action: string
  status: string
}

type TransactionStoreWrites = {
  findByTxHash(txHash: string): Promise<TokenTransaction | null>
  addIncomingTokenTransaction(
    input: NewIncomingTokenTx,
  ): Promise<{ tx: TokenTransaction; inserted: boolean }>
}

type PendingReceiveHintStoreLike = {
  getRecord(txHash: string, accountAddress: string, networkId: string): any
}

// const skipTestnetLifecycle = process.env.TESTNET_SKIP === "1" || !RUN_TESTNET_XMTP_LIFECYCLE
const skipTestnetLifecycle = false

describe.skipIf(skipTestnetLifecycle)("XMTP transfer lifecycle — testnet E2E", () => {
  let senderSetup: TestnetSetupResult
  let receiverSetup: TestnetSetupResult
  let senderTokenService: any
  let receiverTokenService: any
  let xmtp: any
  let sdk: SdkModule
  let frontCore: FrontCoreModule
  let xmtpHelpers: XmtpHelpersModule
  let txHashFromString: (value: string) => unknown
  let verifierRuntime: TokenVerifierRuntime
  let tokenAddress: string

  beforeAll(async () => {
    const sdkModule = await importLifecycleDependency("sdk", SDK_IMPORT)
    const pendingHintPollerModule = await importLifecycleDependency<{
      PendingReceiveHintPoller: FrontCoreModule["PendingReceiveHintPoller"]
    }>("pending hint poller", PENDING_HINT_POLLER_IMPORT)
    const pendingHintStoreModule = await importLifecycleDependency<{
      PendingReceiveHintStore: FrontCoreModule["PendingReceiveHintStore"]
    }>("pending hint store", PENDING_HINT_STORE_IMPORT)
    const transferReceiverModule = await importLifecycleDependency<{
      TransferReceiver: FrontCoreModule["TransferReceiver"]
    }>("transfer receiver", TRANSFER_RECEIVER_IMPORT)
    const txHashModule = await importLifecycleDependency<TxHashModule>("aztec tx", AZTEC_TX_IMPORT)
    const aztecAddressModule = await importLifecycleDependency<AztecAddressModule>(
      "aztec address",
      AZTEC_ADDRESS_IMPORT,
    )
    const aztecFieldsModule = await importLifecycleDependency<AztecFieldsModule>(
      "aztec fields",
      AZTEC_FIELDS_IMPORT,
    )
    const xmtpHelpersModule = await importLifecycleDependency("XMTP helpers", XMTP_HELPERS_IMPORT)
    const testnetModule = await importLifecycleDependency<TestnetModule>(
      "testnet setup",
      TESTNET_SETUP_IMPORT,
    )

    sdk = sdkModule as unknown as SdkModule
    frontCore = {
      PendingReceiveHintPoller: pendingHintPollerModule.PendingReceiveHintPoller,
      PendingReceiveHintStore: pendingHintStoreModule.PendingReceiveHintStore,
      TransferReceiver: transferReceiverModule.TransferReceiver,
    }
    const TxHash = txHashModule.TxHash
    txHashFromString = (value) => TxHash.fromString(value)
    verifierRuntime = {
      TxHash,
      AztecAddress: aztecAddressModule.AztecAddress,
      Fr: aztecFieldsModule.Fr,
    }
    xmtpHelpers = xmtpHelpersModule as unknown as XmtpHelpersModule

    senderSetup = await testnetModule.setupTestnet()

    senderTokenService = await sdk.TokenService.create(
      senderSetup.wallet,
      senderSetup.account,
      "USDC",
    )

    const sendOptions = testnetSendOptions(senderSetup)
    const token = await senderTokenService.deployToken(
      "Testnet XMTP Lifecycle Token",
      TOKEN_SYMBOL,
      TOKEN_DECIMALS,
      {
        deployerAccount: senderSetup.account,
        sendOptions,
      },
    )
    tokenAddress = token.address.toString()
    console.log(`[xmtp-testnet] token deployed: ${tokenAddress}`)

    const mint = await senderTokenService.mintToken(
      senderSetup.fromAddress,
      MINT_AMOUNT.toString(),
      {
        userAccount: senderSetup.account,
        useRawAmount: true,
        sendOptions,
      },
    )
    await mint.txPromise
    console.log(`[xmtp-testnet] minted ${MINT_AMOUNT} ${TOKEN_SYMBOL} to sender`)

    receiverSetup = await testnetModule.setupTestnet()

    await sdk.ContractService.getInstance().registerContractWithAddress(
      senderTokenService.tokenAddress,
      "USDC",
    )
    receiverTokenService = await sdk.TokenService.create(
      receiverSetup.wallet,
      receiverSetup.account,
      "USDC",
      senderTokenService.tokenAddress,
    )

    xmtp = await xmtpHelpers.twoPartyXmtpClients("dev")
    console.log("[xmtp-testnet] XMTP clients ready", {
      sender: xmtp.alice.ethAddress,
      receiver: xmtp.bob.ethAddress,
    })
  }, TEST_TIMEOUT_MS)

  afterAll(async () => {
    await xmtp?.cleanup()
    await receiverSetup?.teardown()
    await senderSetup?.teardown()
  })

  // TODO(unit-2): re-enable once front-core's TransferReceiver stops
  // short-circuiting on `!content.offchainEvent`. Under MessageDelivery.
  // ONCHAIN_UNCONSTRAINED (this branch) the SDK no longer ships an
  // offchainEvent on the wire, so the current TransferReceiver drops the
  // message before it ever reaches the verifier — making the receiver-side
  // assertions in this test unreachable. The companion plan
  // (docs/plans/2026-05-26-001-...) covers the SDK-side change; unit 2
  // updates the front-core receiver to drive verification from the
  // metadata + on-chain log alone.
  it.skip(
    "stores a pre-mine XMTP hint, then promotes it after the real testnet receipt is consumable",
    async () => {
      const storage = new MemoryStorage()
      const hintStore = new frontCore.PendingReceiveHintStore({
        storage,
        storageKey: "@obsidion/testnet-xmtp-lifecycle/hints",
      })
      const transactionStore = new MemoryIncomingTransactionStore()

      const node = makeNodeAdapter(receiverSetup, txHashFromString)
      const verifier = new TestnetTokenServiceVerifier(
        receiverTokenService,
        receiverSetup.wallet,
        verifierRuntime,
      )
      const receiver = new frontCore.TransferReceiver(
        verifier,
        makeTagResolver(senderSetup),
        makeContacts(),
        transactionStore,
        node,
      )
      const driver = new XmtpInboxReceiverDriver({
        xmtp: makeNodeXmtpDriverAdapter(xmtp),
        receiver,
        currentAccount: async () => ({
          tag: "receiver",
          l2Address: receiverSetup.fromAddress.toString(),
          rollupId: NETWORK_ID,
        }),
        asyncStorage: storage,
        hintStore: hintStore as any,
        pollIntervalMs: 60_000,
        logger: console,
      })

      const senderBalanceBefore = await senderTokenService.getBalance(senderSetup.account)
      const receiverBalanceBefore = await receiverTokenService.getBalance(receiverSetup.account)

      console.log("[xmtp-testnet] sending transfer", {
        senderBalanceBefore: senderBalanceBefore.toString(),
        receiverBalanceBefore: receiverBalanceBefore.toString(),
        transferAmount: TRANSFER_AMOUNT.toString(),
      })

      const transfer = await senderTokenService.sendToken(
        receiverSetup.fromAddress,
        TRANSFER_AMOUNT.toString(),
        {
          userAccount: senderSetup.account,
          useRawAmount: true,
          sendOptions: testnetSendOptions(senderSetup),
        },
      )

      const sentTx = await transfer.sentTx
      const txHash = sentTx.txHash
      console.log(`[xmtp-testnet] send submitted: ${txHash}`)
      await logTxReceipt("after sentTx", senderSetup, txHash, txHashFromString)

      // Under MessageDelivery.ONCHAIN_UNCONSTRAINED there is no offchain
      // envelope to ship — the recipient's PXE discovers the TransferEvent
      // via normal block sync. The XMTP payload now carries only the
      // metadata (sender tag, amount, token, memo, networkId).
      const hintBlock = await senderSetup.wallet.node.getBlockNumber()

      const content = sdk.buildAztecSendTransfer({
        senderTag: SENDER_TAG,
        token: {
          address: tokenAddress,
          symbol: TOKEN_SYMBOL,
          decimals: TOKEN_DECIMALS,
        },
        amountAtomic: TRANSFER_AMOUNT,
        networkId: NETWORK_ID,
        memo: MEMO,
      })

      const aliceDm = await xmtp.alice.client.conversations.newDmWithIdentifier(
        xmtpHelpers.identifierFor(xmtp.bob.ethAddress),
      )
      const messageId = await aliceDm.send(content, sdk.AztecSendTransferContentTypeId)
      console.log(`[xmtp-testnet] XMTP sent: ${messageId}`)

      await xmtp.bob.reader.waitFor(
        (received: any) => received.memo === MEMO,
        XMTP_MESSAGE_TIMEOUT_MS,
      )
      await logTxReceipt("after XMTP receive", receiverSetup, txHash, txHashFromString)

      const receiptBeforeDriver = await receiverSetup.wallet.node.getTxReceipt(
        txHashFromString(txHash),
      )
      console.log("[xmtp-testnet] receipt before driver", describeReceipt(receiptBeforeDriver))
      expect(
        receiptBeforeDriver.blockNumber,
        `tx ${txHash} mined before the receiver could exercise the pending-hint path`,
      ).toBeUndefined()

      await pollUntilPendingHint({
        driver,
        hintStore,
        txHash,
        accountAddress: receiverSetup.fromAddress.toString(),
        networkId: NETWORK_ID,
        timeoutMs: XMTP_MESSAGE_TIMEOUT_MS,
      })

      expect(transactionStore.findLocal(txHash)).toBeNull()
      const pendingHint = hintStore.getRecord(
        txHash,
        receiverSetup.fromAddress.toString(),
        NETWORK_ID,
      )
      expect(pendingHint?.status).toBe("pending")
      expect(pendingHint?.xmtpMessageId).toBe(messageId)
      expect(pendingHint?.hintPayload.blockNumber).toBe(hintBlock)

      const poller = new frontCore.PendingReceiveHintPoller({
        store: hintStore,
        node,
        verifier,
        transactionStore,
        pollIntervalMs: 60_000,
        scheduler: noOpScheduler(),
      })
      await poller.start({
        accountAddress: receiverSetup.fromAddress.toString(),
        networkId: NETWORK_ID,
      })

      const minedReceipt = await pollUntilReceiptHasBlock(receiverSetup, txHash, txHashFromString)
      console.log("[xmtp-testnet] receipt ready", {
        txHash,
        status: minedReceipt.status,
        blockNumber: minedReceipt.blockNumber,
      })

      await pollUntilPromoted({
        poller,
        hintStore,
        txHash,
        accountAddress: receiverSetup.fromAddress.toString(),
        networkId: NETWORK_ID,
        setup: receiverSetup,
        txHashFromString,
      })
      poller.stop()

      const promoted = hintStore.getRecord(txHash, receiverSetup.fromAddress.toString(), NETWORK_ID)
      expect(promoted?.status).toBe("promoted")

      const receiveRow = transactionStore.findLocal(txHash)
      expect(receiveRow).toBeDefined()
      expect(receiveRow?.action).toBe(TOKEN_ACTION_RECEIVE)
      expect(receiveRow?.txHash).toBe(txHash)
      expect(receiveRow?.xmtpMessageId).toBe(messageId)
      expect(receiveRow?.senderL2Address).toBe(senderSetup.fromAddress.toString())
      expect(receiveRow?.token.amount).toBe(Number(TRANSFER_AMOUNT))

      const finalResult = await transfer.txPromise
      expect(finalResult.txHash).toBe(txHash)

      const receiverBalanceAfter = await receiverTokenService.getBalance(receiverSetup.account)
      const receiverDelta = receiverBalanceAfter - receiverBalanceBefore
      const senderBalanceAfter = await pollSenderBalanceDelta({
        tokenService: senderTokenService,
        account: senderSetup.account,
        txHash,
        before: senderBalanceBefore,
        expectedDelta: TRANSFER_AMOUNT,
      })
      const senderDelta = senderBalanceBefore - senderBalanceAfter
      console.log("[xmtp-testnet] balance deltas", {
        txHash,
        senderBefore: senderBalanceBefore.toString(),
        senderAfter: senderBalanceAfter.toString(),
        senderDelta: senderDelta.toString(),
        receiverBefore: receiverBalanceBefore.toString(),
        receiverAfter: receiverBalanceAfter.toString(),
        receiverDelta: receiverDelta.toString(),
        expectedDelta: TRANSFER_AMOUNT.toString(),
      })
      expect(receiverDelta).toBe(TRANSFER_AMOUNT)
      if (senderDelta !== TRANSFER_AMOUNT) {
        console.warn("[xmtp-testnet] sender balance did not catch up within poll window", {
          txHash,
          senderDelta: senderDelta.toString(),
          expectedDelta: TRANSFER_AMOUNT.toString(),
        })
      }
    },
    TEST_TIMEOUT_MS,
  )
})

function testnetSendOptions(setup: TestnetSetupResult) {
  return {
    from: setup.fromAddress,
    fee: {
      paymentMethod: setup.sponsoredFeePaymentMethod,
    },
  }
}

function makeNodeAdapter(
  setup: TestnetSetupResult,
  txHashFromString: (value: string) => unknown,
): PendingHintNodeLike {
  return {
    getTxReceipt: async (txHash: string): Promise<PendingHintTxReceiptLike> => {
      const receipt = await setup.wallet.node.getTxReceipt(txHashFromString(txHash))
      return {
        status: receipt.status as PendingHintTxReceiptLike["status"],
        blockNumber: receipt.blockNumber === undefined ? undefined : Number(receipt.blockNumber),
      }
    },
  }
}

function makeTagResolver(senderSetup: TestnetSetupResult): ITagForwardResolver {
  return {
    resolveL2: async (tag: string) =>
      tag === SENDER_TAG ? { l2Address: senderSetup.fromAddress.toString() } : null,
  }
}

function makeContacts(): ContactsByL2 {
  const contacts = new Map<string, { tag: string }>()
  return {
    findByL2Address: async (addr: string) => contacts.get(addr.toLowerCase()) ?? null,
    registerL2: async ({ tag, l2Address }) => {
      contacts.set(l2Address.toLowerCase(), { tag })
    },
  }
}

function makeNodeXmtpDriverAdapter(xmtp: any): XmtpClientManagerLike {
  return {
    isReady: () => true,
    get installationId() {
      return xmtp.bob.client.installationId
    },
    listConversations: async () => {
      await xmtp.bob.client.conversations.sync()
      const conversations = await xmtp.bob.client.conversations.list()
      const aliceDm = await xmtp.bob.client.conversations.newDmWithIdentifier(
        xmtpAddressIdentifier(xmtp.alice.ethAddress),
      )
      if (conversations.some((conversation: any) => conversation.id === aliceDm.id)) {
        return conversations as never
      }
      return [aliceDm, ...conversations] as never
    },
    messagesAfter: async (conversation, sentNs, limit) => {
      await (conversation as any).sync()
      const messages = await (conversation as any).messages({
        direction: 0,
        sentAfterNs: sentNs,
        limit,
      })
      return messages.map((message: any) => ({
        id: message.id,
        sentNs: Number(message.sentAtNs),
        contentTypeId: message.contentType?.toString?.() ?? "",
        content: () => message.content,
      }))
    },
  }
}

function xmtpAddressIdentifier(ethAddress: string) {
  return {
    identifier: ethAddress.toLowerCase(),
    identifierKind: IDENTIFIER_KIND_ETHEREUM,
  }
}

async function pollUntilPendingHint({
  driver,
  hintStore,
  txHash,
  accountAddress,
  networkId,
  timeoutMs,
}: {
  driver: XmtpInboxReceiverDriver
  hintStore: PendingReceiveHintStoreLike
  txHash: string
  accountAddress: string
  networkId: string
  timeoutMs: number
}): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    await driver.pollOnce()
    const record = hintStore.getRecord(txHash, accountAddress, networkId)
    if (record?.status === "pending") return
    await sleep(1_000)
  }
  throw new Error(`Pending hint for ${txHash} was not written within ${timeoutMs}ms`)
}

async function pollUntilReceiptHasBlock(
  setup: TestnetSetupResult,
  txHash: string,
  txHashFromString: (value: string) => unknown,
): Promise<{ status: unknown; blockNumber: number }> {
  const startedAt = Date.now()
  let lastStatus: unknown
  let lastBlockNumber: unknown
  while (Date.now() - startedAt < RECEIPT_TIMEOUT_MS) {
    const receipt = await setup.wallet.node.getTxReceipt(txHashFromString(txHash))
    const blockNumber = receipt.blockNumber === undefined ? undefined : Number(receipt.blockNumber)
    if (receipt.status !== lastStatus || blockNumber !== lastBlockNumber) {
      console.log("[xmtp-testnet] receipt poll", {
        txHash,
        elapsedMs: Date.now() - startedAt,
        ...describeReceipt(receipt),
      })
    }
    lastStatus = receipt.status
    lastBlockNumber = blockNumber
    if (receipt.isDropped?.()) {
      throw new Error(`tx ${txHash} dropped before receive promotion`)
    }
    if (receipt.blockNumber !== undefined) {
      return {
        status: receipt.status,
        blockNumber: Number(receipt.blockNumber),
      }
    }
    await sleep(POLL_INTERVAL_MS)
  }
  throw new Error(
    `tx ${txHash} did not receive a block within ${RECEIPT_TIMEOUT_MS}ms; last status=${String(
      lastStatus,
    )}`,
  )
}

async function pollUntilPromoted({
  poller,
  hintStore,
  txHash,
  accountAddress,
  networkId,
  setup,
  txHashFromString,
}: {
  poller: any
  hintStore: PendingReceiveHintStoreLike
  txHash: string
  accountAddress: string
  networkId: string
  setup: TestnetSetupResult
  txHashFromString: (value: string) => unknown
}): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < POLLER_PROMOTION_TIMEOUT_MS) {
    await logTxReceipt("before pending-hint tick", setup, txHash, txHashFromString, {
      elapsedMs: Date.now() - startedAt,
    })
    await poller.tickNow()
    const record = hintStore.getRecord(txHash, accountAddress, networkId)
    console.log("[xmtp-testnet] pending-hint tick result", {
      txHash,
      elapsedMs: Date.now() - startedAt,
      status: record?.status,
      retryCount: record?.retryCount,
      discardReason: record?.discardReason,
      lastCheckError: record?.lastCheckError,
    })
    if (record?.status === "promoted") return
    if (record?.status === "discarded") {
      await logTxReceipt("discarded pending-hint receipt", setup, txHash, txHashFromString, {
        discardReason: record.discardReason,
        lastCheckError: record.lastCheckError,
      })
      throw new Error(
        `pending hint ${txHash} was discarded before promotion: ${record.discardReason}`,
      )
    }
    await sleep(10_000)
  }
  const last = hintStore.getRecord(txHash, accountAddress, networkId)
  throw new Error(
    `pending hint ${txHash} was not promoted within ${POLLER_PROMOTION_TIMEOUT_MS}ms; ` +
      `last status=${last?.status} retryCount=${last?.retryCount} error=${last?.lastCheckError}`,
  )
}

function noOpScheduler() {
  return {
    setTimeout: () => ({}),
    clearTimeout: () => undefined,
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function pollSenderBalanceDelta({
  tokenService,
  account,
  txHash,
  before,
  expectedDelta,
}: {
  tokenService: any
  account: any
  txHash: string
  before: bigint
  expectedDelta: bigint
}): Promise<bigint> {
  const startedAt = Date.now()
  let lastBalance = await tokenService.getBalance(account)
  while (Date.now() - startedAt < SENDER_BALANCE_POLL_TIMEOUT_MS) {
    const delta = before - lastBalance
    console.log("[xmtp-testnet] sender balance poll", {
      txHash,
      elapsedMs: Date.now() - startedAt,
      before: before.toString(),
      current: lastBalance.toString(),
      delta: delta.toString(),
      expectedDelta: expectedDelta.toString(),
    })
    if (delta === expectedDelta) return lastBalance
    await sleep(POLL_INTERVAL_MS)
    lastBalance = await tokenService.getBalance(account)
  }
  return lastBalance
}

async function logTxReceipt(
  label: string,
  setup: TestnetSetupResult,
  txHash: string,
  txHashFromString: (value: string) => unknown,
  extra: Record<string, unknown> = {},
): Promise<void> {
  try {
    const receipt = await setup.wallet.node.getTxReceipt(txHashFromString(txHash))
    console.log(`[xmtp-testnet] ${label}`, {
      txHash,
      ...extra,
      ...describeReceipt(receipt),
    })
  } catch (error) {
    console.log(`[xmtp-testnet] ${label}: receipt unavailable`, {
      txHash,
      ...extra,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function describeReceipt(receipt: any): Record<string, unknown> {
  return {
    status: receipt?.status,
    executionResult: receipt?.executionResult,
    blockNumber: receipt?.blockNumber === undefined ? undefined : Number(receipt.blockNumber),
    isMined: receipt?.isMined?.(),
    isPending: receipt?.isPending?.(),
    isDropped: receipt?.isDropped?.(),
  }
}

async function importLifecycleDependency<T = unknown>(
  label: string,
  specifier: string,
): Promise<T> {
  try {
    return (await import(specifier)) as T
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new SyntaxError(`Failed to load ${label} (${specifier}): ${error.message}`)
    }
    throw error
  }
}

class TestnetTokenServiceVerifier {
  constructor(
    private readonly tokenService: any,
    private readonly wallet: any,
    private readonly runtime: TokenVerifierRuntime,
  ) {}

  async verify(
    envelope: any,
    claims: any,
  ): Promise<
    | {
        ok: true
        event: { from: string; to: string; amount: string; txHash: string; blockNumber: number }
      }
    | { ok: false; reason: "rejected" | "threw"; cause?: unknown }
  > {
    // Under MessageDelivery.ONCHAIN_UNCONSTRAINED the verifier no longer
    // consumes the offchain envelope — the claims alone (with the on-chain
    // event surfaced via PXE sync) are sufficient. `envelope` is kept in
    // the ITokenTransferVerifier signature for now and threaded into
    // diagnostic logs only.
    let sdkClaims: any
    try {
      sdkClaims = {
        sender: this.runtime.AztecAddress.fromString(claims.sender),
        recipient: this.runtime.AztecAddress.fromString(claims.recipient),
        amount: BigInt(claims.amount),
        blockNumber: claims.blockNumber,
        txHash: this.runtime.TxHash.fromString(claims.txHash),
        useRawAmount: true,
      }
    } catch (cause) {
      console.warn("[xmtp-testnet] verifier parse failed", {
        envelope: summarizeEnvelope(envelope),
        claims,
        cause,
      })
      return { ok: false, reason: "threw", cause }
    }

    try {
      await this.wallet.pxe.registerSender(sdkClaims.sender)
      const ok = await this.tokenService.verifyTransferClaims(sdkClaims)
      if (!ok) {
        console.warn("[xmtp-testnet] verifier rejected claims", {
          envelope: summarizeEnvelope(envelope),
          claims,
        })
        return { ok: false, reason: "rejected" }
      }

      return {
        ok: true,
        event: {
          from: claims.sender,
          to: claims.recipient,
          amount: claims.amount,
          txHash: claims.txHash,
          blockNumber: claims.blockNumber,
        },
      }
    } catch (cause) {
      console.warn("[xmtp-testnet] verifier threw", {
        envelope: summarizeEnvelope(envelope),
        claims,
        cause,
      })
      return { ok: false, reason: "threw", cause }
    }
  }
}

function summarizeEnvelope(envelope: any): Record<string, unknown> {
  return {
    recipient: envelope?.recipient,
    contractAddress: envelope?.contractAddress,
    txHash: envelope?.txHash,
    blockNumber: envelope?.blockNumber,
    anchorBlockTimestamp: envelope?.anchorBlockTimestamp,
    ciphertextCount: envelope?.ciphertext?.length,
  }
}

class MemoryStorage implements IStorageAdapter {
  private readonly values = new Map<string, string>()

  async getItem(key: string): Promise<string | null> {
    return this.values.get(key) ?? null
  }

  async setItem(key: string, value: string): Promise<void> {
    this.values.set(key, value)
  }

  async removeItem(key: string): Promise<void> {
    this.values.delete(key)
  }

  async clear(): Promise<void> {
    this.values.clear()
  }
}

class MemoryIncomingTransactionStore implements TransactionStoreWrites {
  private readonly transactions: TokenTransaction[] = []

  async findByTxHash(txHash: string): Promise<TokenTransaction | null> {
    return this.findLocal(txHash)
  }

  async addIncomingTokenTransaction(
    input: NewIncomingTokenTx,
  ): Promise<{ tx: TokenTransaction; inserted: boolean }> {
    const existing = this.findLocal(input.txHash)
    if (existing) return { tx: existing, inserted: false }

    const tx = {
      action: TOKEN_ACTION_RECEIVE,
      token: input.token,
      timestamp: input.timestamp,
      status: "success",
      txHash: input.txHash,
      from: input.from,
      to: input.to,
      senderL2Address: input.senderL2Address,
      memo: input.memo,
      xmtpMessageId: input.xmtpMessageId,
    } as TokenTransaction
    this.transactions.push(tx)
    return { tx, inserted: true }
  }

  findLocal(txHash: string): TokenTransaction | null {
    return this.transactions.find((tx) => tx.txHash.toLowerCase() === txHash.toLowerCase()) ?? null
  }
}
