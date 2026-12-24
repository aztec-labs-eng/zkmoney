import type { LinkKey } from "@obsidion/sdk"
import type { FieldLike } from "../../oxide/oxideAccountKeys"
import { indexedLinkKey } from "../linkKeys"

/** The key that signs the account's published request link number `index`, counting from 0. */
export const requestLinkKey = (masterSecret: FieldLike, index: number): LinkKey =>
  indexedLinkKey(masterSecret, "zk.money:request-link", index)
