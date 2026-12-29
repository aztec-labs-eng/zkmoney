import type { LinkKey } from "@obsidion/sdk"
import type { FieldLike } from "../../oxide/oxideAccountKeys"
import { indexedLinkKey } from "../linkKeys"

const REQUEST_LINK_LABEL = "zk.money:request-link"

/**
 * The key that signs the account's published request link number `index` on the rollup whose L1
 * address is `networkId`, counting from 0.
 */
export const requestLinkKey = (
  masterSecret: FieldLike,
  networkId: string,
  index: number,
): LinkKey => indexedLinkKey(masterSecret, REQUEST_LINK_LABEL, index, networkId)
