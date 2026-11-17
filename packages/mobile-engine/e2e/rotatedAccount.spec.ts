/**
 * A rotated account on the engine page (MOB-27): the account #4100's QA flow leaves, signed in with
 * its sign-up passkey restored on a virtual authenticator, sends to a name, makes a vouchered
 * paylink and withdraws to Ethereum. Each batch must be a ClaimFPC `sponsor` that spends the
 * subscription note of the account's previous one-key account, ask for one passkey prompt and
 * charge the account no fee.
 */
import { readFileSync } from "node:fs"
import type { ObsidionAccount } from "@obsidion/sdk"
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
import { openSandboxWallet, passkeyPubkey } from "./sandboxWallet"
import {
  addVirtualAuthenticator,
  freshHandle,
  l1TokenBalance,
  logProblems,
  mineBlocks,
  onboard,
} from "./webWallet"

/** A virtual credential as `WebAuthn.getCredentials` lists it, which `WebAuthn.addCredential` takes back. */
interface VirtualCredential {
  credentialId: string
  isResidentCredential: boolean
  rpId: string
  privateKey: string
  userHandle: string
  signCount: number
}

/** The file `E2E_ROTATED_ACCOUNT_OUT` names when #4100's QA flow runs (README.md). */
interface RotatedAccountFile {
  rpId: string
  handle: string
  oneKeyAddress: string
  twoKeyAddress: string
  credentials: { signUp: VirtualCredential; backup: VirtualCredential }
  masterSecretKey: string
}

const FILE = process.env.ROTATED_ACCOUNT
const SEND_AMOUNT = "0.1"
const LINK_AMOUNT = "5"
const WITHDRAW_AMOUNT = "2"

test("a rotated account's page pays through its previous account", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(3_600_000)
  if (!FILE) throw new Error("set ROTATED_ACCOUNT to the file #4100's QA flow writes (README.md)")
  const file = JSON.parse(readFileSync(FILE, "utf8")) as RotatedAccountFile
  const run = evidence("rotated-account")
  const batches: Batch[] = []
  const sandbox = await openSandboxWallet()
  try {
    run.phase = "accounts"
    const signUpKey = passkeyPubkey(file.credentials.signUp.privateKey)
    const backupKey = passkeyPubkey(file.credentials.backup.privateKey)
    const { oneKey, twoKey } = await sandbox.openRotated(file.masterSecretKey, signUpKey, [
      signUpKey,
      backupKey,
    ])
    const addressOf = (account: ObsidionAccount) => account.getAddress().toString().toLowerCase()
    expect(addressOf(oneKey)).toBe(file.oneKeyAddress.toLowerCase())
    expect(addressOf(twoKey)).toBe(file.twoKeyAddress.toLowerCase())
    run.note("accounts", {
      handle: file.handle,
      oneKey: addressOf(oneKey),
      twoKey: addressOf(twoKey),
    })

    run.phase = "onboard-recipient"
    const rxContext = await browser.newContext({ baseURL: WALLET })
    const rx = await rxContext.newPage()
    await addVirtualAuthenticator(rxContext, rx)
    logProblems(rx, "recipient")
    const rxTag = freshHandle("mrr")
    const rxAddress = await onboard(rx, rxTag)
    await rxContext.close()
    run.note("recipient", { tag: rxTag, address: rxAddress })

    run.phase = "page-boot"
    const { cdp, authenticatorId } = await addVirtualAuthenticator(context, page)
    for (const credential of [file.credentials.signUp, file.credentials.backup])
      await cdp.send("WebAuthn.addCredential", { authenticatorId, credential })
    logProblems(page, "rotated")
    run.watch(context, page)
    trackBatches(page, "rotated", run, sandbox.selectors, batches)
    run.note("boot", await boot(page))

    run.phase = "sign-in"
    const signedIn = await signIn(page, {
      credentialId: file.credentials.signUp.credentialId,
      masterKey: file.masterSecretKey,
    })
    run.note("signIn", signedIn)
    expect(signedIn.ok).toBe(true)
    if (!signedIn.ok) return
    expect(signedIn.value.address.toLowerCase()).toBe(addressOf(twoKey))
    const start = await startingBalance(page)
    run.note("balance.start", start.toString())

    /**
     * One payment, and who paid its batch: the batch's own nullifiers must spend exactly one of the
     * one-key account's ClaimFPC notes, while the two-key account holds none.
     */
    const payment = async <T extends { txHash?: string }>(
      phase: string,
      method: string,
      params: unknown,
      landed: (tx: string) => Promise<unknown> = (tx) => settledOn(page, tx),
    ) => {
      run.phase = phase
      const before = {
        oneKey: await sandbox.subscription(oneKey),
        twoKey: await sandbox.subscription(twoKey),
      }
      const signs = await signsOf(page)
      const reply = await pay<T>(page, method, params)
      run.note(`${phase}.reply`, reply)
      if (!reply.ok) throw new Error(`${method} failed: ${JSON.stringify(reply.failure)}`)
      const tx = reply.value.txHash
      if (!tx) throw new Error(`${method} replied without a transaction`)
      run.note(`${phase}.receipt`, await mined(tx))
      await landed(tx)
      const prompts = (await signsOf(page)) - signs
      const nullifiers = await sandbox.nullifiers(tx)
      const spent = before.oneKey.notes.filter((n) => nullifiers.includes(n.nullifier))
      let after = before.oneKey
      await expect
        .poll(
          async () => {
            after = await sandbox.subscription(oneKey)
            return after.notes.some((n) => n.txHash === tx)
          },
          { timeout: 300_000, intervals: [5_000] },
        )
        .toBe(true)
      const twoKeyAfter = await sandbox.subscription(twoKey)
      const batch = batches.find((b) => b.tx === tx)
      run.note(`${phase}.payer`, {
        tx,
        entry: batch?.entry,
        fpc: batch?.target,
        payer: spent.length === 1 ? addressOf(oneKey) : undefined,
        oneKey: { before: before.oneKey, after, spent },
        twoKey: { before: before.twoKey, after: twoKeyAfter },
        prompts,
      })
      expect(batch?.entry).toBe("sponsor")
      expect(batch?.target).toBe(sandbox.fpcAddress)
      expect(spent).toHaveLength(1)
      expect(before.twoKey.notes).toEqual([])
      expect(twoKeyAfter.notes).toEqual([])
      expect(prompts).toBe(1)
      return { ...reply.value, txHash: tx }
    }

    const sent = await payment<{ txHash: string }>("send", "send", {
      tag: rxTag,
      amount: SEND_AMOUNT,
      note: "rotated harness",
    })

    run.phase = "voucher-check"
    const voucher = await ask<boolean>(page, "voucherAvailable", null)
    run.note("voucherAvailable", voucher)
    expect(voucher).toEqual({ ok: true, value: true })

    const made = await payment<{ txHash: string; url: string }>("paylink", "createPaylink", {
      amount: LINK_AMOUNT,
      note: "rotated harness link",
      voucher: true,
    })

    run.phase = "withdraw-review"
    const to = privateKeyToAccount(generatePrivateKey()).address
    const flow = await reviewWithdrawal(page, to, WITHDRAW_AMOUNT)
    run.note("withdraw.review", { to, view: flow.view })
    expect(flow.view.burnAtomic).toBe(parseUnits(WITHDRAW_AMOUNT, 18).toString())
    const burned = await payment<{ localId: string; txHash?: string }>(
      "withdraw",
      "withdraw",
      { flowId: flow.flowId },
      () => burnLanded(page),
    )
    expect((await burnLanded(page)).localId).toBe(burned.localId)

    const spent =
      parseUnits(SEND_AMOUNT, 18) + parseUnits(LINK_AMOUNT, 18) + parseUnits(WITHDRAW_AMOUNT, 18)
    await expect
      .poll(async () => (await stateOf(page))?.account?.balance?.atomic, {
        timeout: 300_000,
        intervals: [5_000],
      })
      .toBe((start - spent).toString())
    run.note("balance.end", (await stateOf(page))?.account?.balance)
    run.note("signs", await signsOf(page))
    run.note("batches.final", batches)
    expect(batches.map((b) => b.tx)).toEqual([sent.txHash, made.txHash, burned.txHash])
    expect(batches.every((b) => b.entry === "sponsor")).toBe(true)

    run.phase = "l1-release"
    let released = 0n
    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          released = await l1TokenBalance(to)
          return released > 0n
        },
        { timeout: 900_000, intervals: [10_000] },
      )
      .toBe(true)
    run.note("l1.release", { to, tx: burned.txHash, released: released.toString() })
    expect(released.toString()).toBe(flow.view.receivedAtomic)
  } finally {
    await sandbox.close()
  }
})
