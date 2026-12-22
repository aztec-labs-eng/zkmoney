import type { DeploymentHoldings, Holding, OxideBridge } from "@obsidion/core/oxide"

/** A Sky holding whose held bridge is `held`, as far as a reader keys on it. */
export const skyHolding = (held: Partial<OxideBridge>, id = "fea-sky"): Holding =>
  ({
    id,
    kind: "yield",
    l2Token: held.l2Token,
    held,
    base: {},
    terms: "erc4626",
    conversion: "DaiUsds",
    executor: {
      id: "fea-multistep",
      address: `0x${"e0".repeat(20)}`,
      adapters: Object.fromEntries(
        ["portalDeposit", "erc4626", "skyConverter"].map((kind, i) => [
          kind,
          `0x${`a${i}`.repeat(20)}`,
        ]),
      ),
    },
  } as Holding)

/** A deployment's holdings: one Sky holding per held bridge. */
export const holdingsOf = (...held: Partial<OxideBridge>[]): DeploymentHoldings => ({
  holdings: held.map((bridge, i) => skyHolding(bridge, `fea-sky-${i}`)),
  rejected: [],
})
