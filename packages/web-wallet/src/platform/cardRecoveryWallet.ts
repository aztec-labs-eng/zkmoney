import { createEphemeralPxeStore } from "@obsidion/front-core/opfs"
import { openCardFinalizedReader, type CardFinalizedControlInput } from "@obsidion/sdk/card"

/** Cold recovery sync runs only on demand. Cancellation waits for non-abortable PXE calls to finish. */
export async function readCardRecoveryControl(
  input: CardFinalizedControlInput,
  signal?: AbortSignal,
  io = { createStore: createEphemeralPxeStore, openReader: openCardFinalizedReader },
) {
  signal?.throwIfAborted()
  const store = await io.createStore()
  let reader: Awaited<ReturnType<typeof openCardFinalizedReader>> | undefined
  try {
    signal?.throwIfAborted()
    reader = await io.openReader(input, store)
    signal?.throwIfAborted()
    const result = await reader.read(signal)
    signal?.throwIfAborted()
    return result
  } finally {
    if (reader) await reader.close()
    else await store.close()
  }
}
