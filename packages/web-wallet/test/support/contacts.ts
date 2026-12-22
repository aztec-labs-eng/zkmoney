import { createContacts, memoryBackend, openDatabase } from "@obsidion/front-core"

export const testContacts = () =>
  createContacts({ db: openDatabase(memoryBackend()), now: () => Date.now() })
