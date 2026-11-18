import { REQUESTS_PATH } from "../nonContactView"

/** The route of a split bill's page, by the split's index. */
export const SPLIT_ROUTE = `${REQUESTS_PATH}/split/:index`

export const splitPath = (index: number) => `${REQUESTS_PATH}/split/${index}`

/** What New request hands a split's page it just created. */
export interface SplitScreenState {
  ready?: boolean
  /** The tagged shares whose request did not reach their contact. */
  unsent?: readonly number[]
}
