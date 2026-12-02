/** One config and one set of reads per page: every session reads what ContractService was built from. */
import { expect, it, vi } from "vitest"
import { valueOf, type BridgeInProvider } from "@obsidion/front-core"
import { createPace } from "@obsidion/core/cadence"
import { openPage, pageSessionDeps } from "../../src/app/sessionDeps"
import { namespaceOf } from "../../src/session/session"
import { sandboxBoot } from "../support/seedBootConfig"
import { testErrors } from "../support/errors"

it("hands every session its page, over the boot's config", async () => {
  const boot = await sandboxBoot()
  const page = openPage(boot, { errors: testErrors() })
  const visitor = pageSessionDeps(page).open(namespaceOf(null))
  const account = pageSessionDeps(page).open(namespaceOf("a1"))

  expect(page.config).toBe(boot.config)
  expect(boot.contractServiceOptions.oxideEnvProfile).toBe(boot.config.oxideProfile)
  for (const deps of [visitor, account]) expect(deps.page).toBe(page)
})

it("polls on the pace the boot hands it", async () => {
  const pace = createPace()
  expect(openPage(await sandboxBoot(), { pace, errors: testErrors() }).pace).toBe(pace)
})

it("counts its tab as active from the page's start until the gate says when", async () => {
  const page = openPage(await sandboxBoot(), { errors: testErrors() })
  expect(page.activeSince.get()).toBe(performance.timeOrigin)
})

it("bridges in through a demo's bridge in place of the profile's, and none without a bridge", async () => {
  const boot = await sandboxBoot()
  const across = { apiUrl: "https://across.example/api", chains: [], oxide: {} }
  const fake: BridgeInProvider = { quote: vi.fn(), status: vi.fn() }
  const demo = openPage(
    { ...boot, config: { ...boot.config, features: { across } } },
    { bridgeInProvider: fake, errors: testErrors() },
  )
  expect(valueOf(demo.bridgeInProvider)).toBe(fake)
  expect(valueOf(demo.bridgeInDeposits)).toBeNull()
  const none = openPage(
    { ...boot, config: { ...boot.config, features: {} } },
    { errors: testErrors() },
  )
  expect(valueOf(none.bridgeInProvider)).toBeNull()
})
