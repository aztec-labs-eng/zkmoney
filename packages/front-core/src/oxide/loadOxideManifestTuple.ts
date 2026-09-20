// Compatibility export for existing front-core consumers. The implementation is a lightweight
// domain leaf shared with backend services, so neither side needs to depend on the other.
export { loadOxideManifestTuple, type LoadOxideManifestOpts } from "@obsidion/oxide-manifest"
