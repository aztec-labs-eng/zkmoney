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
  // . 2566521e packages/contracts/contracts/fee_paying/claim_fpc (profile 0.1.0 to 0.5.0)
  "0x302eef07488415309a38be86695bc85293867d69deff4182c8dc9e49da8f5a69": {
    family: "claimFpc",
    interfaceId: "claim-fpc-v1",
    load: () => import("./claim_fpc-2566521e.js"),
  },
  // . 2566521e packages/contracts/contracts/paylink/paylink_direct (profile 0.1.0 to 0.4.0)
  "0x244c09a8568624f478cb43a580d70c0890416630be6e6f749c41216c3b488e27": {
    family: "paylinkDirect",
    interfaceId: "paylink-direct-v1",
    load: () => import("./paylink_direct-2566521e.js"),
  },
  // . 2566521e packages/contracts/contracts/paylink/paylink_email (profile 0.1.0 to 0.4.0)
  "0x0aefad6304b091f9502634264d6d60638b5ab9ee8aae80f7e8ce9a134c2f2167": {
    family: "paylinkEmail",
    interfaceId: "paylink-email-v1",
    load: () => import("./paylink_email-2566521e.js"),
  },
  // . 7d589b1c packages/contracts/contracts/paylink/paylink_direct (profile 0.5.0 to 0.8.0)
  "0x0bf8393647036554d409460b20b4cb43cadc322b132540066317f6da9f260cf1": {
    family: "paylinkDirect",
    interfaceId: "paylink-direct-v2",
    load: () => import("./paylink_direct-7d589b1c.js"),
  },
  // . 7d589b1c packages/contracts/contracts/paylink/paylink_email (profile 0.5.0 to 0.8.0)
  "0x20b066445178f0e441449d55e770702f6ed234d9594bf9741030926848eb90c4": {
    family: "paylinkEmail",
    interfaceId: "paylink-email-v2",
    load: () => import("./paylink_email-7d589b1c.js"),
  },
}
