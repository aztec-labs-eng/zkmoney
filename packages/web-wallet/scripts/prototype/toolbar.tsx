import { WalletError } from "@obsidion/core/errors"
import { Agentation, type Annotation } from "agentation"
import { createRoot } from "react-dom/client"

/** Posts a batch of notes to the dev server, which relays it to the agent. */
async function send(output: string, annotations: Annotation[]): Promise<void> {
  const reply = await fetch("/__prototype/notes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      page: location.href,
      viewport: `${innerWidth}x${innerHeight}`,
      notes: output,
      sources: annotations.flatMap((note) => (note.sourceFile ? [note.sourceFile] : [])),
    }),
  })
  if (!reply.ok) throw new WalletError("invariant", await reply.text())
}

const host = document.createElement("div")
document.body.append(host)
createRoot(host).render(<Agentation appName="zk.money web wallet" onSubmit={send} />)
