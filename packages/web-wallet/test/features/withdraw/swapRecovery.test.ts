/**
 * The web side of the swap escrow exits: who is offered them and on what grounds, and how each is
 * wired — the channel it signs over, the address it pays, and for a recovery the account, salt and
 * passkey it opens the escrow's commitment with. The calls and the store write belong to
 * front-core's `runSwapEscrowExecute` / `runSwapEscrowRecovery`; the recovery runs for real only
 * where the wiring must open a real commitment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testPage, testCore, closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"
import { finalizationRequestOf } from "../../support/finalizationRequest"
import { ExecutionRevertedError, pad, toHex, type Address, type Hex } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"

const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const TYPED = `0x${"55".repeat(20)}` as Address
const WALLET = `0x${"44".repeat(20)}` as Address
const TOKEN = `0x${"22".repeat(20)}` as Address
const ACCOUNT = `0x${"ac".repeat(20)}` as Address
const OTHER_ACCOUNT = `0x${"bc".repeat(20)}` as Address
const FACTORY = `0x${"fa".repeat(20)}` as Address
const HASH = `0x${"ab".repeat(32)}` as Hex
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const NONCE = `0x${"77".repeat(32)}` as Hex
const RELAYER_TIP = 5n * 10n ** 18n
/** What the escrow holds, and what its sent run or recovery logs. */
const HELD = 210n * 10n ** 18n
const LOGGED = { txHash: HASH, blockNumber: 210n, logIndex: 0 }
const RECOVERED = { ...LOGGED, target: RECIPIENT, token: TOKEN, amount: HELD }
const CHAIN_NOW = 1_700_000_000n
const SECRET = { toString: () => `0x${"11".repeat(32)}` }
const PASSKEY_KEY = { qx: `0x${"01".repeat(32)}` as Hex, qy: `0x${"02".repeat(32)}` as Hex }
const AUTH = {
  r: `0x${"03".repeat(32)}` as Hex,
  s: `0x${"04".repeat(32)}` as Hex,
  challengeIndex: 1n,
  typeIndex: 2n,
  authenticatorData: "0x" as Hex,
  clientDataJSON: "{}",
}

const h = vi.hoisted(() => ({
  runSwapEscrowExecute: vi.fn(),
  runSwapEscrowRecovery: vi.fn(),
  runStablecoinPayoutRecovery: vi.fn(),
  buildBurnReleaseArgs: vi.fn(),
  injectedWalletChannel: vi.fn(),
  desktopBridgeChannel: vi.fn(),
  sessionSwapRecoverer: vi.fn(),
  oxideAccountPasskey: vi.fn(),
  provider: { kind: "webauthn" },
  getCode: vi.fn(),
  readAuthKeys: vi.fn(),
  sign: vi.fn(),
  signMessage: vi.fn(),
  connected: { current: "" as string },
  sendTransaction: vi.fn(),
  bridgeActive: { current: false },
  executedLog: vi.fn(),
  releaseIn: vi.fn(),
  finalizationPortal: { current: undefined as unknown },
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  L1SwapEscrowReader: class {
    constructor(public client: unknown, public config: unknown) {}
    async tokenBalance() {
      return HELD
    }
    async isDeployed() {
      return true
    }
    async executedLog(...args: unknown[]) {
      return h.executedLog(...args)
    }
    async logsIn() {
      return { executed: LOGGED, recovered: RECOVERED }
    }
  },
  L1WithdrawalFinalizationReader: class {
    constructor(_client: unknown, config: { portal: unknown }) {
      h.finalizationPortal.current = config.portal
    }
    async releaseIn(...args: unknown[]) {
      return h.releaseIn(...args)
    }
  },
  decodePaylinkInline: () => ({ secret: SECRET }),
  buildBurnReleaseArgs: h.buildBurnReleaseArgs,
}))
const fakeAuth = () => ({
  sessionKeys: async () => ({ secretKey: SECRET, authProvider: h.provider }),
})
vi.mock("../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/oxideTuple")>()),
  l1PublicClient: () => ({
    kind: "public-client",
    getBlock: async () => ({ timestamp: CHAIN_NOW }),
  }),
}))
vi.mock("../../../../wallet-features/src/flows/withdraw/withdrawGateway", () => ({
  sessionSwapRecoverer: h.sessionSwapRecoverer,
}))

const { swapExitReasonFor } = await import("@obsidion/front-core")
const { activeNamespace, switchSession } = await import("../../../src/session/session")
const { pageSessionDeps } = await import("../../../src/app/sessionDeps")
type Session = import("@obsidion/front-core").Session
afterEach(closeTestSession)
const {
  executeSwapWithdrawal,
  executorReleaseRuns,
  recoverExecutorWithdrawal,
  recoverStablecoinPayout,
  recoverSwapWithdrawal,
  SWAP_EXIT_RAILS,
} = await import("@obsidion/wallet-features/flows/withdraw/swapRecovery")
const {
  SWAP_ESCROW_RECOVERY_DEADLINE_S,
  SWAP_STUCK_THRESHOLD_MS,
  deriveStablecoinPayoutRecoverySalt,
  deriveSwapEscrowRecoverySalt,
  hideOwnAccount,
  runSwapEscrowExecute: runExecuteForReal,
  runSwapEscrowRecovery: runRecoveryForReal,
} = await import("@obsidion/front-core")
const { predictSwapEscrow, stablecoinUserPayload, swapRouteForOutput } = await import(
  "@obsidion/sdk"
)
const { encodeMultiStepPayload } = await import("@obsidion/l1-contracts/multi_step/index.js")
const { deriveRecoveryCommitment } = await import(
  "@obsidion/l1-contracts/sipa_recovery_commitment.js"
)
const { EthAddress } = await import("@aztec-labs/foundation/eth-address")

/** The front-core runners the exits call, as the suite's fakes. */
const RAILS = {
  ...SWAP_EXIT_RAILS,
  runSwapEscrowExecute: h.runSwapEscrowExecute,
  runSwapEscrowRecovery: h.runSwapEscrowRecovery,
  runStablecoinPayoutRecovery: h.runStablecoinPayoutRecovery,
  createOxideL1Reader: () => ({ getCode: h.getCode, readAuthKeys: h.readAuthKeys } as never),
  oxideAccountPasskey: h.oxideAccountPasskey,
}

/**
 * Sends `page`'s L1 exits over the suite's channels, which hide ACCOUNT as the page's do, and signs
 * a visitor's over its wallet.
 */
function fakeL1(page: Session["page"]) {
  const exits = hideOwnAccount(
    {
      viaHelperPage: () => h.bridgeActive.current,
      walletChannel: h.injectedWalletChannel,
      helperPageChannel: h.desktopBridgeChannel,
      helperPageTransfer: async () => HASH,
    },
    async () => ACCOUNT,
  )
  vi.spyOn(page.platform.l1, "viaHelperPage").mockImplementation(exits.viaHelperPage)
  vi.spyOn(page.platform.l1, "walletChannel").mockImplementation(exits.walletChannel)
  vi.spyOn(page.platform.l1, "helperPageChannel").mockImplementation(exits.helperPageChannel)
  vi.spyOn(page.platform.l1Wallet, "clients").mockImplementation(
    async () =>
      ({
        walletClient: { signMessage: h.signMessage },
        account: h.connected.current,
      } as never),
  )
}

/** The escrow a burn by `account` funded, and the recovery it commits to. */
const escrowFor = (account: Address) => {
  const recoveryCommitment = deriveRecoveryCommitment(
    deriveSwapEscrowRecoverySalt(SECRET, NONCE),
    EthAddress.fromString(account),
  ).toString() as Hex
  const escrow = predictSwapEscrow(FACTORY, {
    layout: "v2",
    args: {
      route: swapRouteForOutput("USDC"),
      recipient: RECIPIENT,
      daiForGas: 0n,
      minEthForGas: 0n,
      recoveryCommitment,
      relayerTip: RELAYER_TIP,
      nonce: NONCE,
    },
  })
  return { escrow, recoveryCommitment }
}
const ACCOUNT_ESCROW = escrowFor(ACCOUNT)

const NOW = 1_700_000_000_000

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "swapping",
  startTime: NOW - SWAP_STUCK_THRESHOLD_MS,
  phaseEnteredAt: NOW - SWAP_STUCK_THRESHOLD_MS,
  l2TxHash: L2_TX,
  swapOutput: "USDC",
  swapEscrow: ACCOUNT_ESCROW.escrow,
  swapEscrowFactory: FACTORY,
  swapEscrowLayout: "v2",
  swapNonce: NONCE,
  swapRecoveryCommitment: ACCOUNT_ESCROW.recoveryCommitment,
  swapRelayerTip: RELAYER_TIP.toString(),
  ...patch,
})

beforeEach(async () => {
  h.runSwapEscrowExecute.mockReset().mockResolvedValue(HASH)
  h.runSwapEscrowRecovery.mockReset().mockResolvedValue(RECOVERED)
  h.injectedWalletChannel.mockReset().mockResolvedValue({
    target: WALLET,
    kind: "injected",
    sendTransaction: h.sendTransaction,
    waitForReceipt: async () => true,
  })
  h.desktopBridgeChannel.mockReset().mockReturnValue({ target: TYPED, kind: "bridge" })
  h.sessionSwapRecoverer.mockReset().mockResolvedValue({ account: ACCOUNT, secret: SECRET })
  h.oxideAccountPasskey.mockReset().mockResolvedValue({ key: PASSKEY_KEY, sign: h.sign })
  h.getCode.mockReset().mockResolvedValue("0x01")
  h.readAuthKeys.mockReset().mockResolvedValue([{ key: PASSKEY_KEY, metadata: "0x" }])
  h.sign.mockReset().mockResolvedValue(AUTH)
  h.signMessage.mockReset().mockResolvedValue(`0x${"05".repeat(65)}`)
  h.connected.current = RECIPIENT
  h.sendTransaction.mockReset().mockResolvedValue(HASH)
  h.executedLog.mockReset().mockResolvedValue(undefined)
  h.releaseIn.mockReset().mockResolvedValue(undefined)
  h.finalizationPortal.current = undefined
  session = switchSession(
    activeNamespace(testCore().device),
    pageSessionDeps(testPage(fakeAuth(), { l1ChainId: 11155111, features: {} } as never, PRIMED)),
  )
  fakeL1(session.page)
  await session.withdrawals.create({ ...record(), networkId: "0xnet" })
  h.bridgeActive.current = false
})

const PRIMED = { tuple: { token: TOKEN } as never }
/** The session each test opens. */
let session: Session

describe("swapExitReasonFor", () => {
  it("always offers recovery to an escrow whose route cannot fill", () => {
    expect(swapExitReasonFor(record({ phase: "recoverable", phaseEnteredAt: NOW }), NOW)).toBe(
      "unswappable",
    )
  })
})

describe("executeSwapWithdrawal", () => {
  it("runs the escrow over the injected wallet and settles the session's record", async () => {
    h.runSwapEscrowExecute.mockImplementation(runExecuteForReal)
    await expect(executeSwapWithdrawal(record(), { session, from: WALLET }, RAILS)).resolves.toBe(
      HASH,
    )
    expect(h.injectedWalletChannel).toHaveBeenCalledWith(expect.objectContaining({ from: WALLET }))
    expect(h.sendTransaction).toHaveBeenCalledWith(FACTORY, expect.stringMatching(/^0x/))
    expect(await session.withdrawals.get(L2_TX)).toMatchObject({
      phase: "done",
      swapExecuteTxHash: HASH,
    })
  })
})

describe("recoverSwapWithdrawal", () => {
  it("opens the escrow's commitment and signs with the account's installed passkey", async () => {
    h.runSwapEscrowRecovery.mockImplementation(runRecoveryForReal)
    await expect(
      recoverSwapWithdrawal(record(), { session, from: WALLET }, RAILS),
    ).resolves.toMatchObject({ txHash: HASH, amount: HELD })
    expect(h.oxideAccountPasskey).toHaveBeenCalledWith(h.provider)
    expect(h.readAuthKeys).toHaveBeenCalledWith(ACCOUNT, 64)
    expect(h.sign).toHaveBeenCalledOnce()
    expect(h.sendTransaction).toHaveBeenCalledWith(
      ACCOUNT_ESCROW.escrow,
      expect.stringMatching(/^0x/),
    )
    const deadline = pad(toHex(CHAIN_NOW + SWAP_ESCROW_RECOVERY_DEADLINE_S)).slice(2)
    expect(h.sendTransaction.mock.calls[0]![1]).toContain(deadline)
    expect(await session.withdrawals.get(L2_TX)).toMatchObject({
      phase: "recovered",
      recoveryTarget: RECIPIENT,
    })
  })

  it("reads where the release logged on the portal the withdrawal burned on, and refuses an escrow that ran after it", async () => {
    // The relayer ran the escrow moments ago, before the tracker kept the release's place.
    const portal = `0x${"90".repeat(20)}` as Address
    const l1TxHash = `0x${"7e".repeat(32)}` as Hex
    const withdrawalId = `0x${"1d".repeat(32)}` as Hex
    const release = { blockNumber: 200n, logIndex: 4 }
    h.runSwapEscrowRecovery.mockImplementation(runRecoveryForReal)
    h.releaseIn.mockResolvedValue(release)
    h.executedLog.mockImplementation(async (_f, _e, after) => (after ? LOGGED : undefined))
    const ran = record({ l1TxHash, withdrawalId, deployment: { portal, l2Token: "0x01" } })
    await expect(
      recoverSwapWithdrawal(ran, { session, from: WALLET }, RAILS),
    ).rejects.toMatchObject({ code: "withdraw.escrowRan" })
    expect(h.finalizationPortal.current).toBe(portal)
    expect(h.releaseIn).toHaveBeenCalledWith(l1TxHash, withdrawalId)
    expect(h.executedLog).toHaveBeenCalledWith(FACTORY, ACCOUNT_ESCROW.escrow, release)
    expect(h.sendTransaction).not.toHaveBeenCalled()
  })

  it("refuses an account still on its bootstrap key before any transaction", async () => {
    h.runSwapEscrowRecovery.mockImplementation(runRecoveryForReal)
    h.getCode.mockResolvedValue("0x")
    await expect(
      recoverSwapWithdrawal(record(), { session, from: WALLET }, RAILS),
    ).rejects.toMatchObject({ code: "account.passkeyUnset" })
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.sendTransaction).not.toHaveBeenCalled()
  })

  describe("a paylink visitor's cash-out", () => {
    const LINK = "frag"
    // A cash-out whose escrow commits to the recipient, salted by the link secret.
    const visitor = () =>
      record({
        swapEscrow: escrowFor(RECIPIENT).escrow,
        swapRecoveryCommitment: escrowFor(RECIPIENT).recoveryCommitment,
      })

    it("is signed by the connected recipient wallet, with no account or passkey", async () => {
      h.runSwapEscrowRecovery.mockImplementation(runRecoveryForReal)
      await expect(
        recoverSwapWithdrawal(
          visitor(),
          {
            session,
            from: RECIPIENT,
            linkFragment: LINK,
          },
          RAILS,
        ),
      ).resolves.toMatchObject({ txHash: HASH })
      expect(h.signMessage).toHaveBeenCalledWith({
        account: RECIPIENT,
        message: { raw: expect.stringMatching(/^0x[0-9a-f]{64}$/) },
      })
      expect(h.sessionSwapRecoverer).not.toHaveBeenCalled()
      expect(h.oxideAccountPasskey).not.toHaveBeenCalled()
      expect(h.sendTransaction).toHaveBeenCalledWith(
        escrowFor(RECIPIENT).escrow,
        expect.stringMatching(/^0x/),
      )
      expect(await session.withdrawals.get(L2_TX)).toMatchObject({
        phase: "recovered",
        recoveryTarget: RECIPIENT,
      })
    })

    it("refuses to sign from any wallet but the recipient's", async () => {
      h.runSwapEscrowRecovery.mockImplementation(runRecoveryForReal)
      h.connected.current = OTHER_ACCOUNT
      await expect(
        recoverSwapWithdrawal(
          visitor(),
          {
            session,
            from: OTHER_ACCOUNT,
            linkFragment: LINK,
          },
          RAILS,
        ),
      ).rejects.toMatchObject({
        code: "withdraw.recoverySignerMismatch",
        data: { signer: RECIPIENT },
      })
      expect(h.signMessage).not.toHaveBeenCalled()
      expect(h.sendTransaction).not.toHaveBeenCalled()
    })

    it("has no desktop launcher path: the recipient's wallet must be in the browser", async () => {
      h.bridgeActive.current = true
      await expect(
        recoverSwapWithdrawal(visitor(), { session, linkFragment: LINK }, RAILS),
      ).rejects.toMatchObject({ code: "withdraw.linkRecoveryUnavailable" })
      expect(h.desktopBridgeChannel).not.toHaveBeenCalled()
    })
  })

  it("refuses a record without its escrow details before asking for the account", async () => {
    await expect(
      recoverSwapWithdrawal(record({ swapNonce: undefined }), { session }, RAILS),
    ).rejects.toMatchObject({ code: "withdraw.escrowUnstored" })
    expect(h.sessionSwapRecoverer).not.toHaveBeenCalled()
  })

  it("refuses a malformed destination and a locked wallet before touching a channel", async () => {
    await expect(
      recoverSwapWithdrawal(record(), { session, destination: "0x1234" as Address }, RAILS),
    ).rejects.toMatchObject({ code: "recovery.destinationMissing" })
    h.sessionSwapRecoverer.mockRejectedValue(new WalletError("account.unlockWithPasskey"))
    await expect(recoverSwapWithdrawal(record(), { session }, RAILS)).rejects.toMatchObject({
      code: "account.unlockWithPasskey",
    })
    expect(h.injectedWalletChannel).not.toHaveBeenCalled()
    expect(h.runSwapEscrowRecovery).not.toHaveBeenCalled()
  })
})

describe("recoverStablecoinPayout", () => {
  const BURN_L2_TOKEN = `0x${"2b".repeat(32)}`
  const payout = (): WithdrawalRecord =>
    record({
      phase: "finalizing_l1",
      swapOutput: undefined,
      swapEscrow: undefined,
      stablecoinPayout: { output: "USDC", minOut: "1", nonce: NONCE },
      deployment: {
        portal: `0x${"70".repeat(20)}`,
        l2Token: BURN_L2_TOKEN,
        executor: `0x${"5c".repeat(20)}`,
      },
    })

  it("releases with the TEE signer of the deployment the payout burned on, not the active one", async () => {
    const burned = { kind: "burned-deployment-signer" }
    const active = { kind: "active-signer" }
    const s = openTestSession({
      auth: fakeAuth() as never,
      primed: PRIMED,
      wallet: { node: {}, networkId: "0xnet" } as never,
      account: { getAddress: () => ACCOUNT } as never,
      teeSigner: active as never,
    })
    fakeL1(s.page)
    vi.spyOn(s.page.chain, "teeSignerOfToken").mockImplementation(
      async (token) => (token === BURN_L2_TOKEN ? burned : active) as never,
    )
    vi.spyOn(s.page.chain, "portalDomain").mockReturnValue({ read: async () => ({}) } as never)
    h.buildBurnReleaseArgs.mockReset().mockResolvedValue({})
    h.runStablecoinPayoutRecovery
      .mockReset()
      .mockImplementation(async (deps: { release: () => Promise<unknown> }) => {
        await deps.release()
        return HASH
      })
    await recoverStablecoinPayout(payout(), { session: s, from: WALLET }, RAILS)
    expect(h.buildBurnReleaseArgs.mock.calls[0]![0]).toMatchObject({ signer: burned })
  })

  describe("a link's payout", () => {
    // The request of a payout whose burn committed its recovery to the recipient.
    const recovery = { account: RECIPIENT, salt: deriveStablecoinPayoutRecoverySalt(SECRET, NONCE) }
    const committed = { route: "USDC" as const, minOut: 1n, recovery, nonce: NONCE }
    const REQUEST = finalizationRequestOf(
      RECIPIENT,
      stablecoinUserPayload(EthAddress.fromString(RECIPIENT), committed),
    )
    const link = (fields: Partial<WithdrawalRecord> = {}) =>
      ({ ...payout(), source: "paylink", ...fields } as WithdrawalRecord)
    const visitorSession = () => {
      const s = openTestSession({
        auth: fakeAuth() as never,
        primed: PRIMED,
        wallet: { node: {}, networkId: "0xnet" } as never,
      })
      fakeL1(s.page)
      vi.spyOn(s.page.chain, "teeSignerOfToken").mockResolvedValue({} as never)
      vi.spyOn(s.page.chain, "portalDomain").mockReturnValue({ read: async () => ({}) } as never)
      return s
    }

    it("is released from the request its record kept, with no account or link keys", async () => {
      h.buildBurnReleaseArgs.mockReset().mockResolvedValue({})
      h.runStablecoinPayoutRecovery
        .mockReset()
        .mockImplementation(async (deps: { release: () => Promise<unknown> }) => {
          await deps.release()
          return HASH
        })
      await recoverStablecoinPayout(
        link({ finalizationRequest: REQUEST }),
        {
          session: visitorSession(),
          from: RECIPIENT,
          linkFragment: "frag",
        },
        RAILS,
      )
      const [deps, args] = h.buildBurnReleaseArgs.mock.calls[0]! as unknown as [
        Record<string, unknown>,
        Record<string, unknown>,
      ]
      expect(deps.wallet).toBeUndefined()
      expect(args).toMatchObject({ finalizationRequest: REQUEST })
      expect(args.owner).toBeUndefined()
    })

    it("refuses a link's payout whose record kept no request, before any signature", async () => {
      h.runStablecoinPayoutRecovery.mockReset()
      await expect(
        recoverStablecoinPayout(
          link(),
          {
            session: visitorSession(),
            from: RECIPIENT,
            linkFragment: "frag",
          },
          RAILS,
        ),
      ).rejects.toMatchObject({ code: "withdraw.detailsUnstored" })
      expect(h.runStablecoinPayoutRecovery).not.toHaveBeenCalled()
      expect(h.signMessage).not.toHaveBeenCalled()
    })
  })
})

describe("recoverExecutorWithdrawal", () => {
  const EXECUTOR = `0x${"e5".repeat(20)}` as Address
  /** A withdrawal as ETH whose multi-step payload commits to the account, salted from its nonce. */
  const release = {
    content: {
      executor: EXECUTOR,
      userPayloadHash: `0x${"00".repeat(32)}`,
      amount: 100n,
      proverTip: 0n,
      randomness: 7n,
    },
    userPayload: toHex(
      encodeMultiStepPayload({
        relayerTip: 0n,
        recoveryCommitment: deriveRecoveryCommitment(
          deriveSwapEscrowRecoverySalt(SECRET, NONCE),
          EthAddress.fromString(ACCOUNT),
        ).toString() as Hex,
        remainderRecipient: RECIPIENT,
        transfers: [],
        steps: [],
      }),
    ),
    relayerPayload: "0x",
    epochNumber: 1n,
    numCheckpointsInEpoch: 1n,
    leafIndex: 0n,
    path: [],
    checkpointNumber: 2n,
    withdrawalId: `0x${"1d".repeat(32)}`,
    teeSignature: "0x",
  }
  const ethSwap = (): WithdrawalRecord =>
    record({
      phase: "finalizing_l1",
      swapOutput: "ETH",
      swapEscrow: undefined,
      swapNonce: undefined,
      swapRecoveryCommitment: undefined,
      executorSwap: { executor: EXECUTOR, nonce: NONCE, minOut: "1", wethAdapter: EXECUTOR },
      deployment: {
        portal: `0x${"70".repeat(20)}`,
        l2Token: `0x${"2b".repeat(32)}`,
        executor: EXECUTOR,
      },
    })

  /** A signed-in session whose burn's release builds as `release`. */
  const executorSession = () => {
    const s = openTestSession({
      auth: fakeAuth() as never,
      primed: PRIMED,
      wallet: { node: {}, networkId: "0xnet" } as never,
      account: { getAddress: () => ACCOUNT } as never,
    })
    fakeL1(s.page)
    vi.spyOn(s.page.chain, "teeSignerOfToken").mockResolvedValue({} as never)
    vi.spyOn(s.page.chain, "portalDomain").mockReturnValue({ read: async () => ({}) } as never)
    h.buildBurnReleaseArgs.mockReset().mockResolvedValue(release)
    return s
  }

  it("simulates the committed release on the burn's portal, and reads a revert as a route that can't run", async () => {
    const s = executorSession()
    const call = vi.fn().mockResolvedValue({ data: "0x" })
    vi.spyOn(s.page.chain, "l1Client").mockReturnValue({ call } as never)
    const services = { wallet: await s.wallet.ready(), account: await s.account!.ready() }
    await expect(executorReleaseRuns(ethSwap(), s.page.chain, services)).resolves.toBe(true)
    expect(call.mock.calls[0]![0]).toMatchObject({ to: ethSwap().deployment!.portal })
    call.mockRejectedValue(new ExecutionRevertedError())
    await expect(executorReleaseRuns(ethSwap(), s.page.chain, services)).resolves.toBe(false)
  })

  it("opens the payload's commitment with the account's swap salt for the record's nonce", async () => {
    const s = executorSession()
    await s.withdrawals.create({ ...ethSwap(), networkId: "0xnet" })
    await expect(
      recoverExecutorWithdrawal(ethSwap(), { session: s, from: WALLET }, RAILS),
    ).resolves.toBe(HASH)
    expect(h.sendTransaction).toHaveBeenCalledWith(EXECUTOR, expect.stringMatching(/^0x/))
    expect(await s.withdrawals.get(L2_TX)).toMatchObject({
      phase: "recovered",
      recoveryTarget: RECIPIENT,
    })
  })
})
