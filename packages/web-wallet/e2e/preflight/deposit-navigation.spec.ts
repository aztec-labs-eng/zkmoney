import { expect, test } from "@playwright/test"
import { waitForDepositAddress } from "../support/wallet"

// Native dialogs make the navigation inert. Exercise the helper without a chain so this race
// fails before a shard spends minutes onboarding, funding, and reaching its first deposit.
for (const disclaimer of [true, false]) {
  test(`delayed deposit entry permits navigation home (disclaimer: ${disclaimer})`, async ({
    page,
  }) => {
    await page.setContent(`
      <nav><button onclick="document.body.dataset.home = 'true'">Home</button></nav>
      <main>Finishing your registration</main>
    `)
    await page.evaluate((showDisclaimer) => {
      setTimeout(() => {
        document.querySelector("main")!.innerHTML = `
          <button class="ww-deposit__coin" onclick="const d = document.createElement('dialog'); d.setAttribute('aria-label', 'Deposit address'); d.innerHTML = '<span data-testid=deposit-address title=0xsipa>0xsipa</span><button aria-label=Close onclick=this.parentElement.remove()></button>'; document.body.append(d); d.showModal()">TEST</button>
          ${
            showDisclaimer
              ? `
            <dialog aria-label="How do private deposits work?">
              <button onclick="this.closest('dialog').remove()">Got it!</button>
            </dialog>
          `
              : ""
          }
        `
        // Modal opens in a passive effect after the deposit screen mounts.
        if (showDisclaimer) {
          setTimeout(() => document.querySelector("dialog")!.showModal(), 100)
        }
      }, 100)
    }, disclaimer)

    expect(await waitForDepositAddress(page)).toBe("0xsipa")
    await page
      .getByRole("navigation")
      .getByRole("button", { name: "Home" })
      .click({ timeout: 1_000 })
    await expect(page.locator("body")).toHaveAttribute("data-home", "true")
  })
}
