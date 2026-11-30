/**
 * Runs `then` once every finite animation under `el` whose target `pick` keeps has finished or been
 * canceled, and returns what cancels the wait. With none running, as under reduced motion, it runs
 * on the next microtask.
 */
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
