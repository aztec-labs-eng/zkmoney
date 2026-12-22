import { useEffect, useLayoutEffect } from "react"
import type { DependencyList, EffectCallback } from "react"

export function useDomEffect(effect: EffectCallback, deps?: DependencyList): void {
  useEffect(effect, deps)
}

export function useDomLayoutEffect(effect: EffectCallback, deps?: DependencyList): void {
  useLayoutEffect(effect, deps)
}
