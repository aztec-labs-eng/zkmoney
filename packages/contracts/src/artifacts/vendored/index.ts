// Generated from ./versions.json by scripts/build_vendored_artifacts.mjs — do not edit.
//
// Retired contract versions, one lazy import per class id. Reachable only through the
// `@obsidion/contracts/vendored` subpath (the package index never imports this table), and a
// composition root opts in with `registerVendoredArtifacts(VENDORED_ARTIFACTS)`. The artifacts
// themselves are compiled at build time from the pinned sources into target/.
import type { VendoredArtifactTable } from "../../services/vendoredArtifacts.js"

export const VENDORED_ARTIFACTS: VendoredArtifactTable = {
  // vendor/oxide 741b3907 noir-projects/oxide_token_contract (staging v3 and v6)
  "0x2afdcb5de9a6405140132a57b08a205447cb5a8f69f69c0409112fd214e52f20": {
    family: "oxideToken",
    interfaceId: "oxide-token-v1",
    load: () => import("./oxide_token_contract-741b3907.js"),
  },
  // vendor/oxide 741b3907 noir-projects/sipa_broadcaster_contract (staging v3 and v6)
  "0x1b30d12f7efad3110effba6a034e430756463aed1d46c24aeae95c735333f38c": {
    family: "sipaBroadcaster",
    interfaceId: "sipa-broadcaster-v1",
    load: () => import("./sipa_broadcaster_contract-741b3907.js"),
  },
}
