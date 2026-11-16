/*
 * Compiled by `pnpm typecheck`: each component a contract covers takes the contract's props, through the web
 * export the inventory names. A failure names the component.
 */
import type { ComponentContracts, components } from "@obsidion/design-core/components"
import type * as ds from "../src/index"

type Takes<Props, Contract> = {
  [K in keyof Contract]-?: K extends keyof Props
    ? Contract[K] extends Props[K]
      ? true
      : false
    : false
}[keyof Contract]

type WebProps<K extends keyof ComponentContracts> = Parameters<
  (typeof ds)[(typeof components)[K]["web"]]
>[0]

type Broken = {
  [K in keyof ComponentContracts]: Takes<WebProps<K>, ComponentContracts[K]> extends true
    ? never
    : K
}[keyof ComponentContracts]

export const contractsHold: [Broken] extends [never] ? true : Broken = true
