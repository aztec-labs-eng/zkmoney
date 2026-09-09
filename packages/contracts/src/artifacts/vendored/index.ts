/**
 * Compiled artifacts of retired contract versions, one per class id, each behind its own dynamic
 * import so a bundler emits it as a separate chunk and the entry bundle carries none of them.
 *
 * Reachable only through the `@obsidion/contracts/vendored` subpath: the package index never
 * imports this table, so a bundler that cannot code-split (Metro) only pays for it when a
 * composition root asks. A root opts in with `registerVendoredArtifacts(VENDORED_ARTIFACTS)`.
 *
 * Keys are lowercase class ids and MUST equal the artifact's computed class id — the parity test
 * in `test/artifacts/vendoredClassIds.test.ts` fails otherwise. Add entries with
 * `scripts/vendor-artifact.mjs`, newest first within a family. Remove an entry only when no
 * manifest entry or profile version references its class id any more.
 */
import type { VendoredArtifactTable } from "../../services/vendoredArtifacts.js"

export const VENDORED_ARTIFACTS: VendoredArtifactTable = {
  // oxide 741b3907: staging v3 and v6 share these classes.
  "0x2afdcb5de9a6405140132a57b08a205447cb5a8f69f69c0409112fd214e52f20": {
    family: "oxideToken",
    interfaceId: "oxide-token-v1",
    load: () => import("./oxide_token-2afdcb5d.js"),
  },
  "0x1b30d12f7efad3110effba6a034e430756463aed1d46c24aeae95c735333f38c": {
    family: "sipaBroadcaster",
    interfaceId: "sipa-broadcaster-v1",
    load: () => import("./sipa_broadcaster-1b30d12f.js"),
  },
}
