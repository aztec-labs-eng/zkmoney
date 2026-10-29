import { memoryStore } from "@obsidion/front-core"

/**
 * The previous account the watcher reports, as a store for the session's bell: the session cannot
 * import the watcher, which imports the session.
 */
export const previousAccountAddress = memoryStore<string | undefined>(undefined)
