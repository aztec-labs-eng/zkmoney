import type { DeploymentHoldings, OxideBridge, SkyEscrowHolding } from "@obsidion/core/oxide"

export const skyHolding = (held: Partial<OxideBridge>, id = "fea-sky"): SkyEscrowHolding =>
  ({
    id,
    kind: "yield",
    rail: "skyEscrow",
    l2Token: held.l2Token,
    held,
    base: {},
    terms: "erc4626",
    conversion: "DaiUsds",
    escrow: { factory: `0x${"fa".repeat(20)}`, withdrawalExecutor: `0x${"e5".repeat(20)}` },
    executorView: {
      id,
      kind: "yield",
      rail: "executor",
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
    },
  } as SkyEscrowHolding)

export const holdingsOf = (...held: Partial<OxideBridge>[]): DeploymentHoldings => ({
  holdings: held.map((bridge, i) => skyHolding(bridge, `fea-sky-${i}`)),
  rejected: [],
})
