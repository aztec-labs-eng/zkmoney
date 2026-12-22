import { NO_SERVICE, type ServiceState } from "../engine/runtime/service"
import type { ReadonlyStore } from "../engine/store/store"
import { useStore } from "./useStore"

const held = <T>(state: ServiceState<T>): T | undefined =>
  state.status === "ready" ? state.value : undefined

export function useResource<T>(
  r: ReadonlyStore<ServiceState<T>> | null | undefined,
): T | undefined {
  return useStore<ServiceState<T>, T | undefined>(r ?? NO_SERVICE, held)
}
