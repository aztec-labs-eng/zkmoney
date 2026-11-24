// The LinkLocator's pinned artifact on its own, for a reader that resolves short links without the
// rest of this package: no other artifact and no generated file, so it builds from a plain checkout.
// It is the archive under pinned/ that builds extract into the bundled artifact, so the class it
// derives is the bundled one (test/linkLocatorArtifact.test.ts).
import { loadContractArtifact, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"

async function pinnedBytes(): Promise<Uint8Array> {
  // Resolved on first use: a test environment whose module URL is not absolute never loads it.
  const PINNED = new URL("../pinned/link_locator/link_locator-LinkLocator.json.gz", import.meta.url)
  if (PINNED.protocol !== "file:") return new Uint8Array(await (await fetch(PINNED)).arrayBuffer())
  // Named through a variable so a browser bundle leaves the Node-only module out.
  const fs = "node:fs/promises"
  const { readFile } = (await import(/* @vite-ignore */ fs)) as typeof import("node:fs/promises")
  return new Uint8Array(await readFile(PINNED))
}

/** A server may have already ungzipped the archive (Content-Encoding: gzip), so check the magic. */
function json(bytes: Uint8Array): Promise<unknown> {
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b
  const body = new Blob([bytes]).stream()
  return new Response(gzipped ? body.pipeThrough(new DecompressionStream("gzip")) : body).json()
}

let loading: Promise<ContractArtifact> | undefined

/** The pinned LinkLocator artifact, parsed once per page. */
export function pinnedLinkLocatorArtifact(): Promise<ContractArtifact> {
  loading ??= pinnedBytes()
    .then(json)
    .then((artifact) => loadContractArtifact(artifact as NoirCompiledContract))
  loading.catch(() => {
    loading = undefined
  })
  return loading
}
