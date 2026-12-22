export function afterAnimations(el: Element, pick: (target: Element) => boolean, then: () => void) {
  let live = true
  const running = (el.getAnimations?.({ subtree: true }) ?? []).filter((animation) => {
    const effect = animation.effect as KeyframeEffect | null
    return effect?.getTiming().iterations !== Infinity && !!effect?.target && pick(effect.target)
  })
  void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
    if (live) then()
  })
  return () => {
    live = false
  }
}
