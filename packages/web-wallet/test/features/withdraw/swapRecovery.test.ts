/**
 * The web side of recovering a withdrawal on the `MultiStepExecutor`: which account, salt and
 * signer open the payload's commitment, over which channel and to which address, and what its
 * release is built with. The call and the store write are front-core's `runExecutorWithdrawalRecovery`,
 * which runs for real here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { closeTestSession } from "../../support/page"
import { finalizationRequestOf } from "../../support/finalizationRequest"
import { sendOver } from "../../support/hiddenAccount"
import { openTestSession } from "../../support/session"
import {
  decodeFunctionData,
  ExecutionRevertedError,
  getAddress,
  toHex,
  type Address,
  type Hex,
} from "viem"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/abis/MultiStepExecutor.js"
import type { Session, WithdrawalRecord } from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"

const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const TYPED = `0x${"55".repeat(20)}` as Address
const WALLET = `0x${"44".repeat(20)}` as Address
const TOKEN = `0x${"22".repeat(20)}` as Address
const ACCOUNT = `0x${"ac".repeat(20)}` as Address
const OTHER_ACCOUNT = `0x${"bc".repeat(20)}` as Address
const EXECUTOR = `0x${"e5".repeat(20)}` as Address
const BURN_L2_TOKEN = `0x${"2b".repeat(32)}`
const HASH = `0x${"ab".repeat(32)}` as Hex
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const NONCE = `0x${"77".repeat(32)}` as Hex
const CHAIN_NOW = 1_700_000_000n
const NOW = 1_700_000_000_000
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
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: () => ({ secret: SECRET }),
  buildBurnReleaseArgs: h.buildBurnReleaseArgs,
}))
vi.mock("../../../../wallet-features/src/flows/withdraw/withdrawGateway", () => ({
  sessionSwapRecoverer: h.sessionSwapRecoverer,
}))

const { executorReleaseRuns, recoverExecutorWithdrawal, SWAP_EXIT_RAILS } = await import(
  "@obsidion/wallet-features/flows/withdraw/swapRecovery"
)
const { RECOVERY_DEADLINE_S, deriveExecutorRecoverySalt, hideOwnAccount } = await import(
  "@obsidion/front-core"
)
const { encodeMultiStepPayload } = await import("@obsidion/l1-contracts/multi_step/index.js")
const { deriveRecoveryCommitment } = await import(
  "@obsidion/l1-contracts/sipa_recovery_commitment.js"
)
const { EthAddress } = await import("@aztec-labs/foundation/eth-address")

const RAILS = {
  ...SWAP_EXIT_RAILS,
  createOxideL1Reader: () => ({ getCode: h.getCode, readAuthKeys: h.readAuthKeys } as never),
  oxideAccountPasskey: h.oxideAccountPasskey,
}

/** A multi-step payload that commits its recovery to `account`, salted from the burn's nonce. */
const payloadFor = (account: Address) =>
  encodeMultiStepPayload({
    relayerTip: 0n,
    recoveryCommitment: deriveRecoveryCommitment(
      deriveExecutorRecoverySalt(SECRET, NONCE),
      EthAddress.fromString(account),
    ).toString() as Hex,
    remainderRecipient: RECIPIENT,
    transfers: [],
    steps: [],
  })

/** A burn's release that committed {@link payloadFor} `account`. */
const releaseFor = (account: Address) => ({
  content: {
    executor: EXECUTOR,
    userPayloadHash: `0x${"00".repeat(32)}`,
    amount: 100n,
    proverTip: 0n,
    randomness: 7n,
  },
  userPayload: toHex(payloadFor(account)),
  relayerPayload: "0x",
  epochNumber: 1n,
  numCheckpointsInEpoch: 1n,
  leafIndex: 0n,
  path: [],
  checkpointNumber: 2n,
  withdrawalId: `0x${"1d".repeat(32)}`,
  teeSignature: "0x",
})

const DAY_MS = 86_400_000
/** A late withdrawal as ETH on the executor. */
const ethSwap = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "finalizing_l1",
  startTime: NOW - DAY_MS,
  phaseEnteredAt: NOW - DAY_MS,
  l2TxHash: L2_TX,
  swapOutput: "ETH",
  executorSwap: { executor: EXECUTOR, nonce: NONCE, minOut: "1", wethAdapter: EXECUTOR },
  deployment: { portal: `0x${"70".repeat(20)}`, l2Token: BURN_L2_TOKEN, executor: EXECUTOR },
  ...patch,
})

/** Sends the session's L1 exits over the suite's channels, and signs a visitor's over its wallet. */
function fakeL1({ platform, chain }: Session["page"]) {
  const viaHelperPage = () => h.bridgeActive.current
  const [walletChannel, helperPageChannel] = [h.injectedWalletChannel, h.desktopBridgeChannel]
  const exits = { ...platform.l1, viaHelperPage, walletChannel, helperPageChannel }
  sendOver(
    platform.l1,
    hideOwnAccount(exits, async () => ACCOUNT),
  )
  vi.spyOn(platform.l1Wallet, "clients").mockImplementation(
    async () =>
      ({
        walletClient: { signMessage: h.signMessage },
        account: h.connected.current,
      } as never),
  )
  vi.spyOn(chain, "l1Client").mockReturnValue({
    getBlock: async () => ({ timestamp: CHAIN_NOW }),
  } as never)
  vi.spyOn(chain, "teeSignerOfToken").mockResolvedValue({} as never)
  vi.spyOn(chain, "portalDomain").mockReturnValue({ read: async () => ({}) } as never)
}

/** A session that holds `record`: a signed-in one, or a paylink visitor's with no account. */
async function open(record = ethSwap(), { visitor = false } = {}) {
  const session = openTestSession({
    auth: {
      sessionKeys: async () => ({ secretKey: SECRET, authProvider: h.provider }),
    } as never,
    primed: { tuple: { token: TOKEN } as never },
    wallet: { node: {}, networkId: "0xnet" } as never,
    ...(visitor ? {} : { account: { getAddress: () => ACCOUNT } as never }),
  })
  fakeL1(session.page)
  await session.withdrawals.create({ ...record, networkId: "0xnet" })
  return session
}

/** The recovery the connected wallet submitted. */
const sent = () => {
  const [to, data] = h.sendTransaction.mock.calls[0]! as [Address, Hex]
  return { to, ...decodeFunctionData({ abi: MultiStepExecutorAbi, data }) }
}

beforeEach(() => {
  h.injectedWalletChannel.mockReset().mockResolvedValue({
    target: WALLET,
    kind: "injected",
    sendTransaction: h.sendTransaction,
    waitForReceipt: async () => true,
  })
  h.desktopBridgeChannel.mockReset().mockReturnValue({ target: TYPED, kind: "bridge" })
  h.sessionSwapRecoverer.mockReset().mockResolvedValue({ account: ACCOUNT, secret: SECRET })
  h.oxideAccountPasskey.mockReset().mockResolvedValue({ key: PASSKEY_KEY, sign: h.sign })
  h.buildBurnReleaseArgs.mockReset().mockResolvedValue(releaseFor(ACCOUNT))
  h.getCode.mockReset().mockResolvedValue("0x01")
  h.readAuthKeys.mockReset().mockResolvedValue([{ key: PASSKEY_KEY, metadata: "0x" }])
  h.sign.mockReset().mockResolvedValue(AUTH)
  h.signMessage.mockReset().mockResolvedValue(`0x${"05".repeat(65)}`)
  h.connected.current = RECIPIENT
  h.sendTransaction.mockReset().mockResolvedValue(HASH)
  h.bridgeActive.current = false
})
afterEach(closeTestSession)

describe("executorReleaseRuns", () => {
  it("simulates the committed release on the burn's portal, and reads a revert as a route that can't run", async () => {
    const s = await open()
    const call = vi.fn().mockResolvedValue({ data: "0x" })
    vi.spyOn(s.page.chain, "l1Client").mockReturnValue({ call } as never)
    const services = { wallet: await s.wallet.ready(), account: await s.account!.ready() }
    await expect(executorReleaseRuns(ethSwap(), s.page.chain, services)).resolves.toBe(true)
    expect(call.mock.calls[0]![0]).toMatchObject({ to: ethSwap().deployment!.portal })
    call.mockRejectedValue(new ExecutionRevertedError())
    await expect(executorReleaseRuns(ethSwap(), s.page.chain, services)).resolves.toBe(false)
  })

  it("reads a rebuilt burn's release as the account that made it", async () => {
    const previous = `0x${"0e".repeat(32)}`
    const s = await open()
    vi.spyOn(s.page.chain, "l1Client").mockReturnValue({
      call: async () => ({ data: "0x" }),
    } as never)
    const services = { wallet: await s.wallet.ready(), account: await s.account!.ready() }
    await executorReleaseRuns(ethSwap({ rebuilt: true, owner: previous }), s.page.chain, services)
    expect(String(h.buildBurnReleaseArgs.mock.calls[0]![1].owner)).toBe(previous)
  })
})

describe("recoverExecutorWithdrawal", () => {
  it.each<[string, Partial<WithdrawalRecord>]>([
    ["a withdrawal as ETH", {}],
    [
      "a USDC payout",
      {
        swapOutput: undefined,
        executorSwap: undefined,
        stablecoinPayout: { executor: EXECUTOR, output: "USDC", nonce: NONCE, minOut: "1" },
      },
    ],
    [
      "a bridge-out",
      {
        swapOutput: "USDC",
        executorSwap: undefined,
        bridgeOut: {
          provider: "across",
          chainId: 8453,
          chainName: "Base",
          minReceived: "1",
          acrossFee: "0",
          nonce: NONCE,
          relayerTip: "0",
          executor: EXECUTOR,
          refundTo: ACCOUNT,
        },
      },
    ],
  ])(
    "opens the payload's commitment of %s, and settles its record as recovered",
    async (_, leg) => {
      const record = ethSwap(leg)
      const s = await open(record)
      await expect(
        recoverExecutorWithdrawal(record, { session: s, from: WALLET, destination: TYPED }, RAILS),
      ).resolves.toBe(HASH)
      const { to, functionName, args } = sent()
      expect({ to, functionName }).toEqual({ to: EXECUTOR, functionName: "recover" })
      expect(args!.slice(-2)).toEqual([getAddress(TYPED), CHAIN_NOW + RECOVERY_DEADLINE_S])
      expect(await s.withdrawals.get(L2_TX)).toMatchObject({
        phase: "recovered",
        recoveryTxHash: HASH,
        recoveryTarget: TYPED,
      })
    },
  )

  it("signs with the account's installed passkey, and pays the recipient by default", async () => {
    const s = await open()
    await recoverExecutorWithdrawal(ethSwap(), { session: s, from: WALLET }, RAILS)
    expect(h.oxideAccountPasskey).toHaveBeenCalledWith(h.provider)
    expect(h.readAuthKeys).toHaveBeenCalledWith(ACCOUNT, 64)
    expect(h.sign).toHaveBeenCalledOnce()
    expect(await s.withdrawals.get(L2_TX)).toMatchObject({ recoveryTarget: RECIPIENT })
  })

  it("releases with the TEE signer of the deployment the withdrawal burned on, not the active one", async () => {
    const [burned, active] = [{ kind: "burned-deployment-signer" }, { kind: "active-signer" }]
    const s = await open()
    vi.spyOn(s.page.chain, "teeSignerOfToken").mockImplementation(
      async (token) => (token === BURN_L2_TOKEN ? burned : active) as never,
    )
    await recoverExecutorWithdrawal(ethSwap(), { session: s, from: WALLET }, RAILS)
    expect(h.buildBurnReleaseArgs.mock.calls[0]![0]).toMatchObject({ signer: burned })
  })

  it("refuses an account still on its bootstrap key before any transaction", async () => {
    h.getCode.mockResolvedValue("0x")
    const s = await open()
    await expect(
      recoverExecutorWithdrawal(ethSwap(), { session: s, from: WALLET }, RAILS),
    ).rejects.toMatchObject({ code: "account.passkeyUnset" })
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.sendTransaction).not.toHaveBeenCalled()
  })

  it("refuses a malformed destination and a locked wallet before touching a channel", async () => {
    const s = await open()
    await expect(
      recoverExecutorWithdrawal(ethSwap(), { session: s, destination: "0x1234" }, RAILS),
    ).rejects.toMatchObject({ code: "recovery.destinationMissing" })
    h.sessionSwapRecoverer.mockRejectedValue(new WalletError("account.unlockWithPasskey"))
    await expect(recoverExecutorWithdrawal(ethSwap(), { session: s }, RAILS)).rejects.toMatchObject(
      { code: "account.unlockWithPasskey" },
    )
    expect(h.injectedWalletChannel).not.toHaveBeenCalled()
  })

  describe("a paylink visitor's cash-out", () => {
    const REQUEST = finalizationRequestOf(EXECUTOR, payloadFor(RECIPIENT))
    const LINK = "frag"
    // A cash-out whose payload commits to the recipient, salted by the link secret.
    const cashOut = (fields: Partial<WithdrawalRecord> = {}) =>
      ethSwap({ source: "paylink", finalizationRequest: REQUEST, ...fields })
    beforeEach(() => h.buildBurnReleaseArgs.mockResolvedValue(releaseFor(RECIPIENT)))

    it("is signed by the connected recipient wallet, from the request its record kept, with no account", async () => {
      const s = await open(cashOut(), { visitor: true })
      await expect(
        recoverExecutorWithdrawal(
          cashOut(),
          { session: s, from: RECIPIENT, linkFragment: LINK },
          RAILS,
        ),
      ).resolves.toBe(HASH)
      expect(h.signMessage).toHaveBeenCalledWith({
        account: RECIPIENT,
        message: { raw: expect.stringMatching(/^0x[0-9a-f]{64}$/) },
      })
      expect(h.sessionSwapRecoverer).not.toHaveBeenCalled()
      expect(h.oxideAccountPasskey).not.toHaveBeenCalled()
      const [deps, args] = h.buildBurnReleaseArgs.mock.calls[0]! as [
        Record<string, unknown>,
        Record<string, unknown>,
      ]
      expect(deps.wallet).toBeUndefined()
      expect(args).toMatchObject({ finalizationRequest: REQUEST })
      expect(args.owner).toBeUndefined()
      expect(await s.withdrawals.get(L2_TX)).toMatchObject({
        phase: "recovered",
        recoveryTarget: RECIPIENT,
      })
    })

    it("refuses to sign from any wallet but the recipient's", async () => {
      h.connected.current = OTHER_ACCOUNT
      const session = await open(cashOut(), { visitor: true })
      await expect(
        recoverExecutorWithdrawal(
          cashOut(),
          { session, from: OTHER_ACCOUNT, linkFragment: LINK },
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
      const session = await open(cashOut(), { visitor: true })
      await expect(
        recoverExecutorWithdrawal(cashOut(), { session, linkFragment: LINK }, RAILS),
      ).rejects.toMatchObject({ code: "withdraw.linkRecoveryUnavailable" })
      expect(h.desktopBridgeChannel).not.toHaveBeenCalled()
    })

    it("refuses a burn whose record kept no request, before any signature", async () => {
      const kept = cashOut({ finalizationRequest: undefined })
      const session = await open(kept, { visitor: true })
      await expect(
        recoverExecutorWithdrawal(kept, { session, from: RECIPIENT, linkFragment: LINK }, RAILS),
      ).rejects.toMatchObject({ code: "withdraw.detailsUnstored" })
      expect(h.signMessage).not.toHaveBeenCalled()
      expect(h.sendTransaction).not.toHaveBeenCalled()
    })
  })
})
