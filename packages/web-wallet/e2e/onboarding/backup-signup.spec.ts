import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { getAuthKeys } from "@oxide/l1-contracts"
import { createPublicClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
  releaseWalletStores,
} from "../support/browser"
import { L1_RPC } from "../support/l1"
import { onboard } from "../support/onboarding"

type MapEntry = {
  l2Address: string
  pubkey: string
  passkeySet?: string[]
  backup?: { account: string }
}

const SHOTS = process.env.E2E_SHOTS_DIR

// Sign-up with a backup passkey (golden-ticket.md §4.1): the passkey on a security key reads Poor,
// the backup goes on a second key before the claim, and the registration installs both on the L1
// account. The backup alone then signs in to the claimed account.
test("onboarding: a backup passkey at sign-up installs both keys", async ({ context, page }) => {
  test.skip(
    process.env.VITE_BACKUP_PASSKEY_SIGNUP !== "true",
    "needs a build with VITE_BACKUP_PASSKEY_SIGNUP=true",
  )
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("pwbk")
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
  }

  await onboard(page, handle, FLOW_TIMEOUT, {
    afterPasskey: async () => {
      const ready = page.getByTestId("signup-passkey-ready")
      await expect(ready).toHaveAttribute("data-level", "poor", { timeout: 180_000 })
      await shot("a3s-poor")
      await page.getByTestId("signup-ready-backup").click()
      await expect(page.getByTestId("signup-backup-add")).toBeVisible()
      await shot("a3-backup")
      await page.getByTestId("signup-backup-add").click()
      const done = page.getByTestId("signup-account-ready-continue")
      await expect(done).toHaveText("Fund account", { timeout: 180_000 })
      await shot("a4-account-ready")
      await done.click()
    },
  })
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
  await shot("home")

  const rootId = (await readWalletKey(page, "webwallet.credentialId"))!
  const map = JSON.parse(
    (await readWalletKey(page, "obsidion.obsidion_web_passkey_identity_map"))!,
  ) as { entries: Record<string, MapEntry> }
  const root = map.entries[rootId]!
  const [backupId, backup] = Object.entries(map.entries).find(([id]) => id !== rootId)!
  expect(root.passkeySet).toHaveLength(2)
  expect(backup.l2Address.toLowerCase()).toBe(root.l2Address.toLowerCase())
  const owner = backup.backup!.account as Address
  const client = createPublicClient({ chain: foundry, transport: http(L1_RPC) })
  expect(await getAuthKeys(client, owner)).toHaveLength(2)

  // The backup alone opens the account on this browser, whose records hold its envelope: the
  // sign-up key leaves the authenticator. A wiped browser has no reader for the envelope the
  // registration put on L1, so that recovery is not this spec's.
  await page.getByRole("button", { name: "Log out" }).click()
  await page.getByRole("button", { name: "Log out" }).last().click()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
  await authenticator.cdp.send("WebAuthn.removeCredential", {
    authenticatorId: authenticator.authenticatorId,
    credentialId: Buffer.from(rootId, "base64url").toString("base64"),
  })
  await releaseWalletStores(page)
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, page.getByText(/^(Balance|Main account)$/i), 180_000)
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
  expect(await readWalletKey(page, "webwallet.credentialId")).toBe(backupId)
})
