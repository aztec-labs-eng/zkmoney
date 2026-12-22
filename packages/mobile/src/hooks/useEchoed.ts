import { useRef, useState } from "react"
import { afterEcho, afterReply, type Sent } from "../logic/echo/echo"

/**
 * A text field whose text the engine holds: it shows what was typed at once, sends each change,
 * and takes the engine's text only when it is not an echo of its own typing. `sent` is what the
 * engine takes of the text, such as a trimmed name, which it echoes back. `send` settles once the
 * engine replied.
 */
export function useEchoed(
  value: string,
  send: (text: string) => Promise<unknown>,
  sent: (text: string) => string = (text) => text,
): [string, (text: string) => void] {
  const [typed, setTyped] = useState(value)
  const [seen, setSeen] = useState(value)
  const unseen = useRef<readonly Sent[]>([])
  if (value !== seen) {
    setSeen(value)
    const next = afterEcho(unseen.current, value)
    unseen.current = next.sent
    if (next.adopt) setTyped(value)
  }
  return [
    typed,
    (text) => {
      setTyped(text)
      const one = { text: sent(text) }
      unseen.current = [...unseen.current, one]
      void send(one.text).then(() => {
        unseen.current = afterReply(unseen.current, one)
      })
    },
  ]
}
