// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
/**
 * A stalled link cash-out's recovery through the `MultiStepExecutor`. The link's recovery key signs
 * it, so any wallet submits it to any address. A cash-out whose burn committed its recovery to the
 * recipient is still signed by the recipient's wallet.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { deriveSwapEscrowRecoverySalt, type WithdrawalRecord } from "@obsidion/front-core"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  encodeMultiStepPayload,
  multiStepRecoveryDigest,
} from "@obsidion/l1-contracts/multi_step/index.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { encodePaylinkInline } from "@obsidion/sdk"
import {
  recoverExecutorWithdrawal,
  SWAP_EXIT_RAILS,
} from "@obsidion/wallet-features/flows/withdraw/swapRecovery"
import { linkRecoveryOwner } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import {
  bytesToHex,
  decodeFunctionData,
  getAddress,
  recoverMessageAddress,
  type Address,
  type Hex,
} from "viem"
import { finalizationRequestOf } from "../../support/finalizationRequest"
import { closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"

const RECIPIENT = getAddress(`0x${"dd".repeat(20)}`)
const TYPED = getAddress(`0x${"55".repeat(20)}`)
const WALLET = getAddress(`0x${"44".repeat(20)}`)
const EXECUTOR = getAddress(`0x${"e5".repeat(20)}`)
const PORTAL = getAddress(`0x${"70".repeat(20)}`)
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const HASH = `0x${"ab".repeat(32)}` as Hex
const NONCE = `0x${"77".repeat(32)}` as Hex
const WITHDRAWAL = `0x${"1d".repeat(32)}` as Hex
const SECRET = new Fr(7n)
const LINK = encodePaylinkInline({
  secret: SECRET,
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
  escrowTagSecret: Grumpkin.generator,
})

/** What the recipient's own wallet signs a recovery with. */
const WALLET_SIGNATURE = `0x${"05".repeat(65)}` as Hex
const run = SWAP_EXIT_RAILS.runExecutorWithdrawalRecovery

afterEach(closeTestSession)

/** The route a cash-out's burn committed, its recovery owned by `account` under the link's salt. */
const payloadFor = (account: Address) =>
  encodeMultiStepPayload({
    relayerTip: 0n,
    recoveryCommitment: deriveRecoveryCommitment(
      deriveSwapEscrowRecoverySalt(SECRET, NONCE),
      EthAddress.fromString(account),
    ).toString() as Hex,
    remainderRecipient: RECIPIENT,
    transfers: [],
    steps: [],
  })

/** A visitor's session holding a late cash-out as ETH that `owner` recovers, and what its exit sent. */
async function stalled(owner: Address, connected: Address) {
  const userPayload = payloadFor(owner)
  const record = {
    localId: "wdraw_1",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "210",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "finalizing_l1",
    startTime: 1_700_000_000_000,
    l2TxHash: L2_TX,
    source: "paylink",
    swapOutput: "ETH",
    executorSwap: { executor: EXECUTOR, nonce: NONCE, minOut: "1", wethAdapter: EXECUTOR },
    deployment: { portal: PORTAL, l2Token: `0x${"2b".repeat(32)}`, executor: EXECUTOR },
    finalizationRequest: finalizationRequestOf(EXECUTOR, userPayload),
  } as WithdrawalRecord
  const release: WithdrawArgs = {
    content: {
      executor: EXECUTOR,
      userPayloadHash: `0x${"00".repeat(32)}`,
      amount: 100n,
      proverTip: 0n,
      randomness: 7n,
    },
    userPayload: bytesToHex(userPayload),
    relayerPayload: "0x",
    epochNumber: 1n,
    numCheckpointsInEpoch: 1n,
    leafIndex: 0n,
    path: [],
    checkpointNumber: 2n,
    withdrawalId: WITHDRAWAL,
    teeSignature: "0x",
  }
  const session = openTestSession()
  await session.withdrawals.create({ ...record, networkId: "0xnet" })
  const sent: { to: Address; data: Hex }[] = []
  const walletSigned = vi.fn(async () => WALLET_SIGNATURE)
  const { l1, l1Wallet } = session.page.platform
  vi.spyOn(l1, "viaHelperPage").mockReturnValue(false)
  vi.spyOn(l1, "walletChannel").mockResolvedValue({
    target: connected,
    kind: "injected",
    sendTransaction: async (to: Address, data: Hex) => {
      sent.push({ to, data })
      return HASH
    },
    waitForReceipt: async () => true,
  } as never)
  vi.spyOn(l1Wallet, "clients").mockResolvedValue({
    walletClient: { signMessage: walletSigned },
    account: connected,
  } as never)
  vi.spyOn(session.page.chain, "l1Client").mockReturnValue({
    getBlock: async () => ({ timestamp: 1_700_000_000n }),
  } as never)
  // The enclave signs the release; the exit recovers the one the burn's record names.
  const rails = {
    ...SWAP_EXIT_RAILS,
    runExecutorWithdrawalRecovery: (deps: Parameters<typeof run>[0]) =>
      run({ ...deps, release: async () => release }),
  }
  const recover = (destination: Address) =>
    recoverExecutorWithdrawal(
      record,
      { session, from: connected, linkFragment: LINK, destination },
      rails,
    )
  /** The `recover` the exit sent: its account, where it pays, and its signature over Oxide's digest. */
  const recovery = () => {
    const { functionName, args } = decodeFunctionData({
      abi: MultiStepExecutorAbi,
      data: sent[0]!.data,
    })
    if (functionName !== "recover") throw new Error(`sent ${functionName}`)
    const [, , , account, signature, recipient, deadline] = args
    const digest = multiStepRecoveryDigest({
      executor: EXECUTOR,
      chainId: BigInt(session.page.config.l1ChainId),
      withdrawalId: WITHDRAWAL,
      recipient,
      deadline,
    })
    return { account, recipient, signature, digest }
  }
  return { session, recover, recovery, walletSigned, sent }
}

describe("a stalled link cash-out", () => {
  it("is recovered to a typed address by whoever holds the link, from any wallet", async () => {
    const { account } = linkRecoveryOwner(SECRET)
    const { session, recover, recovery, walletSigned } = await stalled(account, WALLET)
    await expect(recover(TYPED)).resolves.toBe(HASH)
    const { signature, digest, ...paid } = recovery()
    expect(paid).toEqual({ account, recipient: TYPED })
    // The executor reads an account with no code as an EOA `personal_sign` over the digest.
    expect(await recoverMessageAddress({ message: { raw: digest }, signature })).toBe(account)
    expect(walletSigned).not.toHaveBeenCalled()
    expect(await session.withdrawals.get(L2_TX)).toMatchObject({
      phase: "recovered",
      recoveryTarget: TYPED,
    })
  })

  describe("whose burn committed its recovery to the recipient", () => {
    it("is signed by the recipient's wallet", async () => {
      const { recover, recovery } = await stalled(RECIPIENT, RECIPIENT)
      await expect(recover(TYPED)).resolves.toBe(HASH)
      expect(recovery()).toMatchObject({
        account: RECIPIENT,
        recipient: TYPED,
        signature: WALLET_SIGNATURE,
      })
    })

    it("is refused from any other wallet, before anything is sent", async () => {
      const { recover, sent } = await stalled(RECIPIENT, WALLET)
      await expect(recover(TYPED)).rejects.toMatchObject({
        code: "withdraw.recoverySignerMismatch",
      })
      expect(sent).toEqual([])
    })
  })
})
