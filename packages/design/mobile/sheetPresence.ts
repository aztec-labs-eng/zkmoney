/** A sheet element as `Sheet.Presence` tells sheets apart: by component and key. */
export interface ShownSheet {
  type: unknown
  key: string | null
}

/** What `Sheet.Presence` keeps between renders. */
export interface PresenceState<E extends ShownSheet> {
  /** The sheet on screen, or sliding away from it. */
  shown?: E
  /** The page took `shown` down or swapped it, so it never shows again. */
  closing: boolean
  /** iOS has dismissed `shown`. */
  gone: boolean
  /** How many `Sheet`s are mounted under `shown`. */
  mounted: number
  /** Counts the sheets shown, so each new one mounts afresh. */
  round: number
}

export const NO_SHEET: PresenceState<never> = { closing: false, gone: false, mounted: 0, round: 0 }

function leaving<E extends ShownSheet>({ shown, closing }: PresenceState<E>, next?: E) {
  return !!shown && (closing || !next || next.type !== shown.type || next.key !== shown.key)
}

/**
 * The state once the page shows `next`, the same object when nothing changes. A leaving sheet stays
 * until iOS has dismissed it, or at once when it mounted no `Sheet`, and then `next` takes its
 * place as a sheet of its own.
 */
export function settle<E extends ShownSheet>(state: PresenceState<E>, next?: E): PresenceState<E> {
  if (leaving(state, next)) {
    if (state.gone || state.mounted === 0) {
      return { ...state, shown: next, closing: false, gone: false, round: state.round + 1 }
    }
    return state.closing ? state : { ...state, closing: true }
  }
  return next && next !== state.shown ? { ...state, shown: next } : state
}

/** What a settled state renders, and whether iOS should present it. */
export function view<E extends ShownSheet>(state: PresenceState<E>, next?: E) {
  const away = leaving(state, next)
  return { element: away ? state.shown : next, presented: !away && !state.gone }
}
