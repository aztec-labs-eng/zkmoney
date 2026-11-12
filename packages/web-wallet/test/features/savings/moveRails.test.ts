// @vitest-environment node
import {
  holdingCatalog,
  pinnedHoldings,
  pinnedOxideDeployment,
  type DeploymentHoldings,
} from "@obsidion/core/oxide"
import type { BoundRail } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import prod from "../../../../front-core/test/fixtures/oxideReleases.v6-prod.json"
import staging from "../../../../front-core/test/fixtures/oxideReleases.v6-staging.json"
import { moveRails } from "../../../src/features/savings/movesSession"

type Routes = Parameters<typeof moveRails>[2]

/** The rails `listed` binds over `deployment`, and how many executor ports it built. */
const bind = (deployment: DeploymentHoldings, listed: readonly string[] | undefined) => {
  let executorPorts = 0
  const routes: Routes = {
    sky: () => ({ rail: "skyEscrow" } as ReturnType<Routes["sky"]>),
    executor: () => {
      executorPorts += 1
      return { rail: "executor" } as ReturnType<Routes["executor"]>
    },
  }
  const { holdings } = holdingCatalog(deployment, listed)
  const rails = moveRails(deployment.holdings, holdings, routes).map((rail: BoundRail) =>
    rail((r) => ({ rail: r.routes.rail, holdings: r.holdings.map((h) => h.id) })),
  )
  return { rails, executorPorts }
}

const pinned = (manifest: unknown, portal: string) =>
  pinnedHoldings(pinnedOxideDeployment(manifest, { portal }))

describe("moveRails", () => {
  const committed = [staging, prod].flatMap((manifest) =>
    manifest.deployments.map((entry) => pinned(manifest, entry.bridges[0]!.portal)),
  )

  it("binds only the Sky rail on every committed staging and production deployment", () => {
    for (const deployment of committed) {
      const sky = deployment.holdings.map((h) => h.id)
      for (const listed of [undefined, [], sky]) {
        expect(bind(deployment, listed)).toEqual({
          rails: [{ rail: "skyEscrow", holdings: sky }],
          executorPorts: 0,
        })
      }
    }
  })

  it("binds the executor rail only when the profile lists a vault on it", () => {
    const entry = staging.deployments[1]!
    const vault = {
      project: "position",
      bridges: { main: "brg-tst-v6b", position: "brg-susds-v6b" },
      contracts: {},
      variables: { conversion: "Psm" },
    }
    const withVault = {
      ...staging,
      deployments: [
        staging.deployments[0],
        { ...entry, features: { ...entry.features, "fea-vault-psm-v6b": vault } },
      ],
    }
    const deployment = pinned(withVault, entry.bridges[1]!.portal)

    expect(bind(deployment, ["fea-sky-v6b"])).toEqual({
      rails: [{ rail: "skyEscrow", holdings: ["fea-sky-v6b"] }],
      executorPorts: 0,
    })
    expect(bind(deployment, ["fea-vault-psm-v6b"])).toEqual({
      rails: [
        { rail: "skyEscrow", holdings: ["fea-sky-v6b"] },
        { rail: "executor", holdings: ["fea-vault-psm-v6b"] },
      ],
      executorPorts: 1,
    })
  })
})
