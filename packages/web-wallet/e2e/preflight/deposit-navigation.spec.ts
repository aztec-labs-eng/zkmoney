import { expect, test } from "@playwright/test"
import { waitForDepositAddress } from "../support/wallet"

// Native dialogs make the navigation inert. Exercise the helper without a chain so this race
// fails before a shard spends minutes onboarding, funding, and reaching its first deposit.
test("delayed deposit entry permits navigation home", async ({ page }) => {
  await page.setContent(`
    <nav><button onclick="document.body.dataset.home = 'true'">Home</button></nav>
    <main>Finishing your registration</main>
  `)
  await page.evaluate(() => {
    const el = (tag: string, attrs: Record<string, string>, text = "") => {
      const node = document.createElement(tag)
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
      node.textContent = text
      return node
    }
    const step = (label: string, ...children: HTMLElement[]) => {
      document.querySelector("dialog")?.remove()
      const dialog = el("dialog", { "aria-label": label }) as HTMLDialogElement
      dialog.append(...children)
      document.body.append(dialog)
      dialog.showModal()
    }
    const button = (testId: string, onClick: () => void) => {
      const node = el("button", { "data-testid": testId }, "Continue")
      node.addEventListener("click", onClick)
      return node
    }
    const address = () => {
      const close = el("button", { "aria-label": "Close" })
      close.addEventListener("click", () => close.parentElement!.remove())
      step(
        "Deposit address",
        el("span", { "data-testid": "deposit-address", "title": "0xsipa" }, "0xsipa"),
        close,
      )
    }
    const coin = () =>
      step(
        "Deposit funds",
        el("button", { "data-testid": "deposit-coin-select" }, "DAI"),
        button("deposit-coin-continue", address),
      )
    const privacy = () =>
      step(
        "Deposit privately",
        el("input", { "type": "checkbox", "data-testid": "deposit-privacy-agree" }),
        button("deposit-privacy-continue", coin),
      )
    setTimeout(() => {
      document.querySelector("main")!.replaceChildren(button("deposit-show-address", privacy))
    }, 100)
  })

  expect(await waitForDepositAddress(page)).toBe("0xsipa")
  await page.getByRole("navigation").getByRole("button", { name: "Home" }).click({ timeout: 1_000 })
  await expect(page.locator("body")).toHaveAttribute("data-home", "true")
})
