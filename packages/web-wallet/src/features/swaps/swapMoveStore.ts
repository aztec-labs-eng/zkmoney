import { SwapMoveStorage } from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

let store: SwapMoveStorage | undefined

/** The swaps this browser made, one store per page load. */
export function getSwapMoveStore(): SwapMoveStorage {
  return (store ??= new SwapMoveStorage(webStorage))
}
