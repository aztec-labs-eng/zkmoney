// The open paylinks the one-key account made, after a backup passkey add switched the wallet to its
// two-key account, on the running sandbox, from a PXE that holds both accounts. A move off the
// one-key account takes each link back as that account and waits for the refund, then moves the
// balance, refunds included, to the two-key account. A refund from the two-key session lands in
// the one-key account, and the two-key account cannot take a link back itself.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { PAYLINK_GRACE_PERIOD_SECONDS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import {
  canCancelAt,
  chunkSettled,
  createOperations,
  createSavedPreviousAccount,
  getOxideToken,
  latestChainSeconds,
  memoryBackend,
  movePreviousBalance,
  openDatabase,
  paylinkWindows,
  takeBackPreviousLinks,
  txOutcome,
  type OutcomeNode,
  type PreviousLinksDeps,
  type PreviousMoveDeps,
  type TxOutcome,
} from "@obsidion/front-core/headless"
import {
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  PaylinkService,
  TokenService,
  decodePaylinkInline,
  encodePaylinkInline,
  readSpendShape,
  type ObsidionAccount,
  type TxHashCallback,
} from "@obsidion/sdk"
import type { SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import type { Address } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createAccount,
  fundAccount,
  openAccount,
  portalContract,
  type OpenedAccount,
} from "../../scripts/holdings/account"
import { readServed, servedProfileUrl } from "../../scripts/holdings/served"
import { depositSandboxToken, fundedDepositorKey } from "../../scripts/lib/sandboxTokenDeposit"

const UNIT = 10n ** 18n
const FUNDED = 20n * UNIT
const LINK = 2n * UNIT
const CLAIM_WINDOW_SECONDS = 30n * 24n * 60n * 60n
/** How long a refund or a chunk may take to settle before the test gives up on it. */
const SETTLE_MS = 300_000

const served = await readServed(servedProfileUrl())
const main = served.main
const stateDir = mkdtempSync(join(tmpdir(), "holdings-previous-links-"))

/** A link the one-key account made, as its creator's row keeps it. */
interface Made {
  fragment: string
  txHash: string
  untilClaimable: number
  refundableUntil: number
}

interface OneKey {
  account: ObsidionAccount
  token: TokenService
  links: PaylinkService
}

let opened: OpenedAccount | undefined
let oneKey: OneKey | undefined
let twoKeyLinks: PaylinkService | undefined
const made: Made[] = []
/** What the run did, in order, printed at the end. */
const timeline: string[] = []

const twoKey = () => {
  if (!opened) throw new Error("the two-key account did not open")
  return opened
}
const previous = () => {
  if (!oneKey) throw new Error("the one-key account is not registered")
  return oneKey
}
const linkAt = (i: number) => {
  const link = made[i]
  if (!link) throw new Error(`no link ${i}`)
  return link
}

const sendOptions = (from: AztecAddress, onTxHash?: TxHashCallback) =>
  ({
    from,
    fee: { paymentMethod: twoKey().paymentMethod },
    ...(onTxHash && { onTxHash }),
  } as SendInteractionOptions)

/** The balances of both accounts on Main's token, read in the one PXE. */
async function balances() {
  const { token, account } = previous()
  return {
    oneKey: await token.getBalance(account),
    twoKey: await token.getBalance(twoKey().account),
  }
}

/** The hash once the node took the transaction; the test waits for its outcome itself. */
async function sentHash(
  sending: Promise<{ txHash: Promise<string>; txPromise: Promise<unknown> }>,
): Promise<string> {
  const sent = await sending
  void bestEffort("unknown", sent.txPromise)
  return sent.txHash
}

const shown = (b: { oneKey: bigint; twoKey: bigint }) => `one-key ${b.oneKey}, two-key ${b.twoKey}`

/** Whether the link's escrow is spent, read from the chain. */
const spent = async (link: Made) =>
  (await previous().links.paylinkClaimBlock(decodePaylinkInline(link.fragment))) !== undefined

const outcomeNode = (): OutcomeNode => {
  const { node } = twoKey().wallet
  return {
    getTxReceipt: async (txHash) => {
      const receipt = await node.getTxReceipt(TxHash.fromString(txHash))
      return {
        status: receipt.status,
        blockNumber: receipt.blockNumber,
        blockHash: receipt.blockHash?.toString(),
        executionResult: receipt.executionResult,
      }
    },
    finalizedTimestampMs: async () => {
      const block = await node.getBlockData("finalized")
      if (!block) throw new Error("no finalized block")
      return Number(block.header.globalVariables.timestamp) * 1000
    },
  }
}

/** The transaction's outcome once `chunkSettled` accepts it, producing blocks while it waits. */
async function settled(
  label: string,
  txHash: string,
  expiresAtMs: number,
  signal: AbortSignal,
): Promise<TxOutcome | undefined> {
  const deadline = Date.now() + SETTLE_MS
  for (;;) {
    const outcome = await txOutcome(outcomeNode(), txHash, expiresAtMs, Date.now())
    if (chunkSettled(outcome)) {
      timeline.push(`${label} settled: ${txHash} ${JSON.stringify(outcome)}`)
      return outcome
    }
    if (signal.aborted) return undefined
    if (Date.now() > deadline) throw new Error(`${label} ${txHash} is still ${outcome.kind}`)
    await twoKey().advance()
  }
}

/** A direct link the one-key account makes, with the windows the wallet gives a new link. */
async function makeLink(): Promise<Made> {
  const { account, links, token } = previous()
  const nowSec = await latestChainSeconds(twoKey().wallet.node)
  const window = paylinkWindows(BigInt(nowSec), CLAIM_WINDOW_SECONDS, PAYLINK_GRACE_PERIOD_SECONDS)
  const params = await links.createPaylinkContract(
    {
      amount: LINK,
      hash: await links.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect),
      token: token.tokenAddress,
      window,
      masterSecret: Fr.fromString(twoKey().stored.masterSecret),
    },
    DEFAULT_CONTRACTS.paylinkDirect,
    {
      resolveSpendMetadata: await account.makeSpendMetadataResolver(),
      sendOptions: sendOptions(account.getAddress()),
    },
  )
  await settled("create", params.txHash, Date.now() + SETTLE_MS, new AbortController().signal)
  return {
    fragment: encodePaylinkInline(params),
    txHash: params.txHash,
    untilClaimable: Number(window.untilClaimable),
    refundableUntil: Number(window.refundableUntil),
  }
}

/** The one-key account's refund of `link`, signed in the PXE that holds both accounts. */
async function refundAsOneKey(link: string, operationId: string, onTxHash: TxHashCallback) {
  const { account, links } = previous()
  await sentHash(
    links.refundPaylink(decodePaylinkInline(link), {
      operationId,
      sendOptions: sendOptions(account.getAddress(), onTxHash),
    }),
  )
}

beforeAll(async () => {
  const env = { stateDir, served }
  await createAccount(env, "two-key")
  opened = await openAccount(env, "two-key")
  const { wallet, stored, l1RpcUrl, advance } = opened
  // The one-key account: the same master secret under the sign-up key alone, in the same PXE.
  const signer = Buffer.from(generatePrivateKey().slice(2), "hex")
  const account = await wallet.createObsidionAccount(
    Fr.fromString(stored.masterSecret),
    new EcdsaK256AlphaAuthProvider(signer),
  )
  const teeSigner = await opened.teeSigner(main)
  const token = await TokenService.create(
    wallet,
    account,
    AztecAddress.fromStringUnsafe(main.l2Token),
    teeSigner,
  )
  oneKey = {
    account,
    token,
    links: new PaylinkService(wallet, account, token, wallet.contractService, teeSigner),
  }
  const twoKeyToken = await opened.tokenService(main)
  twoKeyToken.setTeeSigner(teeSigner)
  twoKeyLinks = new PaylinkService(
    wallet,
    opened.account,
    twoKeyToken,
    wallet.contractService,
    teeSigner,
  )
  await fundAccount(opened, main, UNIT)
  const recipient = account.getAddress()
  const deposit = await depositSandboxToken({
    l1RpcUrl,
    node: wallet.node,
    token: main.underlying as Address,
    portal: main.portal as Address,
    depositorKey: await fundedDepositorKey(l1RpcUrl),
    recipient,
    amount: FUNDED,
    advance,
  })
  await token.claimSweptDeposit({
    inboxIndex: BigInt(deposit.leafIndex),
    amount: BigInt(deposit.amount),
    recipient,
    sharedSecretSalt: Fr.fromString(deposit.messageSecret),
  })
  for (let i = 0; i < 3; i++) made.push(await makeLink())
  timeline.push(`one-key ${recipient}, two-key ${opened.account.getAddress()}`)
  timeline.push(`links made: ${made.map((m) => m.txHash).join(", ")}`)
})

afterAll(async () => {
  console.log(`previousAccountLinks timeline:\n${timeline.join("\n")}`)
  try {
    await opened?.close()
  } finally {
    rmSync(stateDir, { recursive: true, force: true })
  }
})

describe("the one-key account's open paylinks, from the two-key account's session", () => {
  it("cannot be taken back by the two-key account: the escrow pays only its creator", async () => {
    const link = linkAt(2)
    const before = await balances()
    const links = twoKeyLinks
    if (!links) throw new Error("no two-key paylink service")
    await expect(
      sentHash(
        links.refundPaylink(decodePaylinkInline(link.fragment), {
          sendOptions: sendOptions(twoKey().account.getAddress()),
        }),
      ),
    ).rejects.toThrow(/not the sender of the note/)
    expect(await spent(link)).toBe(false)
    expect(await balances()).toEqual(before)
    timeline.push(`two-key refund of ${link.txHash} refused; balances ${shown(before)}`)
  })

  it("lands a refund the two-key session sends as the one-key account in the one-key account", async () => {
    const link = linkAt(1)
    const before = await balances()
    let out: { txHash: string; expiresAtMs: number } | undefined
    await refundAsOneKey(link.fragment, "activity-refund", async (txHash, meta) => {
      out = { txHash, expiresAtMs: meta.expiresAtMs }
    })
    if (!out) throw new Error("the refund saved no hash")
    await settled("activity refund", out.txHash, out.expiresAtMs, new AbortController().signal)
    const after = await balances()
    expect(after).toEqual({ oneKey: before.oneKey + LINK, twoKey: before.twoKey })
    expect(await spent(link)).toBe(true)
    timeline.push(`activity refund ${out.txHash}: ${shown(before)} -> ${shown(after)}`)
  })

  it("takes each open link back as the one-key account before the balance moves to the two-key account", async () => {
    const { wallet } = twoKey()
    const { account, token } = previous()
    const signal = new AbortController().signal
    const before = await balances()
    timeline.push(`move starts: ${shown(before)}`)
    const rows = new Map(made.map((link) => [link.fragment, link]))
    const linkDeps: PreviousLinksDeps = {
      links: async () => [...rows.keys()],
      refundable: async (fragment) => {
        const row = rows.get(fragment)
        if (!row) return "later"
        if (await spent(row)) return "spent"
        const now = await latestChainSeconds(wallet.node)
        if (now > row.untilClaimable) return "now"
        return canCancelAt(row.refundableUntil, now) ? "now" : "later"
      },
      refund: async (fragment, operationId, onTxHash) => {
        timeline.push(`move refund out: ${rows.get(fragment)?.txHash}`)
        await refundAsOneKey(fragment, operationId, onTxHash)
      },
      settled: (txHash, expiresAtMs, signal) => settled("move refund", txHash, expiresAtMs, signal),
      now: Date.now,
    }
    expect(await takeBackPreviousLinks(linkDeps, signal)).toEqual({ kind: "done" })
    const refunded = await balances()
    expect(refunded).toEqual({ oneKey: before.oneKey + 2n * LINK, twoKey: before.twoKey })
    expect(await Promise.all(made.map(spent))).toEqual([true, true, true])
    timeline.push(`links taken back: ${shown(refunded)}`)

    const db = openDatabase(memoryBackend())
    const operations = createOperations({ db, now: Date.now })
    const saved = createSavedPreviousAccount({ db, operations })
    const destination = twoKey().account.getAddress()
    const oxide = await getOxideToken(wallet, wallet.contractService, main.l2Token)
    const moveDeps: PreviousMoveDeps = {
      saved,
      operations,
      address: account.getAddress().toString(),
      destination: destination.toString(),
      shape: () => readSpendShape(wallet, oxide, account.getAddress()),
      cap: await portalContract(twoKey().l1, main.portal).getTxAmountCap(),
      dust: 1n,
      send: async (amount, operationId, onTxHash) => {
        await operations.begin({ operationId, flow: "previous-move", summary: "previous move" })
        await sentHash(
          token.sendToken(destination, amount.toString(), {
            userAccount: account,
            useRawAmount: true,
            operationId,
            resolveSpendMetadata: await account.makeSpendMetadataResolver(),
            sendOptions: sendOptions(account.getAddress(), async (txHash, meta) => {
              await operations.apply(operationId, { type: "sent", txHash })
              timeline.push(`move chunk out: ${amount} in ${txHash}`)
              await onTxHash(txHash, meta)
            }),
          }),
        )
      },
      settled: (txHash, expiresAtMs, signal) => settled("move chunk", txHash, expiresAtMs, signal),
      destinationOk: async () => !destination.equals(account.getAddress()),
      now: Date.now,
    }
    expect(await movePreviousBalance(moveDeps, signal)).toEqual({ kind: "done" })
    const after = await balances()
    expect(after).toEqual({ oneKey: 0n, twoKey: before.twoKey + refunded.oneKey })
    timeline.push(`move done: ${shown(after)}`)
  })
})
