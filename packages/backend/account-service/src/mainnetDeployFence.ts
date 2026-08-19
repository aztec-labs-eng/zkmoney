/**
 * Whether a deploy-and-fund.local invocation must refuse mainnet. The mainnet factory is
 * authoritative once recorded (address-registry l1Addresses.mainnet.factory) and deploys through
 * the main contracts deploy only — this script's deploy modes CREATE unconditionally and overwrite
 * the recorded slot without comparing. Read-only / top-up modes stay available; --factory-only is
 * checked on its own because its branch runs before the other mode flags are reconciled.
 */
export function refusesMainnetDeploy(
  chainId: bigint,
  modes: { factoryOnly: boolean; fundOnly: boolean; verify: boolean },
): boolean {
  return chainId === 1n && (modes.factoryOnly || (!modes.fundOnly && !modes.verify))
}
