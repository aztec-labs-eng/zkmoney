import type { MultiStepFeature } from "@obsidion/core/oxide"
import { getAddress, type Address, type PublicClient } from "viem"
import { daiUsdsConversion } from "../../../src/oxide/positions/conversions/daiUsds.js"
import { noConversion } from "../../../src/oxide/positions/conversions/none.js"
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
  adapters: {
    erc4626: ERC4626_ADAPTER,
    portalDeposit: PORTAL_DEPOSIT_ADAPTER,
    skyConverter: SKY_CONVERTER_ADAPTER,
  },
}

/** A chain whose Sky converter swaps `dai` and USDS. */
export const converterChain = (dai: Address = DAI) =>
  ({
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      if (address === SKY_CONVERTER_ADAPTER && functionName === "DAI") return dai
      if (address === SKY_CONVERTER_ADAPTER && functionName === "USDS") return USDS
      throw new Error(`unexpected read ${functionName} on ${address}`)
    },
  } as unknown as PublicClient)

export const NONE = await noConversion.bind(converterChain(), FEATURE, 1n)
export const DAI_USDS = await daiUsdsConversion.bind(converterChain(), FEATURE, 1n)

const base = {
  chainId: 1n,
  executor: EXECUTOR,
  erc4626Adapter: ERC4626_ADAPTER,
  portalDepositAdapter: PORTAL_DEPOSIT_ADAPTER,
  main: { portal: MAIN_PORTAL, token: DAI },
  position: { portal: POSITION_PORTAL },
}

/** A vault of DAI, with no conversion. */
export const DAI_VAULT: VaultRouteDeployment = { ...base, vault: { address: VAULT, asset: DAI } }

/** A vault of USDS, with {@link DAI_USDS}. */
export const USDS_VAULT: VaultRouteDeployment = { ...base, vault: { address: VAULT, asset: USDS } }
