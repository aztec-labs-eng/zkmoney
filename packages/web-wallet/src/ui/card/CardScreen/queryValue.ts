import type { QueryState } from "@obsidion/front-core"

/** A Query's value once it is ready; undefined while it loads or when its last load failed. */
export function queryValue<T>(state: QueryState<T>): T | undefined {
  return state.status === "ready" ? state.value : undefined
}

/** A Query's failure, whether or not an older value stays beside it. */
export function queryError<T>(state: QueryState<T>): unknown {
  return state.error ?? (state.status === "failed" ? state.error : undefined)
}
