import { beforeAll, describe, expect, it } from "vitest"
import { getConfig } from "../../../../src/config/env"
import { upgradeRunAccount } from "../../../../src/features/migration/upgradeRunAccount"
import { seedBootConfig } from "../../../support/seedBootConfig"

beforeAll(seedBootConfig)

describe("upgradeRunAccount", () => {
  it("names the account a run's destination portal pays into", () => {
    const main = getConfig().oxideProfile.portal.toLowerCase()
    expect(upgradeRunAccount(`metadata-migration/${main}/0xv5portal/0xacct`)).toBe("main")
    expect(upgradeRunAccount("metadata-migration/0xsavings/0xv5portal/0xacct")).toBe("savings")
  })

  it("names an upgrade another device inferred from its deposits the same way", () => {
    const main = getConfig().oxideProfile.portal.toLowerCase()
    expect(upgradeRunAccount(`chain-upgrade/${main}`)).toBe("main")
    expect(upgradeRunAccount("chain-upgrade/0xsavings")).toBe("savings")
  })
})
