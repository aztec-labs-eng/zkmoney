/** One config and one set of reads per page: every session reads what ContractService was built from. */
import { expect, it, vi } from "vitest"
import { openPage, pageSessionDeps } from "../../src/app/sessionDeps"
import { namespaceOf } from "../../src/session/session"
import { sandboxBoot } from "../support/seedBootConfig"

it("hands every session its page, over the boot's config", async () => {
  const boot = await sandboxBoot()
  const page = openPage(boot)
  const visitor = pageSessionDeps(page)(namespaceOf(null))
  const account = pageSessionDeps(page)(namespaceOf("a1"))

  expect(page.config).toBe(boot.config)
  expect(boot.contractServiceOptions.oxideEnvProfile).toBe(boot.config.oxideProfile)
  for (const deps of [visitor, account]) expect(deps.page).toBe(page)
})

it("counts its tab as active from the page's start until the gate says when", async () => {
  const page = openPage(await sandboxBoot())
  expect(page.activeSince.get()).toBe(performance.timeOrigin)
})

it("boots the wallet on a demand after the tab opens its store, never on one before", async () => {
  const page = openPage(await sandboxBoot())
  const create = vi.fn(() => new Promise<never>(() => {}))
  page.wallet.demand()
  page.openWallet({} as never, {} as never, create)
  await Promise.resolve()
  expect(create).not.toHaveBeenCalled()
  expect(page.walletDemanded.get()).toBe(false)
  page.wallet.demand()
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
  expect(page.walletDemanded.get()).toBe(true)
})
