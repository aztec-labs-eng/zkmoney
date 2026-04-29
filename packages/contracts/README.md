# @obsidion/contracts

## What belongs here

Noir contract artifacts, contract codegen output, and the TS service
layer that loads compiled artifacts into PXE. If it touches a `.nr`
file, the codegen pipeline, or the runtime that wires those into a
service base class, it belongs in this package. Re-exports types and
constants from `@obsidion/core` for backward compatibility.

What does NOT belong here:

- Anything that calls `contract.methods.X()` against a deployed instance
  → `@obsidion/sdk`.
- Storage classes, HTTP services, or business logic that doesn't load
  artifacts → `@obsidion/front-core`.
- Mobile-only runtime adapters (RN/Expo/JSI/SwiftUI) →
  `wallet-mobile/src/`.

See the root `CLAUDE.md` "Package Layering" section for the full rule
set, decision tree, and gotchas.
