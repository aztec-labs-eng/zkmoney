/**
 * A fresh account on the engine page: the web wallet onboards a recipient and a sender, the page
 * signs the sender in, sends to the recipient's name, makes a vouchered paylink and withdraws to
 * Ethereum, a visitor with no account claims that link, and the page signs the recipient in and
 * withdraws as its first batch (README.md).
 */
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { expect, test } from "@playwright/test"
import { parseUnits } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import {
  ask,
  boot,
  burnLanded,
  evidence,
  mined,
  pay,
  reviewWithdrawal,
  settledOn,
  signIn,
  signsOf,
  startingBalance,
  stateOf,
  trackBatches,
  WALLET,
  type Batch,
} from "./enginePage"
import { openSandboxWallet } from "./sandboxWallet"
import {
  accountRecords,
  addVirtualAuthenticator,
  CHAIN_POLL,
  continuePastPhoneSteps,
  freshHandle,
  identitySettled,
  l1TokenBalance,
  logProblems,
  mineBlocks,
  newestRegistration,
  onboard,
  walletBalance,
  warpChainBy,
} from "./webWallet"

/** What the sender holds above the registration's own deposit: enough for a ticket-sized link. */
const SENDER_EXTRA = 15n * 10n ** 18n
/** What the recipient holds above the registration's deposit, for the withdrawal it makes first. */
const RECIPIENT_EXTRA = 5n * 10n ** 18n
const SEND_AMOUNT = "0.1"
const LINK_AMOUNT = "5"
const WITHDRAW_AMOUNT = "2"

test("a fresh account's page pays through the ClaimFPC registered rail", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(3_600_000)
  const run = evidence("fresh-account")
  const batches: Batch[] = []
  const sandbox = await openSandboxWallet()
  const { selectors, fpcAddress } = sandbox
  await sandbox.close()

  /** The batch that sent `tx`: it must enter the ClaimFPC through `entry`. */
  const enteredBy = (tx: string, entry: string) => {
    const batch = batches.find((b) => b.tx === tx)
    expect({ entry: batch?.entry, target: batch?.target }).toEqual({ entry, target: fpcAddress })
  }

  /**
   * One withdrawal of WITHDRAW_AMOUNT to a new Ethereum address as `who` on `on`: it must reply
   * once the node has the burn, land, enter the ClaimFPC through `entry`, ask for one passkey
   * prompt and lower the balance by exactly the burn.
   */
  const withdrawal = async (on: typeof page, who: string, entry: string) => {
    run.phase = `${who}-withdraw`
    const to = privateKeyToAccount(generatePrivateKey()).address
    const before = BigInt((await stateOf(on))!.account!.balance!.atomic)
    const flow = await reviewWithdrawal(on, to, WITHDRAW_AMOUNT)
    run.note(`${who}.withdraw.review`, { to, view: flow.view })
    expect(flow.view.burnAtomic).toBe(parseUnits(WITHDRAW_AMOUNT, 18).toString())
    const signs = await signsOf(on)
    const sent = await pay<{ localId: string; txHash?: string }>(on, "withdraw", {
      flowId: flow.flowId,
    })
    run.note(`${who}.withdraw.reply`, sent)
    if (!sent.ok) throw new Error(`withdraw failed: ${JSON.stringify(sent.failure)}`)
    expect(sent.value.txHash).toMatch(/^0x/)
    run.note(`${who}.withdraw.receipt`, await mined(sent.value.txHash!))
    const landed = await burnLanded(on)
    expect(landed.localId).toBe(sent.value.localId)
    enteredBy(sent.value.txHash!, entry)
    expect((await signsOf(on)) - signs).toBe(1)
    await expect
      .poll(async () => (await stateOf(on))?.account?.balance?.atomic, {
        timeout: 300_000,
        intervals: [5_000],
      })
      .toBe((before - parseUnits(WITHDRAW_AMOUNT, 18)).toString())
    run.note(`${who}.withdraw.balance`, (await stateOf(on))?.account?.balance)
    return { to, txHash: sent.value.txHash!, receivedAtomic: flow.view.receivedAtomic }
  }

  run.phase = "onboard-recipient"
  const rxContext = await browser.newContext({ baseURL: WALLET })
  const rx = await rxContext.newPage()
  await addVirtualAuthenticator(rxContext, rx)
  logProblems(rx, "recipient")
  const rxTag = freshHandle("mrx")
  const rxAddress = await onboard(
    rx,
    rxTag,
    REGISTRATION_ASK_DEPOSIT_TOTAL.standard + RECIPIENT_EXTRA,
  )
  await rx.goto("about:blank")
  run.note("recipient", { tag: rxTag, address: rxAddress })

  run.phase = "onboard-sender"
  await addVirtualAuthenticator(context, page)
  logProblems(page, "sender")
  run.watch(context, page)
  trackBatches(page, "sender", run, selectors, batches)
  const tag = freshHandle("mpg")
  // The registration's deposit with more on top: the sweep credits what the fee leaves, so the
  // account starts with enough for a ticket-sized link and never makes a batch of its own first.
  const address = await onboard(page, tag, REGISTRATION_ASK_DEPOSIT_TOTAL.standard + SENDER_EXTRA)
  run.note("sender", { tag, address })

  run.phase = "page-boot"
  run.note("boot", await boot(page))

  run.phase = "sign-in"
  const signedIn = await signIn(page)
  run.note("signIn", signedIn)
  expect(signedIn.ok).toBe(true)
  if (!signedIn.ok) return
  expect(signedIn.value.address.toLowerCase()).toBe(address.toLowerCase())
  const start = await startingBalance(page)
  run.note("balance.start", start.toString())

  run.phase = "send"
  const sent = await pay<{ txHash: string }>(page, "send", {
    tag: rxTag,
    amount: SEND_AMOUNT,
    note: "harness",
  })
  run.note("send.reply", sent)
  expect(sent.ok).toBe(true)
  if (!sent.ok) return
  run.note("send.receipt", await mined(sent.value.txHash))
  await settledOn(page, sent.value.txHash)
  run.note("send.rpc", run.rpc.send)
  run.note("send.logs", run.logs.send ?? [])
  enteredBy(sent.value.txHash, "subscribe")

  run.phase = "voucher-check"
  const voucher = await ask<boolean>(page, "voucherAvailable", null)
  run.note("voucherAvailable", voucher)
  expect(voucher).toEqual({ ok: true, value: true })

  run.phase = "paylink"
  const made = await pay<{ txHash: string; url: string }>(page, "createPaylink", {
    amount: LINK_AMOUNT,
    note: "harness link",
    voucher: true,
  })
  run.note("paylink.reply", made)
  expect(made.ok).toBe(true)
  if (!made.ok) return
  run.note("paylink.receipt", await mined(made.value.txHash))
  await settledOn(page, made.value.txHash)
  run.note("paylink.rpc", run.rpc.paylink)
  run.note("paylink.logs", run.logs.paylink ?? [])
  enteredBy(made.value.txHash, "sponsor")
  const spent = parseUnits(SEND_AMOUNT, 18) + parseUnits(LINK_AMOUNT, 18)
  await expect
    .poll(async () => (await stateOf(page))?.account?.balance?.atomic, {
      timeout: 300_000,
      intervals: [5_000],
    })
    .toBe((start - spent).toString())
  run.note("balance.end", (await stateOf(page))?.account?.balance)
  const signs = await signsOf(page)
  run.note("signs", signs)
  expect(signs).toBe(2)

  const senderBurn = await withdrawal(page, "sender", "sponsor")

  run.phase = "visitor-claim"
  await mineBlocks(2)
  await warpChainBy(605)
  const handle = freshHandle("mvt")
  const visitorContext = await browser.newContext({ baseURL: WALLET })
  const visitor = await visitorContext.newPage()
  await addVirtualAuthenticator(visitorContext, visitor)
  logProblems(visitor, "visitor")
  trackBatches(visitor, "visitor", run, selectors, batches)
  await visitor.goto(made.value.url)
  await expect(visitor.getByText("harness link")).toBeVisible({ timeout: 180_000 })
  const receive = visitor.getByRole("button", { name: /Receive to zk.money/ })
  await expect(receive).toBeEnabled({ timeout: 120_000 })
  await expect(receive).toContainText("Private")
  await receive.click()
  await visitor.getByLabel("Your tag").fill(handle)
  const kept = visitor.getByTestId("paylink-signup-balance-after")
  await expect(kept).not.toContainText("Checking", { timeout: 120_000 })
  run.note("claim.signup", {
    handle,
    kept: await kept.textContent(),
    tagPrice: await visitor.getByTestId("paylink-signup-tag-price").textContent(),
  })
  await visitor.getByRole("button", { name: new RegExp(`^Claim @${handle} and `) }).click()
  await continuePastPhoneSteps(visitor)
  await expect(visitor.getByText(/^(Balance|Main account)$/i)).toBeVisible({ timeout: 300_000 })
  const record = await newestRegistration(visitor)
  const sipa = record!.sipaAddress.toLowerCase()
  const burn = async () =>
    (
      await accountRecords<{ recipient: string; phase: string; l2TxHash?: string; error?: string }>(
        visitor,
        "withdrawals",
      )
    ).find((r) => r.recipient.toLowerCase() === sipa) ?? null
  await expect
    .poll(
      async () => {
        const b = await burn()
        if (b?.phase === "failed") throw new Error(b.error ?? "the claim's burn failed")
        return b?.l2TxHash
      },
      { timeout: 420_000, intervals: [5_000] },
    )
    .toMatch(/^0x/)
  const claimed = await burn()
  run.note("claim.record", claimed)
  run.note("claim.receipt", await mined(claimed!.l2TxHash!))
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        return (await newestRegistration(visitor))?.phase
      },
      { timeout: 600_000, intervals: [10_000] },
    )
    .toBe("confirmed")
  await expect
    .poll(async () => {
      await mineBlocks(1)
      return identitySettled(visitor)
    }, CHAIN_POLL)
    .toBe(true)
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        return walletBalance(visitor)
      },
      { timeout: 300_000, intervals: [10_000] },
    )
    .toBeGreaterThan(0)
  run.note("claim.balance", await walletBalance(visitor))
  await visitorContext.close()

  run.phase = "recipient-sign-in"
  run.watch(rxContext, rx)
  trackBatches(rx, "recipient", run, selectors, batches)
  run.note("recipient.boot", await boot(rx))
  const rxSignedIn = await signIn(rx)
  run.note("recipient.signIn", rxSignedIn)
  expect(rxSignedIn.ok).toBe(true)
  if (!rxSignedIn.ok) return
  expect(rxSignedIn.value.address.toLowerCase()).toBe(rxAddress.toLowerCase())
  run.note("recipient.balance.start", (await startingBalance(rx)).toString())
  const recipientBurn = await withdrawal(rx, "recipient", "subscribe")
  await rxContext.close()

  run.phase = "l1-release"
  const burns = [senderBurn, recipientBurn]
  let released: bigint[] = []
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        released = await Promise.all(burns.map((b) => l1TokenBalance(b.to)))
        return released.every((atomic) => atomic > 0n)
      },
      { timeout: 900_000, intervals: [10_000] },
    )
    .toBe(true)
  run.note("l1.release", { burns, released: released.map(String) })
  expect(released.map(String)).toEqual(burns.map((b) => b.receivedAtomic))
  run.note("batches.final", batches)
})
