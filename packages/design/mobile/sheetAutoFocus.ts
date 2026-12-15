/**
 * Whether a field defers `autoFocus` until Android's modal bottom sheet dialog has window focus.
 * Material's `ModalBottomSheet` mounts in its own dialog window, whose `onAttachedToWindow` runs
 * `ReactEditText`'s `autoFocus` before the window has focus, so Android drops the keyboard request.
 */
export function deferSheetAutoFocus(
  os: string,
  inSheet: boolean,
  autoFocus: boolean | undefined,
  editable: boolean | undefined,
) {
  return os === "android" && inSheet && !!autoFocus && editable !== false
}

/** Delay before focusing so Android's bottom sheet dialog gains window focus first. */
export const FIRST_FOCUS_MS = 150

/**
 * Delay after the first attempt before retrying once if the keyboard still has not opened, long
 * enough that a keyboard already sliding up reports `keyboardDidShow` first.
 */
export const RETRY_FOCUS_MS = 350

export interface SheetAutoFocusHost {
  focus(): void
  blur(): void
  isFocused(): boolean
  otherFocused(): boolean
  keyboardVisible(): boolean
  schedule(fn: () => void, ms: number): () => void
  nextFrame(fn: () => void): () => void
}

export interface SheetAutoFocus {
  onFocus(): void
  /** Returns `false` when the blur came from the retry cycle so the field keeps its focus rim. */
  onBlur(): boolean
  onTyped(): void
  onKeyboardShow(): void
  stop(): void
}

/**
 * Focuses an auto-focused field inside an Android sheet once the sheet's dialog window can accept
 * the keyboard, retrying once if the first attempt raced window focus. Stops if the user already
 * focused this field, focused another field, blurred it, or started typing.
 */
export function startSheetAutoFocus(host: SheetAutoFocusHost): SheetAutoFocus {
  let done = false
  let attempted = false
  let retrying = false
  let pendingRetryBlur = false
  let cancel: (() => void) | undefined

  const finish = (keepRetryBlur = false) => {
    done = true
    retrying = false
    if (!keepRetryBlur) pendingRetryBlur = false
    cancel?.()
    cancel = undefined
  }

  const retry = () => {
    cancel = undefined
    if (done) return
    if (host.keyboardVisible() || host.otherFocused()) return finish()
    if (!host.isFocused()) {
      host.focus()
      return finish()
    }
    // `TextInputState.focusTextInput` is a no-op while the input already holds focus, so clear
    // focus first and request it again on the next frame to ask Android for the keyboard.
    retrying = true
    pendingRetryBlur = true
    host.blur()
    cancel = host.nextFrame(() => {
      cancel = undefined
      if (done) return
      if (host.otherFocused()) return finish()
      host.focus()
      finish(true)
    })
  }

  cancel = host.schedule(() => {
    cancel = undefined
    if (done) return
    if (host.otherFocused()) return finish()
    attempted = true
    host.focus()
    if (!done) cancel = host.schedule(retry, RETRY_FOCUS_MS)
  }, FIRST_FOCUS_MS)

  return {
    onFocus() {
      if (!retrying) pendingRetryBlur = false
      if (done) return
      // A focus before the first attempt came from the user's tap, which already opens the keyboard.
      if (!attempted) finish()
    },
    onBlur() {
      if (pendingRetryBlur) {
        pendingRetryBlur = false
        return false
      }
      if (!done && !retrying && attempted) finish()
      return true
    },
    onTyped() {
      finish()
    },
    onKeyboardShow() {
      if (done || retrying) return
      if (attempted || host.otherFocused()) finish()
    },
    stop() {
      finish()
    },
  }
}
