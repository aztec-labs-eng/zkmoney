import { useRef, useState } from "react"

/**
 * What a field does with `value`, the engine's copy of its text, given what it sent and has not
 * seen back yet. An echo of its own typing is dropped, so a slow echo never undoes a later key. Any
 * other value, such as Fill in's, replaces the text.
 */
export function afterEcho(
  sent: readonly string[],
  value: string,
): { sent: readonly string[]; adopt: boolean } {
  const at = sent.indexOf(value)
  return at < 0 ? { sent: [], adopt: true } : { sent: sent.slice(at + 1), adopt: false }
}

/**
 * A text field whose text the engine holds: it shows what was typed at once, sends each change,
 * and takes the engine's text only when it is not an echo of its own typing. `sent` is what the
 * engine takes of the text, such as a trimmed name, which it echoes back.
 */
export function useEchoed(
  value: string,
  send: (text: string) => void,
  sent: (text: string) => string = (text) => text,
): [string, (text: string) => void] {
  const [typed, setTyped] = useState(value)
  const [seen, setSeen] = useState(value)
  const unseen = useRef<readonly string[]>([])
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
      const taken = sent(text)
      unseen.current = [...unseen.current, taken]
      send(taken)
    },
  ]
}
