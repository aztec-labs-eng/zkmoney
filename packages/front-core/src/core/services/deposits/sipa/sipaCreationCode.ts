/**
 * ERC-1167 "clone with immutable args" init-code template (OpenZeppelin 5.6.1
 * `Clones._cloneCodeWithImmutableArgs`) — the scheme `SIPAFactory` uses to deploy
 * each SIPA at the pinned vendor/oxide commit. `computeSIPAAddress` assembles:
 *
 *   0x61 ‖ uint16(args.length + 0x2d) ‖ HEAD ‖ sipaImplementation ‖ TAIL ‖ args
 *
 * then CREATE2(salt 0, keccak256(initCode), deployer = Registry). Unlike the old
 * full-constructor creation code, this template is a fixed OZ constant — not derived
 * from the vendored SIPA bytecode — so the load-bearing check is the anvil parity
 * test (computeSIPAAddress === the rebuilt Registry.predictSIPA), not a byte-for-byte
 * compare against a vendored artifact.
 */

/** The ERC-1167 runtime proxy length (45 bytes) added to the immutable-args length in the size prefix. */
export const CLONE_RUNTIME_BASE_LENGTH = 0x2d

/** Init-code bytes between the size prefix and the implementation address (creation prefix + runtime head). */
export const CLONE_INITCODE_HEAD = "0x3d81600a3d39f3363d3d373d3d3d363d73"

/** Init-code bytes after the implementation address (runtime tail), before the immutable args. */
export const CLONE_INITCODE_TAIL = "0x5af43d82803e903d91602b57fd5bf3"
