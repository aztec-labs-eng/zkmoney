/**
 * A fresh account on the engine page: the web wallet onboards a recipient and a sender, the page
 * signs the sender in, sends to the recipient's name and makes a vouchered paylink, and a visitor
 * with no account claims that link (README.md).
 */
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountRecords,
} from "@obsidion/web-wallet/e2e/support/browser"
import { CHAIN_POLL, mineBlocks, warpChainBy } from "@obsidion/web-wallet/e2e/support/chain"
import { fundSipaAddress } from "@obsidion/web-wallet/e2e/support/l1"
import {
  isIdentitySettled,
  onboard,
  pendingRegistrationRecord,
} from "@obsidion/web-wallet/e2e/support/onboarding"
import { expect, test } from "@obsidion/web-wallet/e2e/support/test"
import { walletBalance } from "@obsidion/web-wallet/e2e/support/wallet"
import { parseUnits } from "viem"
import {
  ask,
  boot,
  evidence,
  mined,
  pay,
  settledOn,
  signIn,
  signsOf,
  startingBalance,
  stateOf,
  trackBatches,
  WALLET,
  type Batch,
} from "./enginePage"
import { claimFpcSelectors } from "./sandboxWallet"

/** What the sender holds above the registration's own deposit: enough for a ticket-sized link. */
const SENDER_EXTRA = 15n * 10n ** 18n
const SEND_AMOUNT = "0.1"
const LINK_AMOUNT = "5"

test("a fresh account's page pays through the ClaimFPC registered rail", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(3_600_000)
  const run = evidence("fresh-account")
  const batches: Batch[] = []
  const selectors = await claimFpcSelectors()

  run.phase = "onboard-recipient"
  const rxContext = await browser.newContext({ baseURL: WALLET })
  const rx = await rxContext.newPage()
  await addVirtualAuthenticator(rxContext, rx)
  forwardBrowserProblems(rx, "recipient")
  const rxTag = suiteHandle("mrx")
  const rxAddress = await onboard(rx, rxTag, FLOW_TIMEOUT)
  await rxContext.close()
  run.note("recipient", { tag: rxTag, address: rxAddress })

  run.phase = "onboard-sender"
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "sender")
  run.watch(context, page)
  trackBatches(page, "sender", run, selectors, batches)
  const tag = suiteHandle("mpg")
  // The registration's deposit with more on top: the sweep credits what the fee leaves, so the
  // account starts with enough for a ticket-sized link and never makes a batch of its own first.
  const address = await onboard(page, tag, FLOW_TIMEOUT, {
    fund: (sipa) => fundSipaAddress(sipa, REGISTRATION_ASK_DEPOSIT_TOTAL.standard + SENDER_EXTRA),
  })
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

  run.phase = "visitor-claim"
  await mineBlocks(2)
  await warpChainBy(605)
  const handle = suiteHandle("mvt")
  const visitorContext = await browser.newContext({ baseURL: WALLET })
  const visitor = await visitorContext.newPage()
  await addVirtualAuthenticator(visitorContext, visitor)
  forwardBrowserProblems(visitor, "visitor")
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
  const record = await pendingRegistrationRecord(visitor)
  const sipa = record!.sipaAddress.toLowerCase()
  const burn = async () =>
    (
      await readAccountRecords<{ recipient: string; phase: string; l2TxHash?: string; error?: string }>(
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
        return (await pendingRegistrationRecord(visitor))?.phase
      },
      { timeout: 600_000, intervals: [10_000] },
    )
    .toBe("confirmed")
  await expect
    .poll(async () => {
      await mineBlocks(1)
      return isIdentitySettled(visitor)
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
  run.note("batches.final", batches)
  await visitorContext.close()
})
