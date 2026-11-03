import type { MultiStepFeature } from "@obsidion/core/oxide"
import { getAddress, type Address } from "viem"
import type { VaultRouteDeployment } from "../../../src/oxide/positions/vaultDeployment.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)

export const DAI = address(0xda1)
export const USDS = address(0x05d5)
export const VAULT = address(0x7a01)
export const EXECUTOR = address(0xe1)
export const ERC4626_ADAPTER = address(0xad1)
export const PORTAL_DEPOSIT_ADAPTER = address(0xad2)
export const SKY_CONVERTER_ADAPTER = address(0xad3)
export const MAIN_PORTAL = address(0x9001)
export const POSITION_PORTAL = address(0x9002)

export const FEATURE: MultiStepFeature = {
  id: "fea-multistep-v6",
  multiStepExecutor: EXECUTOR,
  erc4626Adapter: ERC4626_ADAPTER,
  portalDepositAdapter: PORTAL_DEPOSIT_ADAPTER,
  skyConverterAdapter: SKY_CONVERTER_ADAPTER,
}

const base = {
  chainId: 1n,
  executor: EXECUTOR,
  erc4626Adapter: ERC4626_ADAPTER,
  portalDepositAdapter: PORTAL_DEPOSIT_ADAPTER,
  main: { portal: MAIN_PORTAL, token: DAI },
  position: { portal: POSITION_PORTAL },
}

/** A vault of DAI. */
export const DAI_VAULT: VaultRouteDeployment = {
  ...base,
  conversion: "None",
  vault: { address: VAULT, asset: DAI },
}

/** A vault of USDS, reached through Sky's converter. */
export const USDS_VAULT: VaultRouteDeployment = {
  ...base,
  conversion: "DaiUsds",
  skyConverter: { address: SKY_CONVERTER_ADAPTER, dai: DAI, usds: USDS },
  vault: { address: VAULT, asset: USDS },
}
