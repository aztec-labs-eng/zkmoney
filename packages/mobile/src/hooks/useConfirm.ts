import { useRef } from "react"
import { Alert } from "react-native"

/** What an alert asks before something that can't be undone. */
export interface Question {
  title: string
  body?: string
  /** The button that changes nothing. */
  keep: string
  /** The button that goes ahead. */
  act: string
}

/**
 * Asks in the phone's alert before `onAct` runs. One question at a time: a second tap before the
 * first shows would ask twice.
 */
export function useConfirm() {
  const asking = useRef(false)
  return ({ title, body, keep, act }: Question, onAct: () => void) => {
    if (asking.current) return
    asking.current = true
    const answered = () => {
      asking.current = false
    }
    Alert.alert(title, body, [
      { text: keep, style: "cancel", onPress: answered },
      {
        text: act,
        style: "destructive",
        onPress: () => {
          answered()
          onAct()
        },
      },
    ])
  }
}
