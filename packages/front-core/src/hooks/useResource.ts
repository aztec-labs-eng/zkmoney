import type { ResourceState } from "../engine/resource"
import { memoryStore, type ReadonlyStore } from "../engine/store"
import { useStore } from "./useStore"

const NONE = memoryStore<ResourceState<never>>({ status: "pending" }).readonly

const readyValue = <T>(state: ResourceState<T>): T | undefined =>
  state.status === "ready" ? state.value : undefined

/** A resource's or a service's value once it is ready. Reading never starts it. */
export function useResource<T>(
  r: (ReadonlyStore<ResourceState<T>> & { readonly name: string }) | null | undefined,
): T | undefined {
  return useStore<ResourceState<T>, T | undefined>(r ?? NONE, readyValue)
}
