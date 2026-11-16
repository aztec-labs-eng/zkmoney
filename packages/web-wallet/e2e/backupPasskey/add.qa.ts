/**
 * Makes a rotated account on the sandbox, and proves where the add left it: a backup passkey added
 * through Settings puts both keys on the account's L1 record, the wallet and its balance move to the
 * two-key account, and the ClaimFPC subscription note stays with the one-key account, which pays the
 * two-key account's sponsored fees (MOB-12 F6).
 *
 * With `E2E_ROTATED_ACCOUNT_OUT` set, it writes the account there as JSON for MOB-27 step 2: both
 * virtual credentials with their private keys, the handle, both L2 addresses and the RP id. A
 * credential put back with `WebAuthn.addCredential` signs but answers no PRF, so the file also holds
 * the sandbox account's master key, which the sign-up passkey's PRF derives.
 *
 * A QA flow, not a CI suite: `pnpm exec playwright test --config playwright.qa.config.ts backupPasskey/add`
 */
import { writeFileSync } from "node:fs"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { getAuthKeys } from "@oxide/l1-contracts"
import { createPublicClient, formatUnits, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
} from "../support/browser"
import {
  addBackup,
  assertLocalSandbox,
  openRotatedAccounts,
  phaseWatch,
  rotatedAccountPath,
  signUpMasterKey,
} from "../support/backupPasskey"
import { L1_RPC } from "../support/l1"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo, pollBalance, walletBalance } from "../support/wallet"

type MapEntry = {
  l2Address: string
  pubkey: string
  prfSlot?: "first" | "second"
  passkeySet?: string[]
  backup?: { account: string }
}

const OUT = process.env.E2E_ROTATED_ACCOUNT_OUT

test("a backup passkey added in Settings leaves a rotated account", async ({
  baseURL,
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT * 3)
  const out = OUT && rotatedAccountPath(OUT)
  await assertLocalSandbox(baseURL)
  const handle = suiteHandle("bka")
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  const oneKeyAddress = await onboard(page, handle, FLOW_TIMEOUT)
  await depositIntoWallet(page, 50n)
  const funded = await walletBalance(page)
  const rootId = (await readWalletKey(page, "webwallet.credentialId"))!

  const started = Date.now()
  const watch = phaseWatch(page, started)
  await addBackup(page, watch.tick)
  console.log(
    `[backup add] ${Date.now() - started} ms, phases: ${JSON.stringify(watch.steps, null, 2)}`,
  )
  const record = watch.last()!
  expect(record.phase).toBe("done")

  const map = JSON.parse(
    (await readWalletKey(page, "obsidion.obsidion_web_passkey_identity_map"))!,
  ) as { entries: Record<string, MapEntry> }
  const root = map.entries[rootId]!
  const [, backup] = Object.entries(map.entries).find(([id]) => id !== rootId)!
  const set = root.passkeySet!
  expect(set).toHaveLength(2)
  expect(backup.backup!.account.toLowerCase()).toBe(record.owner.toLowerCase())
  const l1 = createPublicClient({ chain: foundry, transport: http(L1_RPC) })
  expect(await getAuthKeys(l1, record.owner as Address)).toHaveLength(2)

  const identity = JSON.parse((await readWalletKey(page, "webwallet.identity"))!) as {
    address: string
  }
  const twoKeyAddress = identity.address
  expect(twoKeyAddress.toLowerCase()).toBe(root.l2Address.toLowerCase())
  expect(twoKeyAddress.toLowerCase()).not.toBe(oneKeyAddress.toLowerCase())

  await navigateTo(page, "Home")
  await expect(page.getByText("Crediting", { exact: true }).filter({ visible: true })).toHaveCount(
    0,
    { timeout: 300_000 },
  )
  await pollBalance(page).toBeGreaterThan(0)
  const shown = await walletBalance(page)

  const { credentials } = await authenticator.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: authenticator.authenticatorId,
  })
  const rootRaw = Buffer.from(rootId, "base64url").toString("base64")
  const signUp = credentials.find((c) => c.credentialId === rootRaw)!
  const added = credentials.find((c) => c.credentialId !== rootRaw)!
  const secretKey = await signUpMasterKey(page, rootId, signUp.rpId!, root.prfSlot ?? "first")
  const accounts = await openRotatedAccounts(secretKey, root.pubkey, set)
  try {
    expect(accounts.oneKey.getAddress().toString().toLowerCase()).toBe(oneKeyAddress.toLowerCase())
    expect(accounts.twoKey.getAddress().toString().toLowerCase()).toBe(twoKeyAddress.toLowerCase())

    const twoKeyBalance = await accounts.balance(accounts.twoKey)
    const oneKeyBalance = await accounts.balance(accounts.oneKey)
    console.log(
      `[backup add] funded ${funded}, shown after ${shown}, two-key ${twoKeyBalance}, one-key ${oneKeyBalance}, plan ${JSON.stringify(
        record.plan,
      )}`,
    )
    expect(twoKeyBalance).toBeGreaterThan(0n)
    expect(Number(formatUnits(twoKeyBalance, DEFAULT_DECIMALS))).toBeCloseTo(shown, 2)
    expect(shown).toBeLessThan(funded)

    expect(await accounts.subscribed(accounts.oneKey)).toBe(true)
    expect(await accounts.subscribed(accounts.twoKey)).toBe(false)
  } finally {
    await accounts.close()
  }

  if (out)
    writeFileSync(
      out,
      `${JSON.stringify(
        {
          rpId: signUp.rpId,
          handle,
          oneKeyAddress,
          twoKeyAddress,
          credentials: { signUp, backup: added },
          masterSecretKey: secretKey.toString(),
        },
        null,
        2,
      )}\n`,
    )
})
