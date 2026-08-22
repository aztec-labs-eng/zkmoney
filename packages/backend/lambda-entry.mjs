// Lambda RIC entry. The runtime client resolves a handler only as .mjs/.js/.cjs, so a TypeScript
// handler is reached through here: LAMBDA_ENTRY names its absolute path.
//
// tsx registers from this file rather than through NODE_OPTIONS, because a bare `tsx` specifier
// resolves from the importer and pnpm keeps it under packages/backend, not the task root.
//
// The handler import stays inside the invocation so module init keeps well clear of Lambda's 10s
// init budget — the heavy Aztec graph is loaded by the handler itself.

import { register } from "tsx/esm/api"

register()

export const handler = async (event, context) =>
  (await import(process.env.LAMBDA_ENTRY)).handler(event, context)
