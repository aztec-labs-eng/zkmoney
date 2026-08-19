import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  forwardBrowserProblems,
  onboard,
  wipeBrowserData,
} from "./helpers"

// Search (ULT-682): the header tag lookup. Onboards user A to get a real registered tag,
// wipes, onboards user B, then seeds ContactStorage so contact matching is exercised without
// proving flows — the registry lookup against A's tag is a live read.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)

// Key is WebStorageAdapter-prefixed ("obsidion." + store key).
const CONTACTS_KEY = "obsidion.obsidion_contacts"

const seededContacts = [
  { name: "Liam", address: `0x${"11".repeat(32)}`, tag: "liam" },
  { name: "Liana", address: `0x${"22".repeat(32)}`, tag: "liana" },
]

test("header search: contact matching, full-tag lookup, not-found empty state", async ({
  context,
  page,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT + 300_000)
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)

  // User A exists in the registry but will not be a contact of user B.
  const tagA = `srch${Date.now().toString(36)}a`
  await onboard(page, tagA, FLOW_TIMEOUT)
  await wipeBrowserData(context, page)

  const tagB = `srch${Date.now().toString(36)}b`
  await onboard(page, tagB, FLOW_TIMEOUT)

  // Seed saved contacts, then reload so the directory hydrates.
  await page.evaluate(({ key, entries }) => localStorage.setItem(key, JSON.stringify(entries)), {
    key: CONTACTS_KEY,
    entries: seededContacts,
  })
  await page.reload()
  await page.getByRole("button", { name: "Unlock with passkey" }).click({ timeout: 360_000 })
  await expect(page.getByTestId("wallet-card")).toBeVisible({ timeout: FLOW_TIMEOUT })

  const search = page.getByPlaceholder("Search tag")
  const dropdown = page.getByTestId("search-dropdown")

  // Typing opens the dropdown; a single character loosely surfaces saved contacts.
  await search.fill("l")
  await expect(dropdown).toBeVisible()
  const contactRows = page.getByTestId("search-contact-row")
  await expect(contactRows).toHaveCount(2)
  await expect(contactRows.first()).toContainText("@liam")
  await expect(contactRows.first()).toContainText(".zk.money")
  await expect(contactRows.nth(1)).toContainText("@liana")

  // Partial input never surfaces a non-contact tag: the live lookup shows the loading state,
  // then settles on the not-found empty state.
  await search.fill(tagA.slice(0, -1))
  await expect(dropdown.getByText("Looking up...")).toBeVisible()
  await expect(dropdown.getByText("User not found")).toBeVisible({ timeout: 60_000 })
  await expect(dropdown.getByText("To find a user type full @tag")).toBeVisible()
  await expect(page.getByTestId("search-non-contact-row")).toHaveCount(0)

  // The full exact tag surfaces the non-contact user with the "Not a contact" label.
  await search.fill(tagA)
  const nonContact = page.getByTestId("search-non-contact-row")
  await expect(nonContact).toBeVisible({ timeout: 60_000 })
  await expect(nonContact).toContainText(`@${tagA}`)
  await expect(nonContact).toContainText(".zk.money")
  await expect(nonContact).toContainText("Not a contact")

  // Selecting the non-contact result opens the contact conversation view.
  await nonContact.click()
  await expect(page).toHaveURL(new RegExp(`/contacts/${tagA}$`), { timeout: 120_000 })

  // Selecting a saved contact opens its conversation view too. The conversation renders as a
  // modal over the shell — close it via the backdrop (a full navigation would drop the MSK).
  await page.locator(".ww-screen-overlay").click({ position: { x: 8, y: 8 } })
  await expect(page.getByTestId("wallet-card")).toBeVisible()
  await search.fill("liam")
  await page.getByTestId("search-contact-row").first().click()
  await expect(page).toHaveURL(/\/contacts\/liam$/)
})
