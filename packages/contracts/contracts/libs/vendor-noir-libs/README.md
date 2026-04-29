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

## Consumers

- `contracts/libs/jwt` → `base64` via local path.
- `contracts/alpha/alpha_account` → `base64`.
- `contracts/account_modules/auth/webauthn` → `base64`.

`noir_rsa`, `noir_bignum`, and `sha512` were retired in favor of upstream
tags (`noir_rsa v0.11.0`, `noir-bignum v0.10.0`, `zkpassport/sha512 v0.2.0`)
once those releases shipped — `noir_rsa v0.11.0` already pins
`bignum v0.10.0` + `sha512 v0.2.0`, so `libs/jwt`'s `rsa` git dep covers
the whole chain transitively.

## Maintenance

When bumping aztec-nr or Noir versions, re-check upstream for newer tags of
each vendored lib. If upstream publishes a fix that obviates the workaround,
drop the vendor and point back at the git tag.
