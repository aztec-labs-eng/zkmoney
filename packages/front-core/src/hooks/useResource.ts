import { useMemo } from "react"
import { demanding, type Resource, type ResourceState } from "../engine/resource"
import { memoryStore } from "../engine/store"
import { useStore } from "./useStore"

const NONE = memoryStore<ResourceState<never>>({ status: "pending" }).readonly

const readyValue = <T>(state: ResourceState<T>): T | undefined =>
  state.status === "ready" ? state.value : undefined

/**
 * A resource's state. Reading never demands it unless `demand` is set: then the view that reads it
 * starts it, so a page that shows no such view never reads it.
 */
export function useResourceState<T>(
  r: Resource<T> | null | undefined,
  demand = false,
): ResourceState<T> {
  return useStore(useRead(r, demand))
}

/** A resource's value once it is ready; see {@link useResourceState} for `demand`. */
export function useResource<T>(r: Resource<T> | null | undefined, demand = false): T | undefined {
  return useStore<ResourceState<T>, T | undefined>(useRead(r, demand), readyValue)
}

const useRead = <T>(r: Resource<T> | null | undefined, demand: boolean) =>
  useMemo(() => (r ? (demand ? demanding(r) : r) : NONE), [r, demand])
