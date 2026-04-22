# vendor-noir-libs

Vendored Noir libraries pinned to specific upstream versions, with dep overrides
applied where upstream tags have not caught up to current Noir semantics.

## Why vendored

Current Noir rejects `u1` as a generic type and restricts numeric generics to
integers/`Field`. Some transitive deps still pin pre-fix versions, and the libs
that own those pins do not publish updated tags. Vendoring is the only way to
break the chain without forking.

| Dir | Upstream | Rationale |
| --- | --- | --- |
| `noir_base64/` | `noir-lang/noir_base64 v0.4.2` | No upstream release fixes the `u1` generics; patched in-tree (`u1` → `u8`). |
| `noir_bignum/` | `noir-lang/noir-bignum v0.9.2` | Upstream v0.9.2 pins `poseidon v0.2.6` (old 2-arg `poseidon2_permutation`). Dep repointed to `poseidon v0.3.0`. |
| `noir_rsa/` | `zkpassport/noir_rsa v0.10.0` | Upstream pins `zkpassport/sha512 v0.1.1` (old `u1`). Dep repointed to local `sha512` + local `bignum`. |
| `sha512/` | `zkpassport/sha512 v0.2.0` | Used as a local target for `noir_rsa`'s sha512 dep. v0.2.0 is clean upstream; vendored purely to make the path-based dep reachable. |

## Consumers

- `contracts/libs/jwt` → `base64`, `rsa`, `bignum` via local paths.
- `contracts/alpha/alpha_account` → `base64`.
- `contracts/account_modules/auth/webauthn` → `base64`.

Anything that imports the affected libs transitively (e.g. `email_registry`,
`paylink_email`) inherits the vendored versions through `jwt`.

## Maintenance

When bumping aztec-nr or Noir versions, re-check upstream for newer tags of
each vendored lib. If upstream publishes a fix that obviates the workaround,
drop the vendor and point back at the git tag.
