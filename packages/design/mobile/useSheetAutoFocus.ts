import { useContext, useEffect, useRef, type ComponentRef } from "react"
import { Keyboard, Platform, TextInput } from "react-native"
import { deferSheetAutoFocus, startSheetAutoFocus, type SheetAutoFocus } from "./sheetAutoFocus"
import { SheetScroll } from "./sheetScroll"

/**
 * Hands `autoFocus` straight to `TextInput` everywhere except inside an Android `Sheet`, where
 * `Sheet` mounts in Material's modal dialog window and native `autoFocus` fires before that window
 * can open the keyboard.
 */
export function useSheetAutoFocus(autoFocus?: boolean, editable?: boolean) {
  const ref = useRef<ComponentRef<typeof TextInput>>(null)
  const active = useRef<SheetAutoFocus | undefined>(undefined)
  const inSheet = useContext(SheetScroll) !== undefined
  const deferred = deferSheetAutoFocus(Platform.OS, inSheet, autoFocus, editable)

  useEffect(() => {
    if (!deferred) return
    // Opening a sheet in Android's dialog window leaves an input on the screen behind it focused;
    // blur it first so it does not look like the user tapped another field inside the sheet.
    const prior = TextInput.State.currentlyFocusedInput()
    if (prior != null && prior !== ref.current) TextInput.State.blurTextInput(prior)
    const controller = startSheetAutoFocus({
      focus: () => ref.current?.focus(),
      blur: () => ref.current?.blur(),
      isFocused: () => ref.current?.isFocused() ?? false,
      otherFocused: () => {
        const current = TextInput.State.currentlyFocusedInput()
        return current != null && current !== ref.current
      },
      keyboardVisible: () => Keyboard.isVisible(),
      schedule: (fn, ms) => {
        const timer = setTimeout(fn, ms)
        return () => clearTimeout(timer)
      },
      nextFrame: (fn) => {
        const frame = requestAnimationFrame(fn)
        return () => cancelAnimationFrame(frame)
      },
    })
    active.current = controller
    const shown = Keyboard.addListener("keyboardDidShow", () => controller.onKeyboardShow())
    return () => {
      shown.remove()
      controller.stop()
      if (active.current === controller) active.current = undefined
    }
  }, [deferred])

  return {
    ref,
    autoFocus: deferred ? false : autoFocus,
    onFocus: () => active.current?.onFocus(),
    onBlur: () => active.current?.onBlur() ?? true,
    onTyped: () => active.current?.onTyped(),
  }
}
