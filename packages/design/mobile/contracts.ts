/*
 * Compiled by `pnpm typecheck`: each component a contract covers takes the contract's props, through the
 * export the inventory names for the app. A failure names the component.
 */
import type { ComponentContracts, components } from "../core/src/components"
import type * as ds from "./index"

type Takes<Props, Contract> = {
  [K in keyof Contract]-?: K extends keyof Props
    ? Contract[K] extends Props[K]
      ? true
      : false
    : false
}[keyof Contract]

type AppProps<K extends keyof ComponentContracts> = Parameters<
  (typeof ds)[(typeof components)[K]["native"]]
>[0]

type Broken = {
  [K in keyof ComponentContracts]: Takes<AppProps<K>, ComponentContracts[K]> extends true
    ? never
    : K
}[keyof ComponentContracts]

export const contractsHold: [Broken] extends [never] ? true : Broken = true
