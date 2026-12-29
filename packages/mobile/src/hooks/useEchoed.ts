import { useState } from "react"
import { echoState, replyEcho, syncEcho, typeEcho, type Sent } from "../logic/echo/echo"

const repliedOk = (reply: unknown): boolean =>
  !(typeof reply === "object" && reply !== null && "ok" in reply && reply.ok === false)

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
  const [state, setState] = useState(() => echoState(value))
  const current = syncEcho(state, value)
  if (current !== state) setState(current)
  return [
    current.typed,
    (text) => {
      const one: Sent = { text: sent(text) }
      setState((prev) => typeEcho(syncEcho(prev, value), text, one))
      void send(one.text).then(
        (reply) => setState((prev) => replyEcho(prev, one, repliedOk(reply))),
        () => setState((prev) => replyEcho(prev, one, false)),
      )
    },
  ]
}
