# Privacy Refactor v2: App Attest–Only Sender Discovery

**Status:** Proposed. Supersedes `PRIVACY_REFACTOR_PLAN.md` (v1) for the sender privacy model.
**Scope:** Sender-discovery service only. `ens-gateway` is out of scope for this plan — the
`recipientHash` brute-force problem remains and is accepted as a known gap (see Remaining Issues).
**Trust model:** Mobile iOS-only for v1. Android/web will need a different approach when we get
there.

---

## 1. Why this plan exists

### 1.1 What v1 achieved

v1 (`PRIVACY_REFACTOR_PLAN.md`) moved sender-discovery from raw addresses to hashed-and-encrypted:

- Sender address is encrypted to the recipient's Grumpkin tagging public key (ECDH +
  XChaCha20-Poly1305). Server stores ciphertext, cannot decrypt.
- Domain-separated SHA256 hashes (`SHA256("OBSIDION_SENDER_DISCOVERY:" + address)`) replace raw
  addresses as the server-visible identifier for `senderHash` and `recipientHash`.
- Device registration via App Attest + Ed25519 key enrollment. `/transfer` is signed with the
  device's Ed25519 key and verified at ingress.

This fixed the obvious leak (raw addresses in the DB) but left a load-bearing problem behind.

### 1.2 The gap: cross-service deanonymization

The server stores `senderHash = SHA256(domain ‖ senderAddress)`. The hash is deterministic and the
domain separator is a public constant. An operator who also has access to a list of candidate L2
addresses — for example, by running `ens-gateway`, by scraping on-chain events, or by acquiring an
address list any other way — can:

1. Compute `SHA256(domain ‖ address)` for every candidate.
2. Match the results against the `senderHash` column in `transfer_events`.
3. Every match unmasks one user's pseudonymous graph entry.

The existing `senderHash` design is equivalent in privacy to storing plain addresses behind a fixed
cipher. The domain separator buys nothing against an operator who knows the separator.

Additionally, the server today knows `(deviceKeyId → senderHash)` from registration. Every
subsequent announcement from that device is explicitly tied to one sender. The server ends up with
a pseudonymous identity graph per user even before any brute-force step.

### 1.3 Why not "just add a TEE"

An earlier draft (`docs/TEE_SPEC.md`) proposed hosting both services inside AWS Nitro Enclaves and
using HMAC blind indexes to block brute-force. It works, but:

- Large operational footprint: EIF build pipeline, KMS policy management, vsock proxies, ACM for
  Nitro, attestation verification on the client, published PCR manifests.
- Significant AWS lock-in and meaningful cost premium on every request.
- Doesn't eliminate the leak — it just moves the sensitive material inside an enclave the operator
  can't read.

v2 takes the opposite approach: **remove the leaked data from the wire and the database entirely,
so there is nothing sensitive for an operator to read.** This is achieved without a TEE, without
on-chain dependencies, and without server-side changes to the trust architecture beyond what App
Attest already provides.

---

## 2. The v2 design in one paragraph

Drop `senderHash` from every server-visible surface: from `/register`, from `/transfer`, from
the `transfer_events_v2` rows, from `GET /transfers/:recipientHash` responses. Replace the Ed25519
device-signing step with an **App Attest assertion** per announcement — a hardware-backed signature
produced inside the iOS Secure Enclave, over a message that binds the announcement to `network`,
`appVersion`, `recipientHash`, and `SHA256(encryptedSender)` (full byte layout in Appendix C.2). This gives the server a cryptographic proof of **request origin**:
"this announcement came from an enrolled App Attest key bound to our exact App-Store-signed
binary on a genuine iOS device." It does **not** give the server a cryptographic proof that the
address inside `encryptedSender` is the current user's own address — that part is enforced by
the client code, which App Attest covers by certifying the binary hasn't been tampered with. The
server authenticates request origin without ever learning which sender the request belongs to.
Device keys are rotated every 30 days via silent re-attestation to limit the impact of a
post-enrollment jailbreak. Rate limits move from per-sender to per-`appAttestKeyId`, with the
known caveat that a malicious client can mint fresh keys to defeat the limit (see §11).

---

## 3. What the server learns after v2

Compared to v1, this is the delta.

| Data                  | v1 (current)                              | v2                                                                        |
| --------------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| Sender identifier     | `senderHash` (brute-forceable)            | **Not sent.** No sender identifier on the wire or in DB.                  |
| Device ↔ sender link  | stored in `device_keys.sender_hash`       | **Not stored.** Device rows have no sender column.                        |
| Transfer row identity | `(senderHash, recipientHash, ciphertext)` | `(appAttestKeyId, recipientHash, ciphertext, counter)`                    |
| Recipient identifier  | `recipientHash` (brute-forceable)         | Unchanged — **accepted leak** for v2; see Remaining Issues.               |
| Device authentication | Ed25519 signature over `senderHash`       | App Attest assertion over `(network, appVersion, recipientHash, SHA256(encryptedSender))` — see Appendix C.2 |
| Social graph leak     | `(senderHash → recipientHash)` edges      | `(appAttestKeyId → recipientHash)` edges — same shape, smaller real-world meaning because `appAttestKeyId` has no server-known link to an account |

The operator still sees "some device D announced to recipient R" — but `D` is an opaque
App-Attest-minted identifier with no stored binding to any user, and `R` is still brute-forceable
the same way it was in v1.

---

## 4. API changes

### 4.1 `POST /register` — enroll a device

**Request:**

```json
{
  "appAttestKeyId": "<standard Base64, 44 chars — see Appendix B.6>",
  "attestation": "<base64>"
}
```

**No `senderHash`. No `devicePublicKey`** — the attested public key is extracted from the
`attestation` blob server-side.

**Server action:**

1. Parse `X-App-Version` header (§4.5). If absent or malformed → `400 version_header_missing`.
2. Look up `(network, appAttestKeyId)` in `device_keys_v2`. If a row exists:
   - If `revoked_at IS NOT NULL` → `409` with `{ "error": "revoked" }`. Revoked keys cannot be
     re-registered; client must mint a fresh key.
   - Else, this is a retry of a previous successful registration. Verify the submitted
     attestation matches the stored `attestation_object` byte-for-byte. If yes, return `200`
     with the existing `expiresAt` (idempotent). If no, return `409` with
     `{ "error": "key_already_enrolled" }`.
3. Recompute the App Attest challenge per Appendix C.1, using the parsed app version. No
   sender material in the challenge.
4. Run the full attestation verification algorithm (Appendix B.3). Any failure → `401
   bad_signature` (covers both forged attestations and forged `X-App-Version` headers — the
   header's value is baked into the challenge, so tampering fails the nonce extension check).
5. Check version floor. If below `MIN_APP_VERSION` → `426 upgrade_required`.
6. Insert into `device_keys_v2` with `attested_public_key`, `attestation_object` (full CBOR),
   `environment` (per §B.1), `counter_floor = 0`, `attested_at = now()`,
   `expires_at = now() + 30 days`, `revoked_at = NULL`.

This makes `POST /register` safely retryable: a lost response or a network hiccup doesn't leave
the client unable to recover.

**Client contract for idempotent retry (important).** The byte-for-byte attestation match in
step 2 requires the client to **persist the original attestation blob locally** after its first
successful `attestKey` call, and to resubmit the same bytes on retry. A second call to
`DCAppAttestService.attestKey(keyId:clientDataHash:)` with the same key will not reliably
reproduce the original blob — Apple does not guarantee determinism across `attestKey` calls
— so the client cannot recover by "just attesting again."

Concretely, the client flow on first registration is:

1. `keyId = generateKey()` — persist `keyId` via `AppAttestStorage.saveSenderDiscoveryEnrollment`
   (§9.1). `AppAttestStorage` is the shared singleton used by sponsor ZK, ENS tag, and
   sender-discovery; it wraps an `IStorageAdapter` backed by AsyncStorage. The Secure Enclave
   owns the private key; we only persist the opaque key ID string.
2. Compute `clientDataHash_register` per Appendix C.1.
3. `attestationBlob = attestKey(keyId, clientDataHash)` — **persist `attestationBlob`** through
   the same `AppAttestStorage` entry alongside `keyId` and `expiresAt`. One atomic write via
   `saveSenderDiscoveryEnrollment({ keyId, attestationBlob, expiresAt })`.
4. `POST /register` with `(keyId, attestationBlob)` and the `X-App-Version` header.

On retry (response lost for any reason): replay step 4 with the same bytes; the server's
idempotent fast-path returns `200` with `expiresAt`.

If the client lost both the response and its local persisted state (e.g. app reinstall,
`AsyncStorage.clear()` from a reset flow — §9.6), it must generate a fresh key pair:
`generateKey` → `attestKey` → `/register`. The new `appAttestKeyId` hits the "row not found"
path and runs the full enrollment flow. The old device row on the server is left in place and
will age out via `expires_at`; nothing needs to be cleaned up.

**Why AsyncStorage (via `AppAttestStorage`) and not iOS Keychain.** An earlier draft of this
plan said "Keychain." That was wrong — the existing App Attest state for the sponsor and tag
services lives in `AppAttestStorage`, which is AsyncStorage-backed. Co-locating
sender-discovery state there gives automatic wipe-on-reset (the reset handlers already call
`AsyncStorage.clear()`), keeps all App Attest persistence in one place, and avoids a new
Keychain dependency. See §9.1 for the full storage-key layout and §9.6 for the reset-flow
interaction.

**Response:**

```json
{
  "ok": true,
  "expiresAt": 1717200000
}
```

The client uses `expiresAt` to schedule its own background re-attestation (see §7).

### 4.2 `POST /transfer` — announce a transfer

**Request:**

```json
{
  "appAttestKeyId": "<standard Base64, 44 chars — see Appendix B.6>",
  "recipientHash": "<64-char hex>",
  "encryptedSender": "<base64>",
  "assertion": "<base64>"
}
```

**No `senderHash`. No `deviceKeyId` (the integer PK from v1 is gone from the wire).** The
`appAttestKeyId` the client already holds is the wire identifier.

**Server action.** One Postgres transaction. The per-key row lock acquired in step 2 serializes
all other concurrent requests for the same `appAttestKeyId`, which is what makes the rate-limit
check below strict rather than approximate. Cross-key concurrency is unaffected.

1. **Parse `X-App-Version` header.** Per §4.5, the header must match the canonical version
   format. If absent or malformed → `400 version_header_missing`. (No transaction open yet.)
2. **Compute `clientDataHash_transfer`** from the request body + parsed app version per
   Appendix C.2. All subsequent cryptographic checks bind to this value.
3. **Open transaction. Acquire per-key lock:**

   ```sql
   SELECT id, attested_public_key, counter_floor, revoked_at, expires_at
   FROM device_keys_v2
   WHERE network = $network
     AND app_attest_key_id = $app_attest_key_id
   FOR UPDATE;
   ```

   If zero rows → rollback, `403`. The `FOR UPDATE` clause takes a row-level lock for the duration
   of the transaction; any other `/transfer` or `/device/revoke` request for the same device will
   block here until we commit or abort. This is the per-key serialization point.
4. **Check liveness:** if `revoked_at IS NOT NULL` → rollback, `403`. If `expires_at < now()` →
   rollback, `403` with `{ "error": "re_attest_required" }`.
5. **Verify the assertion (pure, no state changes).** Call the Appendix B.4 algorithm with
   `clientDataHash = clientDataHash_transfer`, `assertion`, `attested_public_key`. B.4 parses the
   assertion, runs all cryptographic checks (RP ID hash, signature over
   `SHA256(authenticatorData || clientDataHash)`), and returns either an error or the parsed
   `counter` (the `signCount` uint32 from `authenticatorData`). On error → rollback, `401
   bad_signature`. Note: this is where a forged `X-App-Version` header surfaces as a failure —
   the server computed the hash using the header's version, but the assertion was signed over a
   different version's hash, so the signature doesn't verify.
6. **Check version floor.** Now that the version is authenticated (step 5 passed with the
   header's value baked into the signed hash), compare against `MIN_APP_VERSION`. If below →
   rollback, `426 upgrade_required` (with `minVersion` / `currentVersion` per §4.5).
7. **Check counter monotonicity.** If `parsed_counter <= counter_floor` → rollback, `401`
   (replay or reorder).
8. **Check per-key rate limits (three sliding windows).** With the device row lock still held,
   run the consolidated §8.2 query:

   ```sql
   SELECT
     COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 seconds') AS w_30s,
     COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')    AS w_1h,
     COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day')     AS w_1d
   FROM transfer_events_v2
   WHERE network = $network
     AND app_attest_key_id = $app_attest_key_id
     AND created_at > NOW() - INTERVAL '1 day';
   ```

   Evaluate in order and rollback + `429` with the specific error code (see §8.2) if any limit
   is hit: `w_30s >= 1` → `rate_limit_30s`, `w_1h >= 10` → `rate_limit_hourly`, `w_1d >= 50` →
   `rate_limit_daily`. Because we hold the per-key lock, no other request for this device is
   between its own count-check and its insert right now, so the counts are authoritative.
9. **Insert the transfer row.**

   ```sql
   INSERT INTO transfer_events_v2
     (network, app_attest_key_id, recipient_hash, encrypted_sender, assertion, counter)
   VALUES ($1, $2, $3, $4, $5, $6);
   ```

   The `UNIQUE (network, app_attest_key_id, counter)` constraint is a belt-and-suspenders guard:
   a uniqueness violation here would indicate a bug in step 7 or a lock-failure. **Do not use
   `ON CONFLICT DO NOTHING`** — a violation is an error path, not a "normal" duplicate, and
   should rollback with `401`.
10. **Advance the counter floor.**

    ```sql
    UPDATE device_keys_v2
    SET counter_floor = $parsed_counter
    WHERE id = $device_id;
    ```

    No `WHERE counter_floor < $parsed_counter` predicate is needed — we already checked
    monotonicity in step 7 under the row lock, so no other request has advanced the floor since
    then. A plain UPDATE suffices.
11. **Commit.**

**Why the per-key lock is required for correctness of step 8.** The 30-second window in §8.2 caps
a key at **one** announcement per 30 seconds. Two concurrent requests for the same device with
counters `n` and `n+1` (both legitimate Secure Enclave increments) could each observe `w_30s = 0`
if they ran the COUNT query in parallel, both pass the rate-limit check, and both insert —
landing in a state with 2 rows in the 30-second window, double the intended cap. The row-level
`FOR UPDATE` on `device_keys_v2` in step 3 serializes the two requests: whichever gets the lock
first runs steps 4–10 to completion (hitting rate limit or not); the second blocks until the
first commits, and when it runs step 8 it sees the updated count. Without the lock, the rate
limit is only approximate. The same argument applies to the hourly and daily windows, just with
higher thresholds.

**Why the lock doesn't hurt throughput.** Locking is per `appAttestKeyId`, not global. Two
different devices' requests proceed in parallel — they lock different rows. A single device
attempting more than one announcement per 30 seconds is either a bug or abuse, so serializing
that device's requests is exactly the right behavior.

**Why splitting verification (step 5) from state changes (steps 7–10) matters.** Appendix B.4 is
specified as a **pure function**: parse and verify the assertion, return a verdict and parsed
fields. It never touches the DB. All stateful decisions — is this counter fresh, are we under the
rate limit, insert the row, advance the floor — live in this §4.2 flow. This separation keeps the
invariant that verification logic can be unit-tested in isolation against vectors, and the
stateful flow can be exercised against a test DB, without the two concerns cross-contaminating.

**On rollback:** any failure between BEGIN and COMMIT aborts the transaction; no floor advance,
no inserted row, and the row lock is released. A failed signature or rate-limit check leaves DB
state untouched, which is the intended behavior.

**Response:**

```json
{ "ok": true }
```

The `deviceKeyId` that v1 returned on register is gone; the client uses `appAttestKeyId`
throughout.

### 4.3 `GET /transfers/:recipientHash` — poll as a recipient

**Request:** unchanged (`recipientHash` path param + optional `cursor` query).

**Response:**

```json
{
  "transfers": [
    { "id": 42, "encryptedSender": "<base64>", "createdAt": 1713000000 }
  ],
  "nextCursor": 42
}
```

**No `senderHash` in the row.** The recipient decrypts `encryptedSender` with their tagging secret
key, gets the sender address as a plaintext string, and calls `pxe.registerSender(address)`
directly.

**No server-side or client-side sender integrity check.** The posture is "sender-discovery is a
hint service, not an authentication service." See §11.1.

### 4.4 `POST /device/revoke` — a device revokes *itself*

**Request:**

```json
{
  "appAttestKeyId": "<standard Base64, 44 chars — see Appendix B.6>",
  "assertion": "<base64>"
}
```

`clientDataHash_revoke` is computed per Appendix C.3. A fresh assertion is required — old
announcement assertions cannot be repurposed for revoke because their `clientDataHash` binds
different inputs, which Appendix B.4 will reject.

**Server action.** Same structural pattern as §4.2: one Postgres transaction, per-key row lock,
pure verification via B.4, stateful steps in the route. Specifically:

1. Parse `X-App-Version` header (§4.5). If absent or malformed → `400 version_header_missing`.
2. Compute `clientDataHash_revoke` per Appendix C.3, using the parsed app version.
3. Open transaction. `SELECT ... FOR UPDATE` on `device_keys_v2` by
   `(network, appAttestKeyId)`. If not found → rollback, `403`.
4. **Do not** reject on expired or already-revoked devices. A fresh re-revoke of an already
   revoked (or already expired) device is a valid semantic no-op and returns `200` — see the
   idempotence note below.
5. Call Appendix B.4 with `clientDataHash_revoke`, `assertion`, `attested_public_key`. On error
   → rollback, `401 bad_signature` (covers both forged signatures and forged
   `X-App-Version` headers, since the latter cause a hash mismatch against the signed value).
6. Check version floor. If below `MIN_APP_VERSION` → rollback, `426 upgrade_required`.
7. If `parsed_counter <= counter_floor` → rollback, `401` (replay). **Read the idempotence note
   before deciding whether this is acceptable for your retry strategy.**
8. `UPDATE device_keys_v2 SET revoked_at = COALESCE(revoked_at, now()), counter_floor =
   $parsed_counter WHERE id = $device_id;`. `COALESCE` preserves the original `revoked_at`
   timestamp across re-revokes.
9. Commit.

No row is written to `transfer_events_v2`. Rate limit from §8.2 does not apply to
`/device/revoke` (revocation is a rare admin action).

**Idempotence — semantic, not wire-level.** Two shapes of retry behave differently:

- **Fresh-assertion retry (idempotent, returns `200`).** Client regenerates a new assertion and
  resubmits. The new assertion has a counter strictly greater than the previous one (App Attest
  counter is monotonic), so step 5 passes. `COALESCE` keeps the original `revoked_at`, the floor
  advances to the new counter, `200 OK`. This is what a retry *should* look like.
- **Literal bit-for-bit retry (returns `401`).** The client resends the exact same HTTP body with
  the same assertion bytes. Step 5 compares the assertion's counter against `counter_floor`
  which has already advanced past it from the first successful call, so this is detected as a
  replay → `401`. The revocation is still in place; the response just doesn't reflect that.

**Client handling:** on any non-`200` response from `/device/revoke`, regenerate the assertion and
resubmit — do not retry with the same assertion. Generating a fresh assertion is cheap (local
Secure Enclave op, no Apple round-trip, no user interaction). Treat a persistent `401` after
regeneration as "something is actually wrong" — network tampering, stale local key state, or a
revoked key being reused. Do not treat an isolated `401` after a lost response as "revoke
failed" — it might be "already-revoked, second attempt was a replay." In that case the
revocation has already persisted server-side; the client should treat the flow as successful
and move on.

This is a narrow corner; in practice clients either get `200` on first try or regenerate + retry.
But the doc calls it out honestly because "idempotent" taken literally implies bit-for-bit retries
work, which they don't.

**Response:** `{ "ok": true }`.

**Scope and limitations — read this.** This endpoint only handles the case where a device
revokes *itself*. The device must still be in hand and functional to produce the required
assertion. This rules out the two scenarios users actually ask about:

- **Lost / stolen phone:** the missing device cannot sign its own revocation. There is no way
  for the user's "other device" to revoke it via this endpoint, because v2 intentionally removed
  all account-level binding from sender-discovery — the server has no notion of "these two
  devices belong to the same user."
- **Device wiped / reinstalled:** the fresh install generates a new App Attest key, not the old
  one. No way to sign revoke for the old key.

**What actually covers lost-phone risk:** the 30-day `expires_at`. A missing or compromised
device stops being able to announce after at most 30 days, because it cannot complete a fresh
attestation (App Attest requires the key that completes the attestation flow to be the same key
the app generated — a stolen device keeps working, but its attestation expires on schedule if
the thief isn't running our app binary to refresh it). If the attacker *is* running our app
binary and can re-attest, they're an inside-binary attacker and no authentication scheme helps.
That's the stolen-unlocked-device threat model we already accept.

**If a user explicitly wants account-wide revocation across devices,** that belongs in a separate
account-authenticated mechanism outside sender-discovery (likely at the wallet-identity layer,
where an account's on-chain keys can sign a "revoke this set of device identifiers" message). Out
of scope for this plan; called out here so the gap is explicit.

### 4.5 Minimum-version enforcement (cross-cutting)

The v2 threat model depends on "we can force users off an old app version that has a known
sender-announcement bug." Without a server-side version floor, a user running last quarter's
build with a disclosed bug keeps operating indefinitely. This section defines the mechanism.

**All authenticated endpoints** (`/register`, `/transfer`, `/device/revoke`) require an
`X-App-Version` HTTP header carrying the client's version string:

```
X-App-Version: 2.14.3
```

The receiver polling endpoint (`GET /transfers/:recipientHash`) does **not** require the header
and does not enforce the floor — polling is already unauthenticated, and blocking old recipients
from receiving notes is worse UX than letting a buggy-sender-announcement version keep polling
until it's updated for other reasons.

**Canonical version format.** The header value MUST match

```
/^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/
```

— three decimal integers separated by dots, each in `[0, 9999]`, **no leading zeros** (so `0` is
allowed but `01` is not), no `-prerelease` / `+build` suffixes. This is the narrowest grammar
that unambiguously orders across releases; the leading-zero prohibition matters because version
bytes are inside the signed preimage, so `"2.14.3"` and `"2.014.3"` would otherwise hash to
different values and silently be treated as different versions. TestFlight / staging builds that
would normally carry prerelease tags either drop them for the header or use a different
minimum-version floor on the staging backend.

### Binding the version into the signed preimage

**Critical:** the `X-App-Version` header is not trusted on its own. A man-in-the-middle (or a
local attacker on a compromised network) could strip or rewrite an HTTP header without touching
the request body or assertion, which would let an old client fake being a current one — defeating
the entire point of the floor.

To prevent that, the version is included inside every signed `clientDataHash_*` preimage (see
Appendix C.1 / C.2 / C.3). The client signs an assertion over a hash that includes the version.
The server recomputes the same hash using the version from the header, then runs Appendix B.4 /
B.3 to verify the assertion. If the header's version differs from what the client actually
signed, the recomputed hash diverges, signature verification fails with `401 bad_signature`.

This converts the version gate from an honest-client UX check into a cryptographic binding: on
`/transfer` and `/device/revoke`, header tampering yields `401 bad_signature`, and a legitimate
old client sending its real version yields `426 upgrade_required`. (The `/register` idempotent
fast-path is a carve-out — see "Narrow exception: `/register` idempotent fast-path" below — but
that path cannot be used to announce or revoke on behalf of a user, so the practical invariant
"you cannot announce as an old version without cryptographically signing that fact" still holds.)

### Server check order (per endpoint)

The floor check runs **after** signature verification so that a tampered header returns `401`
(attack) and an honest old client returns `426` (user action). Specifically, in each
authenticated handler:

1. Parse `X-App-Version`. If absent or doesn't match the canonical format → `400
   { "error": "version_header_missing" }`.
2. Build `clientDataHash_*` per Appendix C, **using the parsed version as one of the preimage
   components**.
3. Run the Appendix B verification (B.3 for `/register`, B.4 for `/transfer` and
   `/device/revoke`). On failure → `401 bad_signature`.
4. Only now is the version authenticated. Compare against `MIN_APP_VERSION`:

   ```json
   // 426 Upgrade Required
   {
     "error": "upgrade_required",
     "minVersion": "2.15.0",
     "currentVersion": "2.14.3"
   }
   ```

5. Proceed with the rest of the stateful flow (§4.2 or §4.4).

### Governance of `MIN_APP_VERSION`

- **Initial value at v2 launch:** set to the v2 launch version string itself. This is a hard
  cutover — any pre-v2 client that somehow reaches the v2 endpoints is rejected immediately
  with `426 upgrade_required`. No grace window. Rationale: pre-v2 clients use v1 routes (§10)
  which stay live during rollout; they don't need v2 endpoints to work. A grace window at v2
  launch would only create a window for an old-buggy-client to slip through.
- Stored as a server-side configuration value (environment variable or config service), not
  baked into code.
- Updated only when we intentionally cut off old clients — e.g., "version 2.15.0 fixes a bug
  that could announce transfers with wrong sender identity; all clients must upgrade."
- Change-control: `MIN_APP_VERSION` bumps require the same review as KMS-style sensitive
  config (two approvals, audit log), because bumping it is a "brick all users below this
  version" action.
- Sandbox / staging deployments run their own floor so development clients keep working
  during testing of an upgrade push.

### Client behavior (mobile)

- Reads `CFBundleShortVersionString` from `Info.plist`.
- Sends the value in the `X-App-Version` header on every authenticated request.
- **Uses the same value** in the `appVersion` position when computing `clientDataHash_*` for
  any assertion. These MUST be the same bytes — sending `"2.14.3"` in the header but
  `"2.14.03"` in the preimage produces a signature failure.
- On `426 upgrade_required`, shows a mandatory full-screen "Update to continue" message with
  a link to the App Store listing. Does not proceed with any flow that depends on the gated
  endpoints until the user upgrades.
- SHOULD NOT try to detect "close to floor" proactively — the server is the source of truth;
  users only see the upgrade screen if the server actually rejects them.

### Why not client-side version checking?

A client-side "am I above the floor?" check has to fetch the floor from somewhere. If that
fetch endpoint is on the same backend, the client might as well just make its real request and
handle `426`. If it's elsewhere, we've added a second source of truth with its own consistency
problem.

### Interaction with attestation and expiry

`MIN_APP_VERSION` is orthogonal to the 30-day `expires_at`. A device can have a valid,
non-expired attestation but still be rejected if its version is below the floor. In that case
the user gets `426 upgrade_required` (not `403 re_attest_required`) so the client displays the
right UX.

### Narrow exception: `/register` idempotent fast-path

The full "authenticated-version before floor check" story applies to `/transfer` and
`/device/revoke`. `/register` has one narrow deviation: if the client re-submits a previously
enrolled `appAttestKeyId` with a byte-for-byte matching `attestation_object`, the handler
short-circuits with `200 { expiresAt }` **without** running the full attestation chain check
or the version floor check (§4.1 steps 2 and 5). This is idempotent recovery for "lost
response on first register."

Why this is safe:

- The client possesses the original attestation bytes, which means it already completed a
  genuine attestation at some earlier time (when the row was created). The byte-match is not
  weaker than re-verifying because attestations are deterministically-signed artifacts — if
  the stored bytes verified at insert time, a byte-identical retry still verifies.
- No new capability is granted by the 200 response — the device is already registered. The
  response just confirms that state to a client whose network timed out.
- Every *use* of the registered key (via `/transfer` or `/device/revoke`) still runs the full
  signature + version-floor path. An old-version client whose registration is idempotently
  acknowledged still cannot announce transfers until it upgrades.

What this exception does NOT grant: if `MIN_APP_VERSION` has risen since the device was
originally registered, the idempotent `200` from `/register` is not an endorsement of the old
version. The client MUST still expect `426` on the next `/transfer` and upgrade accordingly.

Clients should treat this fast-path as "I already registered; confirm that, don't re-enroll."
Any actual change to device state (new key, new attestation, new version) flows through the
full non-idempotent path.

### Error precedence

Canonical order (matches the explicit step numbering in §4.1 / §4.2 / §4.4):

1. `400 version_header_missing` — header absent or malformed. Cheapest and returned first.
2. `403` device-not-found — no row in `device_keys_v2`.
3. `403 revoked` — device marked revoked (does not apply to `/device/revoke` itself).
4. `403 re_attest_required` — `expires_at < now()` (does not apply to `/device/revoke`).
5. `401 bad_signature` — the Appendix B verification fails. This is the gate that catches a
   forged `X-App-Version` (hash mismatch against the signed value), a forged assertion, or any
   other cryptographic tampering.
6. `426 upgrade_required` — client version below `MIN_APP_VERSION`. Only reachable *after*
   signature verification, so the version is authenticated by the time this fires.
7. `401 replay` — assertion's counter ≤ `counter_floor`. Separate from `bad_signature` because
   it indicates a retry / reorder rather than cryptographic tampering.
8. `429 rate_limit_*` — per-key sliding-window caps.

**Key orderings to notice:**

- `401 bad_signature` beats `426 upgrade_required` on purpose. A tampered header that changes
  the claimed version must fail as a signature error (since the hash won't match what the
  assertion signed), not as a "please upgrade" message. Only an honest client sending its real
  version — correctly baked into the hash — reaches step 6.
- `426 upgrade_required` beats `401 replay`. An honest old-version client should see "please
  upgrade" before we bother checking counter monotonicity. Replay checks exist to catch active
  retries and attacks; if the client is just on an old version, the right UX action is updating
  the app, not "your counter is stuck."
- `429 rate_limit_*` comes last so that an abusive client still gets a meaningful error before
  the rate-limit shield kicks in.

---

## 5. Schema changes

### 5.1 `device_keys`

**v1:**

```sql
CREATE TABLE device_keys (
  id SERIAL PRIMARY KEY,
  network VARCHAR(10) NOT NULL,
  sender_hash VARCHAR(64) NOT NULL,
  app_attest_key_id TEXT NOT NULL,
  device_public_key TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  revoked_at TIMESTAMP
);
```

**v2:**

```sql
CREATE TABLE device_keys_v2 (
  id SERIAL PRIMARY KEY,
  network VARCHAR(10) NOT NULL,
  app_attest_key_id TEXT NOT NULL,
  attested_public_key BYTEA NOT NULL,     -- P-256 pubkey (uncompressed, 65B) extracted from attestation
  attestation_object BYTEA NOT NULL,      -- full CBOR attestation blob from Apple (~5 KB)
  environment VARCHAR(16) NOT NULL,       -- 'prod' or 'sandbox' (see Appendix B.1 / B.2)
  counter_floor BIGINT NOT NULL DEFAULT 0,  -- last-seen assertion counter
  attested_at TIMESTAMP NOT NULL DEFAULT now(),
  expires_at TIMESTAMP NOT NULL,          -- attested_at + 30 days
  revoked_at TIMESTAMP,
  UNIQUE (network, app_attest_key_id)
);
CREATE INDEX idx_device_keys_v2_expiry ON device_keys_v2 (expires_at)
  WHERE revoked_at IS NULL;
```

Removed: `sender_hash`, `device_public_key`.
Added: `attested_public_key`, `attestation_object`, `environment`, `counter_floor`, `attested_at`,
`expires_at`.

**Why store `attestation_object`?** Two reasons:

1. **Audit and re-verification.** If our App Attest verification ever has a bug, we can re-run the
   chain verification offline against all stored attestations and catch bad enrollments
   retroactively.
2. **Retrofit path for recipient-side verification (§11.1).** If we later decide recipients should
   cryptographically verify each row, the recipient needs the attestation chain — not just the
   extracted public key — to independently prove Apple bound this `appAttestKeyId` to this
   `attested_public_key`. Without the original attestation object in the DB, a malicious operator
   could substitute both the row and the public key we serve to the recipient. The attestation
   object is what makes that substitution detectable by the recipient.

Cost: ~5 KB per device row. With modest device counts (orders of magnitude smaller than
`transfer_events_v2`) this is <1 GB at realistic scale. If we are certain we will never ship
recipient-side verification, drop this column in a later migration.

### 5.2 `transfer_events`

**v1:**

```sql
CREATE TABLE transfer_events (
  id SERIAL PRIMARY KEY,
  network VARCHAR(10) NOT NULL,
  sender_hash VARCHAR(64) NOT NULL,
  recipient_hash VARCHAR(64) NOT NULL,
  encrypted_sender TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE (network, sender_hash, recipient_hash)
);
```

**v2:**

```sql
CREATE TABLE transfer_events_v2 (
  id SERIAL PRIMARY KEY,
  network VARCHAR(10) NOT NULL,
  app_attest_key_id TEXT NOT NULL,
  recipient_hash VARCHAR(64) NOT NULL,
  encrypted_sender TEXT NOT NULL,
  assertion TEXT NOT NULL,               -- stored but not used after ingress
  counter BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE (network, app_attest_key_id, counter),
  FOREIGN KEY (network, app_attest_key_id)
    REFERENCES device_keys_v2 (network, app_attest_key_id)
);
CREATE INDEX idx_transfer_events_v2_recipient
  ON transfer_events_v2 (network, recipient_hash, id);
CREATE INDEX idx_transfer_events_v2_ratelimit
  ON transfer_events_v2 (network, app_attest_key_id, created_at);
```

Removed: `sender_hash`.
Added: `app_attest_key_id`, `assertion`, `counter`.

Uniqueness is now on `(network, app_attest_key_id, counter)` — the App Attest counter is monotonic
per key, so this is strictly unique per genuine assertion. A replay with the same counter is
blocked by the constraint and by the `counter_floor` check.

**Why keep the `assertion` column?** Not used post-ingress in v1 functionality. Kept because (a)
it's an audit trail if we ever want to re-verify rows after the fact, (b) it's the retrofit hook
if we later decide to push sender-spam defense to the recipient (the "Option B" path we considered
and deferred). Storage cost is ~200 B/row; with 30-day TTL cleanup (inherited from v1) this is
comfortably under a GB at realistic scale. Drop it if we're sure we'll never want it — trivial
migration.

**30-day cleanup:** same policy as v1 applies unchanged: `DELETE FROM transfer_events_v2 WHERE
created_at < now() - INTERVAL '30 days'`.

---

## 6. Authentication model

### 6.1 What we're trusting

| Component                                      | Relied on for                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------------- |
| Apple's App Attest infrastructure              | Hardware-backed key attestation; genuine iOS device detection.                   |
| Our App-Store-signed binary                    | Announcing transfers only for the current user's own address.                    |
| iOS Secure Enclave                             | App Attest keys are non-extractable even with root on the device.                |
| Our release discipline                         | Ship a security-critical bug in the "which sender do we announce as" path ⇒ deploy a fix + force-update. |

This is the same trust surface we already rely on for the rest of the wallet. Nothing new is added
beyond what App Attest already guarantees at enrollment time.

### 6.2 Flow diagram

```
┌───────────────────────┐                   ┌──────────────────┐
│ iOS device            │                   │ sender-discovery │
│                       │                   │                  │
│  1. DCAppAttestService│                   │                  │
│     .generateKey()    │                   │                  │
│  2. attestKey(...)    │                   │                  │
│                       │                   │                  │
│  3. POST /register   ─┼──────────────────►│  verify chain    │
│     {appAttestKeyId,  │                   │  → Apple root    │
│      attestation}     │                   │  store attested  │
│                       │                   │  pubkey + expiry │
│                       │◄──────────────────┤                  │
│                       │   {ok, expiresAt} │                  │
│                       │                   │                  │
│  4. generateAssertion(│                   │                  │
│      clientDataHash   │                   │                  │
│      per Appendix C.2:│                   │                  │
│      TRANSFER || net  │                   │                  │
│      || version       │                   │                  │
│      || recipientHash │                   │                  │
│      || SHA256(blob)) │                   │                  │
│                       │                   │                  │
│  5. POST /transfer  ──┼──────────────────►│  lookup device   │
│     {appAttestKeyId,  │                   │  check expiry    │
│      recipientHash,   │                   │  parse assertion │
│      encryptedSender, │                   │  check counter > │
│      assertion}       │                   │    floor         │
│                       │                   │  verify sig vs.  │
│                       │                   │    attested key  │
│                       │                   │  rate-limit      │
│                       │◄──────────────────┤  insert row      │
│                       │   {ok}            │  bump floor      │
└───────────────────────┘                   └──────────────────┘
```

### 6.3 `clientDataHash` binding — what gets signed and why

Full canonical byte layouts for every endpoint's `clientDataHash` live in Appendix C. At a
high level, the per-request preimage binds:

- **Domain separator + endpoint tag** — so a `/transfer` assertion can't verify as a `/revoke`
  assertion or vice versa.
- **`network`** — so an assertion generated for `sandbox` can't verify against a `mainnet`
  backend even if the cryptographic public keys somehow overlapped.
- **`recipientHash`** (in `/transfer`) — prevents an attacker who intercepts a valid
  `(appAttestKeyId, encryptedSender, assertion)` tuple from re-targeting it to a different
  recipient.
- **`SHA256(encryptedSender)`** (in `/transfer`) — prevents an attacker from swapping the
  payload under a valid assertion.
- **`appAttestKeyId`** (in `/register` and `/device/revoke`) — binds the assertion to the
  specific key being operated on.

Not included in preimages:

- `appAttestKeyId` in `/transfer`: the assertion is already verified under the public key looked
  up by `appAttestKeyId`, so re-attaching a valid assertion to a different `appAttestKeyId`
  fails the signature check automatically.
- Timestamp/nonce: Apple's monotonic App Attest counter (§B.5) provides freshness. A
  server-issued nonce would add a round-trip per announcement with no real additional security
  benefit.

---

## 7. Key rotation and expiry

Each `device_keys_v2.expires_at = attested_at + 30 days`. The goal is to limit the blast radius
of a post-attestation jailbreak: a device that was clean at enrollment but got jailbroken later
cannot keep operating indefinitely without producing a fresh, genuine attestation.

### 7.1 Behavior on expiry

- Server rejects `/transfer` requests from any device past `expires_at` with HTTP `403` and body
  `{ "error": "re_attest_required" }`.
- The error code is the client-side signal to trigger rotation.

### 7.2 Rotation flow (silent background)

```
1. Client background task checks expires_at daily (from the stored value at registration).
2. When expires_at is within 3 days (soft threshold), start rotation proactively:
   a. DCAppAttestService.generateKey() → newAppAttestKeyId
   b. Request attestation from Apple (network round-trip)
   c. POST /register with (newAppAttestKeyId, attestation)
   d. Receive new expiresAt
3. Switch local active key to newAppAttestKeyId.
4. (Optional) Have the *still-functional* old key sign a fresh revoke assertion and POST it to
   /device/revoke BEFORE the local switch in step 3. The old key can produce a fresh assertion
   over the REVOKE clientDataHash because the key itself is still present on the device; what's
   aging out is the server-side attestation validity, not the device's ability to generate
   assertions. Hygiene only — not needed for correctness, since the old key naturally expires in
   at most 3 days regardless.
```

**No user interaction required.** App Attest does not prompt the user. If rotation fails (offline,
Apple outage), the client keeps retrying until `expires_at`; at that point `/transfer` starts
returning `re_attest_required` and the client must succeed on rotation before it can announce
further. There is no soft-fail mode; that would dilute the point of rotation.

### 7.3 What rotation does NOT do

Rotation replaces the App Attest key but does **not** link old and new keys at the server. There
is no `(old_key_id, new_key_id)` chain in the DB, and the client does not send the old key during
rotation. The server sees a fresh registration; it has no way to know the new device "is the same
user" as the old one. The client keeps its own local history.

This is intentional: linking old and new keys at the server would rebuild the pseudonymous device
identity across rotations, undoing some of the privacy gain. Accept that rotation breaks device
continuity on the server side.

Transfer rows tagged with the old `appAttestKeyId` remain in `transfer_events_v2` until the 30-day
cleanup ages them out. Recipients who polled while the row was live have already consumed it.

---

## 8. Rate limiting

Three layers, defense in depth. All are per-request, no async state, no Redis.

### 8.1 Per-IP (unchanged from v1)

Keep the existing `express-rate-limit` middleware:

- `/register`: 10 requests / 15 min per IP.
- `/transfer`: 50 requests / 15 min per IP.
- `GET /transfers/:recipientHash`: 30 requests / 1 min per IP.

Catches basic IP-level flooding.

### 8.2 Per-`appAttestKeyId` (new, in v1 of this refactor)

Three sliding windows, all against `transfer_events_v2`, all run inside the `/transfer` handler
transaction (§4.2 step 6) while the device row lock is held:

| Window     | Max announcements per key | Rationale                                                                 |
| ---------- | ------------------------- | ------------------------------------------------------------------------- |
| 30 seconds | 1                         | Throttles burst spam from a single compromised client.                    |
| 1 hour     | 10                        | Caps sustained abuse; comfortably above realistic human sending rate.     |
| 1 day      | 50                        | Daily cap; an honest user sending multiple payments per day is still fine. |

All three checks in a single SQL query using `FILTER` so we hit the
`idx_transfer_events_v2_ratelimit` index once:

```sql
SELECT
  COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 seconds') AS w_30s,
  COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')    AS w_1h,
  COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day')     AS w_1d
FROM transfer_events_v2
WHERE network = $1
  AND app_attest_key_id = $2
  AND created_at > NOW() - INTERVAL '1 day';
```

Rejection logic, evaluated in order (the outer bound dominates the user-facing message):

- `w_30s >= 1` → `429 { "error": "rate_limit_30s", "retryAfterSeconds": <remaining> }`.
- `w_1h >= 10` → `429 { "error": "rate_limit_hourly", "retryAfterSeconds": <remaining> }`.
- `w_1d >= 50` → `429 { "error": "rate_limit_daily", "retryAfterSeconds": <remaining> }`.

The specific error codes let the client display UX appropriate to each limit ("slow down a moment"
vs. "you've sent a lot today; try again tomorrow"). `retryAfterSeconds` is approximate.

**Why these numbers.** Rate-limit design here is a product choice, not a security choice —
App Attest assertions are already cryptographically strong, so the limit's job is preventing
client-side bugs from hammering the backend and blunting abuse from a compromised client.
Specifically:

- **1 per 30s** deliberately smooths rapid-fire sends. A bug that double-submits the same
  announcement in a tight loop gets stopped at the second attempt. Honest users sending payments
  typically spend at least a few seconds between transactions (confirmation UI, recipient
  selection), so the 30-second floor doesn't hit them in normal flow.
- The worst case — user sends N payments in fast succession and only the first announces — is
  a recognized UX gap. Mitigating it requires a client-side retry scheduler, which v1 does not
  build. If this turns out to be painful in practice, add client-side retry (re-announce at
  t+30s, t+90s, t+5min) before loosening the server-side window.
- **10 per hour / 50 per day** cover the "many small payments in one session" case (sending to
  5 friends over lunch, etc.) while still preventing sustained abuse.

**Implementation note.** `idx_transfer_events_v2_ratelimit` indexes
`(network, app_attest_key_id, created_at)`, so the query reads only the last-day rows for this
device (at most 50 of them) — sub-millisecond even at millions of total rows. The three `FILTER`
clauses are evaluated on the already-filtered row set, not separately.

**Evasion: fresh-key minting.** These limits are per *key*, not per *device*. A malicious client
can call `DCAppAttestService.generateKey()` repeatedly and register N fresh keys, each with its
own quota. Apple rate-limits attestation minting per app per device, so this isn't infinite — but
it's also not the strict "per-device" bound an uninformed reader might assume. Future work (not
in v1):

- **Apple attestation receipts.** Each App Attest attestation comes with a receipt. Apple's
  DeviceCheck "fraud assessment" API returns a `riskMetric` indicating how many attested keys
  Apple believes are associated with the same device. Storing receipts and periodically
  consulting this API (per-app quotas apply) would let us detect and throttle key farming on
  top of the per-key limit.
- **Per-IP quota on registrations.** Adding a cap like "one new `appAttestKeyId` per IP per
  hour" slows farming further at the cost of hurting users on shared NATs.

Neither is in v1. The per-key limit is a meaningful first layer; an attacker who bypasses it by
minting many keys burns Apple-side quota and produces a high-volume signal we can detect with
simple aggregate metrics (unusual key-creation rate per IP or per subnet).

### 8.3 App Attest counter floor (implicit)

A single device cannot generate assertions faster than its Secure Enclave can produce them, and
the counter is strictly monotonic. This is not a "rate limit" per se, but it makes high-speed
replay infeasible: every assertion costs one real Secure Enclave operation on the actual device.

---

## 9. Client / SDK changes

The sender-side and receiver-side code live in different packages today. Both change.

### 9.1 New service: `SenderDiscoveryAttestService` (mobile, iOS-only)

**Positioning in the existing codebase.** `wallet-mobile` already has two App Attest consumers
that share infrastructure:

- `src/backend/appAttest/AppAttestService.ts` — ZK sponsor fee enrollment (Apple attestation +
  Noir cert chain proving).
- `src/backend/TagAttestService.ts` — ENS gateway tag register/update/claim.

Both go through the shared native primitive at `modules/app-attest/index.ts` (which exposes
`AppAttest.isSupported()` / `generateKey()` / `attestKey()` / `generateAssertion()` via an
Expo native module), and both persist state through the shared `AppAttestStorage` singleton at
`src/backend/appAttest/AppAttestStorage.ts`.

**v2 adds a third consumer of the same primitive, not a parallel stack.** New file:
`packages/mobile/wallet-mobile/src/backend/SenderDiscoveryAttestService.ts`, sibling to
`TagAttestService.ts`. Naming mirrors `TagAttestService` explicitly — "one App Attest consumer
per feature domain." Do **not** name this service `AppAttestService` (that's already taken by
the sponsor-ZK service) and do **not** drop it under `src/services/` (that directory doesn't
exist in this codebase; the convention is `src/backend/`).

**Responsibilities.** Same shape as `TagAttestService` but for sender-discovery lifecycle:

- `isSupported(): boolean` — delegates to `AppAttest.isSupported()`. Returns `false` on iOS
  simulator and on non-iOS platforms.
- `register(serviceUrl, network, appVersion): Promise<{ expiresAt } | null>` — generates a
  key via `AppAttest.generateKey()`, builds `clientDataHash_register` per Appendix C.1,
  attests via `AppAttest.attestKey()`, POSTs `/register` with the `X-App-Version` header,
  persists `(keyId, attestationBlob, expiresAt)` through the extended `AppAttestStorage`
  (see below). Returns `null` if `isSupported()` is false.
- `generateAssertion(clientDataHash): Promise<{ appAttestKeyId, assertion } | null>` —
  reads the persisted key ID and delegates to `AppAttest.generateAssertion()`. Returns
  `null` on unsupported device or when not registered.
- `getExpiresAt(): Promise<number | null>` — for the rotation timer and `isDeviceRegistered`.
- `getRegistrationState(): Promise<"registered" | "needs_rotation" | "not_registered">` —
  consults stored expiry and clock time. See §9.2 for how callers use this.
- `startRotationTimer()` — background `setInterval` that checks expiry daily and triggers
  silent re-registration within 3 days of `expiresAt` per §7.2.
- `revoke(): Promise<void>` — sends `/device/revoke` with a fresh assertion. See §4.4.

**Storage changes.** Extend the existing `AppAttestStorage` singleton with three new keys,
using the same pattern as `getTagKeyId / saveTagKeyId`:

```typescript
const KEY_SD_KEY_ID      = "@obsidion/sender-discovery/app-attest-key-id"
const KEY_SD_ATTESTATION = "@obsidion/sender-discovery/attestation-blob"
const KEY_SD_EXPIRES_AT  = "@obsidion/sender-discovery/expires-at"
```

Add `getSenderDiscoveryEnrollment() → { keyId, attestationBlob, expiresAt } | null`,
`saveSenderDiscoveryEnrollment(enrollment)`, and `clearSenderDiscoveryEnrollment()` methods.
**Add all three keys to the existing `clearAll()` method** so the settings-side "clear App
Attest" flow wipes them alongside sponsor + tag state.

**Why `AppAttestStorage` and not iOS Keychain.** An earlier draft of this plan said "Keychain
metadata." That was wrong — the existing App Attest state (sponsor enrollment, tag key ID)
lives in `AppAttestStorage`, which is AsyncStorage-backed via the `IStorageAdapter` interface.
Using the same storage for sender-discovery keeps all App Attest persistence in one place, gets
automatic wipe-on-reset (see §9.6), and doesn't need a new Keychain dependency. The
Secure-Enclave-held private key itself is never stored by our code — only its opaque
identifier is, same as every other App Attest flow we have.

**Client contract for idempotent `/register` retry (§4.1) is handled here.** The
`attestationBlob` is persisted explicitly so a retry resubmits the same bytes. The service
layer enforces that — callers don't need to think about it.

### 9.2 Sender-side transport changes (mobile)

Existing file: `packages/mobile/wallet-mobile/src/utils/senderDiscovery.ts`. This is where
`registerDevice()`, `announceTransfer()`, and `isDeviceRegistered()` live today (they call the
backend HTTP endpoints and sign with Ed25519). Refactor to thin wrappers that delegate to the
`SenderDiscoveryAttestService` from §9.1. The utility layer handles HTTP shaping, error
mapping, and the `X-App-Version` header; the service handles App Attest state and the native
module interaction.

Every helper returns early (no-op) on unsupported devices — `if (!attestService.isSupported())
return` — matching the existing `TagAttestService.attestForAccount` pattern.

- `registerDevice()`:
  - Signature changes: drop `senderAddress` parameter.
  - Delegates to `SenderDiscoveryAttestService.register(serviceUrl, NETWORK, APP_VERSION)`
    which generates the key, attests, builds `clientDataHash_register` per Appendix C.1, and
    POSTs `{ appAttestKeyId, attestation }` with the `X-App-Version` header.
  - Returns `{ expiresAt } | null` (null when device unsupported).
- `announceTransfer()`:
  - Drop the `deviceKeyId` and Ed25519 `signature` parameters from the wire payload.
  - Add `appAttestKeyId` (fetched from `SenderDiscoveryAttestService`) and `assertion` to the
    wire payload.
  - **New per-call cost: one `SenderDiscoveryAttestService.generateAssertion` invocation**
    (which itself calls the shared `modules/app-attest` primitive's
    `AppAttest.generateAssertion`, an ECDSA-P256 signature inside the iOS Secure Enclave). In v1 this helper did no on-device crypto beyond a
    quick Ed25519 sign (microseconds); v2 replaces that with a hardware-backed Secure Enclave
    call that takes roughly **20–100 ms** on modern iPhones. No network round-trip to Apple —
    the assertion is local.
  - This remains fully **fire-and-forget relative to the user-facing send flow**: the caller in
    `app/(tabs)/index.tsx` already does not `await` `announceTransfer()`, and v2 preserves that.
    The 20–100 ms assertion cost sits inside the background announcement, invisible to the
    user, and is a rounding error next to ZK proving (seconds) and L2 submission (hundreds of
    ms). No new UX latency is introduced.
  - Algorithm: build `clientDataHash_transfer` per Appendix C.2 (using network tag, app version,
    recipient hash, and inner `SHA256(encryptedSender)`), call
    `SenderDiscoveryAttestService.generateAssertion(clientDataHash)` (the service reads the
    persisted `appAttestKeyId` itself), then POST
    `{ appAttestKeyId, recipientHash, encryptedSender, assertion }` with the `X-App-Version`
    header. If `generateAssertion` returns `null` (unsupported device), log and drop — no error
    is thrown.
  - **Error handling:**
    - `403 re_attest_required` → trigger rotation in `SenderDiscoveryAttestService`, then
      retry once with the new key (and the new `appAttestKeyId`).
    - `426 upgrade_required` → do not retry; surface to the app layer so the "please update"
      UX fires. The announcement for this transfer is lost until the user updates.
    - `429 rate_limit_*` → do not retry in v1 (we have no durable announcement queue per
      §11.8 / §13 item 9). Log with the specific error code. Accept the drop.
    - `401 bad_signature` → do not retry. This indicates a client bug (preimage/header
      disagreement, stale key, clock issue). Log loudly; surface to telemetry. The retry
      wouldn't help because the client would reproduce the same bad signature.
    - Network errors → log and drop, same as v1 fire-and-forget semantics.
- New `revokeDevice()`:
  - Calls `SenderDiscoveryAttestService.revoke()` which generates an assertion over
    `clientDataHash_revoke` (Appendix C.3) and POSTs `/device/revoke`.

Storage: the existing `AsyncStorage` entry for the Ed25519 device key (the
`@obsidion/sender-discovery/device-key` slot in v1) is removed. The new state
(`appAttestKeyId`, `attestationBlob`, `expiresAt`) lives in the extended `AppAttestStorage`
described in §9.1 — AsyncStorage-backed via `IStorageAdapter`, co-located with sponsor ZK and
tag-key-id. The Secure-Enclave-held private key itself is never stored by our code; the iOS
Secure Enclave owns it and identifies it by the key ID string.

### 9.3 Receiver-side polling changes (SDK)

Existing file: `packages/sdk/src/services/SenderDiscoveryService.ts`. This is cross-platform
(mobile + web) and only handles polling + decryption + `pxe.registerSender` — nothing on the
sender side. Changes here are smaller:

- `TransferEvent` interface: remove the `senderHash` field.
- Remove the `hash(decrypted) === senderHash` integrity check (§11.1 rationale). After decrypting
  with `grumpkinDecrypt`, pass the plaintext address straight to `pxe.registerSender`.
- `computeSenderHash` import becomes unused here (still used elsewhere in the codebase for
  receiver-side hashing of your *own* address when you want to know what to listen for); audit
  all call sites after removal.

### 9.4 Ed25519 code paths removed

The `@noble/curves/ed25519` usage in `packages/backend/sender-discovery/src/routes/transfers.ts`
and the Ed25519 private-key management in
`packages/mobile/wallet-mobile/src/utils/senderDiscovery.ts` both go away. One cryptographic
primitive removed from the stack.

### 9.5 App-layer call-site updates (wallet-mobile)

§9.1–§9.3 refactor the utility and service layers. Those changes break one call site in the
mobile app that needs to be updated in lockstep, and leave `front-core` untouched. This
section itemises what the app layer has to do differently.

**`packages/front-core/src/hooks/useAsset.ts` — no changes required.**

The `SenderDiscoveryService` constructor stays `(pxe, myAddress, serviceUrl, secretKey?)` — 
`myAddress` is still the input used to compute the recipient hash for polling, which is
unchanged between v1 and v2. Internal behaviour changes (the hash-match integrity check is
removed per §9.3), but the public API is compatible. Verify after implementing §9.3 that the
hook still compiles without edits.

**`packages/mobile/wallet-mobile/app/(tabs)/index.tsx` — one registration call site changes.**

Current shape (v1, line 252 today):

```typescript
await registerDevice(
  senderAddress,                 // drops in v2
  "dGVzdA==",                    // dummy attestation placeholder — drops in v2
  `device-${Date.now()}`,        // synthesised keyId placeholder — drops in v2
  SENDER_DISCOVERY_URL,
)
```

v2 shape:

```typescript
await registerDevice(SENDER_DISCOVERY_URL)
```

The `SenderDiscoveryAttestService` from §9.1 owns key generation and attestation internally;
the app-layer caller no longer supplies any of those. The `senderAddress` arg is not passed
because the server never learns it under v2.

**The `announceTransfer()` call site stays the same shape.**

Current shape (v1, line 670 today):

```typescript
announceTransfer(
  senderAddress,                 // still needed locally — encrypted into the blob for the recipient
  recipientAddress,              // still needed locally — computes recipientHash for the wire
  recipientTaggingPubKey,
  SENDER_DISCOVERY_URL,
)
```

No call-site change. `senderAddress` is still needed as an input to `announceTransfer` because
it's what gets encrypted for the recipient inside the `encryptedSender` blob; it just never
goes to the server. The server-visible payload stops including `senderHash`, which is an
internal change inside §9.2 that the caller doesn't see.

**`isDeviceRegistered()` semantics change.**

v1 returns `true` iff an Ed25519 keypair + `deviceKeyId` exists in `AsyncStorage`. v2 needs a
richer question: "do we have a registered, non-expired App Attest key that isn't within the
3-day rotation window?" The callsite *location* in `app/(tabs)/index.tsx:247` stays put, but
the *return type* changes from `boolean` to a 3-state enum, and the surrounding branch logic
has to be updated. This is a real code change at the call site — not just an internal
refactor. Apologies for the earlier wording in this section that called it "same logic."

New return type:

```typescript
type DeviceRegistrationState =
  | "registered"               // nothing to do, proceed normally
  | "needs_rotation"           // functional for now; rotate soon in background
  | "not_registered"           // must call registerDevice before announcing
  | "unsupported"              // simulator / non-iOS; sender flows are no-ops (see §9.7)
```

The call site's `ensureRegistered` block becomes:

```typescript
const state = await isDeviceRegistered()
switch (state) {
  case "registered":
    return
  case "needs_rotation":
    // fire-and-forget background rotation; don't block
    void rotateDevice(SENDER_DISCOVERY_URL)
    return
  case "not_registered":
    await registerDevice(SENDER_DISCOVERY_URL)
    return
  case "unsupported":
    return   // simulator / unsupported device — skip silently
}
```

**App startup: bootstrap `SenderDiscoveryAttestService` early.**

The 30-day rotation timer lives inside `SenderDiscoveryAttestService` (§9.1). Something at
app startup needs to initialise it and start its background timer. Existing startup wire-up
in `wallet-mobile` uses `ObsidionCoreProvider` / `ObsidionAppProvider` (at
`app/_layout.tsx:186` / `:150`) — **not** a `ObsidionWalletProvider` (earlier drafts of this
section named that; that component does not exist in the codebase).

Suggested wire-up:

- Add `senderDiscoveryAttestService.startRotationTimer()` alongside the other startup hooks
  in `app/_layout.tsx`. A reasonable place is inside the same `useEffect` that does
  `initPXE()` around line 80.
- Skip the call on simulator — `if (IS_SIMULATOR) return` matches the existing pattern in
  `EnrollmentContext.tsx:25` (`IS_SIMULATOR ? null : new SponsorZkService()`).

**`X-App-Version` header — utility-layer concern, not app-layer.**

The §4.5 header is added by the refactored `registerDevice` / `announceTransfer` /
`revokeDevice` helpers in `senderDiscovery.ts`, reading from Expo's
`Constants.expoConfig.version`. The app-level call sites don't need to know about the header.
Put the version lookup in one place so the string can't drift.

**Summary of net app-layer work:**

- 1 call-site signature change (`registerDevice` — 4 args → 1).
- 1 semantic change (`isDeviceRegistered` returns a 4-state enum, not a bool) — **this one
  requires updating the surrounding `ensureRegistered` block**, not just the function body.
- 1 new app-startup call (`senderDiscoveryAttestService.startRotationTimer()` in
  `app/_layout.tsx`).
- Zero changes in `front-core`.

### 9.6 Reset-flow integration

`wallet-mobile` has two "reset the app" paths today:

- `app/_layout.tsx:94` — "Reset App" alert, called when PXE init fails in the init wrapper.
- `app/(tabs)/index.tsx` — duplicate reset handler (same Alert, same side effects).

Both paths do `AsyncStorage.clear()` + `SecureKeys.deleteMasterSecret()` + delete SQLite DB
files. They reach every piece of app state *except* iOS Keychain entries owned by us.

**Why this matters for v2.** An earlier draft of this plan suggested storing sender-discovery
state in iOS Keychain, which would have survived `AsyncStorage.clear()` and leaked a "ghost
registration" across account resets. That's fixed in §9.1 by using `AppAttestStorage`
(AsyncStorage-backed) as the persistence layer. Given that choice, reset flows work
automatically — `AsyncStorage.clear()` already wipes everything we write.

**Belt-and-suspenders action items** (small, do these so future dev/test clears work too):

- Extend `AppAttestStorage.clearAll()` to include the three new sender-discovery keys
  (§9.1). Keeps the shared storage's clear semantics consistent across all three consumers.
  Prod does not expose a user-facing caller for `clearAll()` today; it's invoked only by
  the full-app reset path.
- In both reset handlers, no code change is required. The `AsyncStorage.clear()` call
  already catches the new keys. Verify after implementation that a reset followed by
  re-register produces a fresh `appAttestKeyId`.

**Note on the Secure Enclave key after reset.** iOS does not wipe Secure Enclave App Attest
keys on `AsyncStorage.clear()` — they persist until the app is uninstalled. After a reset,
the old key ID is orphaned (our storage forgot it; Apple's Secure Enclave still has the
private material). This is harmless: the next `register()` call generates a fresh key ID,
the old one is never referenced again and counts only against Apple's (generous) per-device
key quota. Apple recycles orphaned keys on app uninstall. No cleanup needed from our side.

### 9.7 Simulator and unsupported-device behavior

`AppAttest.isSupported()` returns `false` on:

- iOS simulator (no Secure Enclave).
- Physical devices where App Attest is unavailable (very old hardware, restricted
  configurations).
- Non-iOS platforms (Android/web if we ever get there; see §11.6).

The two existing App Attest consumers handle this cleanly:

- `TagAttestService.attestForAccount` guards with `if (!AppAttest.isSupported()) return`.
- `EnrollmentContext` wraps the sponsor service with `IS_SIMULATOR ? null : new SponsorZkService()`.

The sender-discovery stack follows the same pattern:

| Operation                                 | Unsupported-device behavior                                              |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| `SenderDiscoveryAttestService.isSupported()` | Returns `false`. Every downstream flow checks this first.              |
| `SenderDiscoveryAttestService.register()`    | Returns `null`; no network call, no error. Logs a `[SenderDiscovery] Skipped registration on unsupported device` line at `warn` level. |
| `SenderDiscoveryAttestService.generateAssertion()` | Returns `null`. Caller (`announceTransfer`) logs and drops the announcement. |
| `SenderDiscoveryAttestService.startRotationTimer()` | No-op. No timer scheduled.                                            |
| `isDeviceRegistered()`                    | Returns `"unsupported"` (see §9.5 4-state enum).                         |
| `registerDevice()` helper                 | Returns early with `null`.                                               |
| `announceTransfer()` helper               | Returns early; no network call. Transfer is still sent on-chain; only the off-chain announcement is skipped. |
| `GET /transfers/:recipientHash` (receiver) | **Unaffected.** Polling has no App Attest requirement; any device (simulator included) can still receive announcements from real senders. |

**Developer-experience consequences:**

- Simulator sender: can send L2 transfers (ZK proving works in simulator via the emulator
  path or via `IS_TEST_ACCOUNT`), but announcements are silently skipped. Recipients on real
  devices won't see the sender via sender-discovery; they'd have to learn the address out of
  band.
- Simulator receiver: works fully. Polling + decryption + `pxe.registerSender` are
  platform-agnostic.
- Physical-device sender → simulator receiver: works.
- Simulator sender → any receiver: announcement skipped; rest of transfer is unaffected.

For integration testing of the full announcement loop, use two physical devices, or one
physical device plus one simulator-as-receiver, or a `IS_TEST_ACCOUNT` path that stubs
`AppAttest` to return canned vectors (out of scope for this plan, but called out as a real
engineering need).

**`IS_TEST_ACCOUNT` is a dev-only flag.** Production builds (App Store, TestFlight) always
have `IS_TEST_ACCOUNT = false`, so the "test account on a physical device hitting real App
Attest" case does not exist in prod. It only arises in Xcode debug builds where a developer
enables the flag for Maestro automation. In that narrow case, the physical device goes
through real App Attest normally; nothing special is required. v2 does not need to add a
`IS_TEST_ACCOUNT`-specific App Attest bypass unless we want one for dev ergonomics — and if
we do, it's a dev-only concern, not a prod-security one.

### 9.8 Cross-consumer coordination: sender-discovery, ENS gateway, Obsidion FPC

App Attest is used in **three** places in this codebase. Each of the three is a distinct
feature with its own server-side binding and its own key. They coexist but do not share keys,
and they coordinate only through two shared primitives. Getting this wrong — e.g. by trying
to share one key across features — would break the whole attestation property.

**The three consumers:**

| Consumer                                    | Code location                                     | What it attests                                           | Rotation                                |
| ------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------- | --------------------------------------- |
| Obsidion FPC (ZK sponsor fee payments)      | `src/backend/appAttest/AppAttestService.ts`       | `clientDataHash = Poseidon2_packed(Grumpkin pubkey ‖ …)`  | One-shot (attested once at enrollment). |
| ENS gateway (tag register / update / claim) | `src/backend/TagAttestService.ts`                 | `clientDataHash = SHA256(l2Address : taggingPublicKey)`   | One-shot (attested once at account creation). |
| Sender-discovery (this plan, v2)            | `src/backend/SenderDiscoveryAttestService.ts` (new) | `clientDataHash` per Appendix C.1                      | **Rotated every 30 days (§7).**         |

**What IS shared:**

- **The native primitive.** All three call into `modules/app-attest/index.ts` and use the same
  `AppAttest.isSupported() / generateKey() / attestKey() / generateAssertion()` functions.
  Exactly one implementation of those calls exists; the three services don't re-implement
  them.
- **The storage singleton.** All three persist state through the same
  `AppAttestStorage.get()` instance, which wraps a single `IStorageAdapter` (AsyncStorage).
  See `AppAttestStorage.ts` — it already has slots for sponsor (`KEY_ENROLLMENT`,
  `KEY_SPONSOR_STATE`, `KEY_PROOF_CACHE`, `KEY_TX_INDEXES`) and tag (`KEY_TAG_KEY_ID`);
  v2 adds three sender-discovery slots (§9.1) following the same convention.
- **Apple's per-app-per-device key quota.** App Attest limits how many keys one app can
  generate on one device. This is a shared resource across all three consumers — see
  "Quota accounting" below.
- **The `isSupported()` guard pattern.** Every consumer checks `AppAttest.isSupported()`
  and no-ops on false. See §9.7.
- **Reset flows.** `AppAttestStorage.clearAll()` wipes all three consumers' state — see
  "Lifecycle coupling" below.

**What is NOT shared: keys themselves.**

Each consumer calls `AppAttest.generateKey()` independently and gets back a distinct key ID.
Each consumer then calls `AppAttest.attestKey(keyId, clientDataHash)` with its own
purpose-specific `clientDataHash`. This is intentional and **load-bearing**:

- Apple's attestation proves "this key was generated on a genuine device running our app,
  committed to *this specific clientDataHash*." The clientDataHash is different for each
  consumer because each consumer binds different purpose-data (Grumpkin pubkey for
  sponsor, `(l2Address, taggingPublicKey)` for tag, `(network, appVersion, appAttestKeyId)`
  for sender-discovery).
- If we tried to share one key across consumers, we'd lose this per-purpose binding. A key
  attested to sponsor's clientDataHash cannot be re-attested under tag's clientDataHash
  without a second `attestKey()` call that produces a different attestation object.
- Apple's `attestKey()` is designed to be called once per key — repeated calls with
  different `clientDataHash` values on the same key do not produce equivalent attestations
  and are not supported as a mechanism for purpose multiplexing.

So each feature owns its own key. The storage singleton keeps them namespaced under
distinct keys (`KEY_ENROLLMENT.attestKeyId` vs `KEY_TAG_KEY_ID` vs `KEY_SD_KEY_ID`); the
native primitive doesn't care, it just hands out and signs with whichever key ID you ask
for.

**Quota accounting.**

Apple doesn't publicly document the App Attest per-app key quota, but it's known to be
generous (in the hundreds per device). Our real concern is sender-discovery's monthly
rotation: over 10 years on one device, that's ~120 orphaned keys from rotation plus 1
sponsor key plus 1 tag key. Within the practical limit, but not negligible.

Mitigations:

- `generateKey()` can throw `DCError.featureUnsupported` when the quota is exhausted.
  `SenderDiscoveryAttestService.register()` must handle this: if rotation fails with that
  error, fall back to the current (still-valid-per-server) key for as long as it works,
  and surface a telemetry event so we notice before users start getting
  `re_attest_required` loops.
- Sponsor and tag don't rotate, so they each consume exactly one key per install.
- Apple recycles orphaned keys on app uninstall, so a user who reinstalls the app gets a
  fresh quota. This is the natural recovery path for the pathological case.

**Lifecycle coupling.**

`AppAttestStorage.clearAll()` wipes **all three consumers' state** in one call. There are
two callers in the current tree:

- `app/_layout.tsx` full-app reset — cross-cutting by design, a "reset the whole app"
  action should wipe everything App-Attest-related. No change needed.
- The dev-only "Clear Enrollment & Proof" action in `app/(tabs)/settings.tsx:136` — this
  tab is not shipped in production builds (it exposes App Attest / FPC internals for
  development and debugging). In dev it becomes a convenient "re-enroll everything"
  button, which is reasonable dev-ergonomics for a single-button wipe.

There is no production user-facing caller of `clearAll()`. If the dev settings tab ever
becomes production-visible in a future release, revisit whether the button should split
into per-consumer actions. Per-consumer clear methods (`clearTagKey()`, new
`clearSenderDiscoveryEnrollment()`, etc.) already exist on the storage layer for that
possibility; nothing in this plan needs to change to enable it.

The `AsyncStorage.clear()` call in the reset handlers (§9.6) is intentionally cross-cutting
— a "reset the whole app" action should wipe all App Attest state. No change needed there.

**Rotation timer ownership.**

Only `SenderDiscoveryAttestService` runs a background rotation timer. Sponsor and tag are
one-shot enrollments whose keys last for the app's installed lifetime. Don't accidentally
add rotation logic to the shared `AppAttestStorage` — keep that singleton dumb and per-key
lifecycle logic inside each service.

**Independent `isSupported()` outcomes.**

All three services consult the same `AppAttest.isSupported()`. If it's false, all three
no-op. There's no case where one consumer is supported and another isn't on the same
device — the native primitive is a single gate. So §9.7's simulator handling doesn't
interact badly with the sibling services; they all skip together.

---

## 10. Migration

Sender-discovery is not yet deployed at user-facing scale, so we take a clean break.

### 10.1 Backend

- New tables `device_keys_v2` and `transfer_events_v2` created by a fresh migration
  (`003_app_attest_only.sql`).
- New route handlers mounted under `/v2/register`, `/v2/transfer`, `/v2/transfers/:recipientHash`,
  `/v2/device/revoke`. v1 routes remain until rollout is complete, then are removed.
- v1 tables are dropped in a subsequent migration (`004_drop_v1.sql`) once no clients are running
  v1.

### 10.2 Mobile

- App update adds the App Attest flow behind a feature flag (`SENDER_DISCOVERY_V2`).
- On first launch after update, if the user has a v1 device key enrolled, the app discards it
  silently and runs the v2 enrollment flow. There is no per-row migration because v1 data ages
  out after 30 days naturally; users simply don't receive any pre-migration announcements after
  the flag flips.
- The feature flag is removed after one release cycle.

### 10.3 Rollout order

1. Backend: deploy v2 handlers alongside v1 (both live).
2. Mobile: ship release with `SENDER_DISCOVERY_V2 = false`, v1 still in use.
3. Force-update floor raised to the v2-capable version.
4. Flip `SENDER_DISCOVERY_V2 = true` via feature-flag service.
5. Monitor v1 traffic. When it's zero for a full 30-day cycle, run `004_drop_v1.sql` and remove
   v1 handlers.

---

## 11. Remaining issues and known gaps

### 11.1 A malicious operator can forge announcements

The App Attest assertion is verified at ingress and then the row sits in Postgres. A malicious
operator can bypass the `/transfer` handler and `INSERT` rows directly, fabricating
"sender → recipient R" announcements for any R whose Grumpkin pubkey they can obtain.

**What the attack accomplishes:** a malicious operator can pollute a recipient's "recent senders"
list with fake entries. Recipient's PXE calls `pxe.registerSender(X)` for each; if X never
actually sent anything on-chain, PXE finds no notes and the entry is inert. No value moves, no
identifying information flows from recipient back to operator.

**Our posture for v1:** accept it. Sender-discovery is a **hint service, not an authentication
service.** Ground truth for "who actually sent to me" is PXE finding decryptable notes on-chain,
not an announcement from this service. The UI should reflect this:

- The recipient's wallet UI does not elevate an announcement to "trusted sender" status until at
  least one real note has synced from that sender.
- Announcements for which no notes arrive within N poll cycles are quietly aged out of the
  in-memory `registerSender` set on-device, so the operator cannot grow the recipient's PXE
  tracking set indefinitely.
- The service README documents this explicitly: "announcements are hints, not proofs."

**Future mitigation path (not in v1):** the v2 schema stores both the per-row `assertion` and,
on the device row, the original `attestation_object`. That is the bare minimum a recipient would
need to independently verify a transfer: the assertion signature against the attested public key,
*and* the attested public key's chain back to Apple's App Attest Root CA via the attestation
object.

At retrofit time, `GET /transfers/:recipientHash` would return per row:

```
{ appAttestKeyId, encryptedSender, assertion, counter,
  attestation_object }   // only for first-time-seen appAttestKeyId
```

`appAttestKeyId` is the **cache key**: the recipient stores an
`appAttestKeyId → attested_public_key` map locally. First time seeing a given
`appAttestKeyId`, the recipient verifies `attestation_object` back to Apple's roots (§B.3
steps 3–11) and pins the extracted public key under that `appAttestKeyId`. Subsequent rows
from the same device use the pinned public key to verify the assertion (§B.4) and skip the
attestation_object payload entirely.

Costs at that point: one-time ~5 KB attestation verify per new device (happens once per
`appAttestKeyId` per recipient), plus one P-256 signature verify per row. Deferred until we
see whether operator-forgery spam is a real problem in practice. The retrofit is purely
additive — no breaking changes to existing clients that don't implement the extra verification.

### 11.2 `recipientHash` is publicly enumerable (not just operator-visible)

v2 does not change `recipientHash`. It is still `SHA256("OBSIDION_SENDER_DISCOVERY:" + recipientAddress)`,
still deterministic, and `GET /transfers/:recipientHash` is **unauthenticated**. That means the
leak is broader than "the operator with DB access":

- **Anyone on the public internet** with a list of candidate L2 addresses can compute the hash for
  each and probe `GET /transfers/:recipientHash`. A non-empty response (or a response with more
  rows than a baseline probe) tells the third party that address is receiving transfers. This is
  public enumeration, not a private operator-only leak.
- The operator has the same capability plus DB-side batch querying, so nothing new for them.

Why the endpoint is unauthenticated in v1: receivers need to poll before they have any established
identity with the server, and any credential we could require at poll time would itself become a
recipient-identifier the server stores — which defeats the point.

**Accepted for v1 because:**

- The practical leak is "this address receives transfers at roughly this rate" — a traffic-volume
  signal, less severe than sender-identity unmasking.
- The full fix lives in `ens-gateway`, not sender-discovery — any meaningful mitigation has to
  hide the `recipientHash ↔ L2 address` relationship, and `ens-gateway` is the service holding
  that mapping.
- A narrower mitigation at the sender-discovery layer (rate-limiting probes per source IP, hashing
  with a server-only salt) either doesn't help against a motivated attacker with many IPs or
  creates a new stored server-side identifier.

Future work for a dedicated ens-gateway privacy plan: PIR-style queries, a small-scope TEE just
for resolution, decentralized resolution, or client-side PSI. Out of scope here.

### 11.3 The App Attest counter leaks monotonic activity

`counter` is stored raw on each row and in `device_keys_v2.counter_floor`. An operator can see
"device D has issued N assertions to date" and sort devices by activity. This is a mild pseudonymous
traffic-volume signal. It does not reveal sender identity, recipient identity, or announcement
content.

Mitigations considered and rejected:

- **Hash the counter in storage.** Breaks the monotonicity check the server needs to enforce
  replay protection.
- **Server-issued nonce challenge.** Hides activity but adds a round-trip per announcement. Not
  worth the latency cost for this leak.
- **Per-network counters.** Apple doesn't expose counter namespacing; the counter is global per
  key.

Accepted. Documented here.

### 11.4 Stolen unlocked device

If an attacker has an unlocked device with our app installed, they can generate assertions as that
user. v2 does not provide account-level revocation: another device the user owns cannot revoke
the lost device's key (see §4.4 for why). Protection relies on (a) iOS device-lock + Face ID /
Touch ID preventing casual access in the first place, (b) the 30-day `expires_at` putting a cap
on how long a silently-jailbroken device can keep announcing without re-running our app's
attestation flow, and (c) the user initiating account-layer key rotation elsewhere (e.g., wiping
the L2 account's keys) if the device is believed compromised. This is the same posture as every
App Attest deployment and is outside the threat model we protect against at the sender-discovery
layer.

### 11.5 App binary correctness

The design rests on "our App-Store-signed binary only announces for the current user's own
senderAddress." A bug in the mobile code that leaks a different address into `encryptedSender`
would defeat the sender-side integrity guarantee — even though App Attest would still pass, the
content inside the assertion's `clientDataHash` would be wrong. Mitigation: code review discipline
on the announce path, integration tests that verify the announced address matches the acting
account.

### 11.6 Cross-platform

App Attest is iOS-only. Android's Play Integrity API is higher-friction per-request (it typically
requires a network round-trip per check and imposes quota limits). Web has no equivalent.

For v1 this is fine — the sender is mobile-only. When/if we support other platforms as sending
clients, we will need a separate authentication story for those. Options at that point include:

- On-chain signatures (rejected for this plan's complexity budget, but reopenable).
- A weaker posture for non-iOS senders, with UI disclosure.
- A dedicated attestation design per platform.

Out of scope here.

### 11.7 Availability

A malicious operator can drop or delay rows. Always out of scope; no TEE- or attestation-based
design protects against it. Users who suspect delivery issues switch providers.

### 11.8 Rapid-send UX gap (accepted v1 cost of the 30-second floor)

The §8.2 limit of 1 announcement per 30 seconds per key means a user sending N payments in rapid
succession will only succeed in announcing the first; subsequent `/transfer` calls in the same
30-second window return `429 rate_limit_30s`. If the client does not retry, those recipients
don't see the announcement, and they have to find the sender some other way (manual address
exchange, or wait for the sender to re-send).

**Accepted for v1 because:**

- The alternative — no short-window limit — means client bugs can flood the backend.
- A proper fix is a client-side retry scheduler (re-announce at t+30s, t+90s, t+5min), which is
  a non-trivial reliability system (persistent queue on-device, backoff with jitter, durability
  across app restarts). Out of scope for the first release.
- Real-world usage patterns for a consumer wallet don't typically involve bursts of > 1
  transfer in 30 seconds. If product telemetry shows otherwise, revisit.

**Follow-up:** build a client-side announcement retry queue before this becomes a noticed
problem. Tracking in §13.

---

## 12. Threat model summary

### 12.1 In scope

| Attacker capability                                         | Defense in v2                                                                 |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Reading the DB to unmask senders                            | `senderHash` never sent; no sender identifier anywhere in the DB              |
| Cross-service hash correlation via ens-gateway              | Sender side has no hash to correlate                                          |
| Forging transfer announcements over HTTP                    | App Attest assertion over `(network, appVersion, recipientHash, SHA256(encryptedSender))` — see Appendix C.2 |
| Replay of captured announcements                            | App Attest counter monotonically enforced (`counter_floor`)                   |
| Re-targeting a valid announcement to a different recipient  | `recipientHash` is inside `clientDataHash`; assertion breaks                  |
| Payload swap                                                | `SHA256(encryptedSender)` is inside `clientDataHash`; assertion breaks        |
| Indefinite use after post-attestation jailbreak             | 30-day expiry forces re-attestation                                           |
| High-volume abuse from one *key*                            | Per-`appAttestKeyId` three-tier sliding windows (1 / 30s, 10 / hr, 50 / day — see §8.2 for the per-*device* gap via key-churn) |

### 12.2 Out of scope (explicitly not protected)

| Attacker capability                                         | Why not                                                                                              |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Operator forging rows via direct DB INSERT                  | Sender-discovery is a hint service; PXE on-chain sync is the integrity oracle (§11.1)                |
| Any third party (including operator) learning who is receiving transfers (`recipientHash`) | Unauthenticated poll endpoint makes this publicly enumerable; deferred to ens-gateway privacy work (§11.2) |
| Operator dropping or delaying rows                          | Availability — out of scope (§11.7)                                                                  |
| Monotonic activity count per device visible to operator     | Accepted leak; documented (§11.3)                                                                    |
| Compromised unlocked iOS device                             | Outside TEE / App Attest scope (§11.4)                                                               |
| Bug in our app binary claiming the wrong sender             | Trust in App-Store release discipline (§11.5)                                                        |
| Non-iOS sending clients                                     | Out of v1 scope (§11.6)                                                                              |

---

## 13. Open questions / future work

1. **App Attest key scope — decided: one key per install.** The mobile product assumption is
   "one account per install" (no multi-account UX). That means per-install and per-account
   scope are equivalent in practice, so we use the simpler one: a single sender-discovery
   App Attest key per install, with `(keyId, attestationBlob, expiresAt)` persisted via the
   shared `AppAttestStorage` (§9.1 — AsyncStorage-backed), rotated every 30 days. If the
   product later adds multi-account support within a single install, revisit — the server
   would need either per-account keys (more attestation round-trips, additional storage
   entries per account) or accept that all accounts on one install share an opaque device
   identifier at the server.
2. **When does §11.1 (operator forgery) become an actual problem?** If we see spam patterns in
   practice — fake senders polluting recipients' `registerSender` sets — upgrade to store-and-verify
   the assertion on the recipient side. The v2 schema already keeps `assertion` and
   `attestation_object`, so the retrofit is additive, not a breaking change.
3. **Row cardinality: intentional.** Moving uniqueness from `(senderHash, recipientHash)` (v1)
   to `(appAttestKeyId, counter)` (v2) changes what "duplicate" means. In v1, the same sender
   announcing twice to the same recipient was a no-op. In v2, those become two rows (different
   counters). This is intentional: the server no longer has the sender-identity column it would
   need to detect a logical duplicate. **What actually absorbs the duplication:** `PXE.registerSender`
   is itself idempotent (see `packages/pxe/src/pxe.ts:583` — a second call for a sender already
   in the address-book store is a silent no-op). `SenderDiscoveryService` does not currently do
   any address-level deduping of its own; it simply passes each decrypted address to PXE, and
   PXE swallows repeats. This behavior is load-bearing for v2 and should be documented in
   `SenderDiscoveryService`'s JSDoc so future refactors don't re-introduce a server-visible
   dedup key (which would be a sender-identity leak) to "clean this up."
4. **Key-farming detection (Apple receipts).** §8.2 notes that per-key rate limits are
   evadable. Storing App Attest receipts and periodically calling Apple's fraud-assessment API
   (`generateAssertion` is free; `generateAttestation` is the rate-limited one Apple actually
   polices) would let us detect key farming. Deferred.
5. **ens-gateway privacy.** A separate plan needs to cover the `recipientHash` side. Open
   techniques: PIR, small-scope TEE for ens-gateway only, decentralized name resolution.
6. **Android sending client.** When we get there, design a parallel attestation story (Play
   Integrity API is the closest analogue, but it has per-request quotas and a different trust
   posture) or accept a weaker posture with UI disclosure on non-iOS.
7. **Analytics without leakage.** We'd like basic operational metrics (announcement rate per
   hour, per-recipient poll rate). These are safe on aggregate counts; we should document
   which metrics are OK to emit and which would re-introduce linkability.
8. **Clock skew on `expires_at`.** The server computes `expires_at = now() + 30 days`. If the
   client's clock drifts forward, the client might think it has longer than the server thinks.
   Client MUST rely on the server-returned `expiresAt` from `/register`, not compute its own;
   called out so the implementation matches.
9. **Announcement retry queue (follow-up for §11.8).** The v1 design has the 30-second
   rate-limit floor and no client-side retry scheduler, so bursts of rapid sends will fail
   to announce some recipients. If this turns out to be a real UX problem, build a
   persistent on-device announcement queue: re-announce at t+30s, t+90s, t+5min, with
   durability across app restarts. Non-trivial (persistence, backoff, jitter, cancellation)
   but the kind of thing we know how to build.

---

## Appendix A: Summary of what changed from v1

**Removed:**

- `senderHash` from `/register` request body.
- `senderHash` from `/transfer` request body.
- `senderHash` from `GET /transfers/:recipientHash` response rows.
- `senderHash` column from `device_keys` and `transfer_events`.
- Ed25519 `devicePublicKey` column; Ed25519 signature field and verification logic.
- `deviceKeyId` (integer) from the wire; server no longer returns it on register.
- Recipient-side `hash(decrypted) === senderHash` integrity check.
- Per-user rate limiting (no user identity exists server-side to bucket on).

**Added:**

- App Attest assertion field on `/transfer`; per-request P-256 signature verification against
  attested pubkey, per Apple's full algorithm (Appendix B).
- Per-`appAttestKeyId` row lock (`SELECT ... FOR UPDATE`) on the transfer path to make the
  rate-limit check strictly serialized (§4.2).
- `counter` column on `transfer_events_v2`; unique `(network, app_attest_key_id, counter)`.
- `counter_floor` on `device_keys_v2` for replay protection (advanced in §4.2 under the row
  lock).
- `attested_public_key`, `attestation_object`, `environment`, `attested_at`, `expires_at` on
  `device_keys_v2`.
- `X-App-Version` header, `MIN_APP_VERSION` floor, `426 upgrade_required` response (§4.5).
- Network **and app version** binding in every signed preimage (§C.0) — the version binding
  is what turns §4.5 from an honest-client UX gate into an authenticated cryptographic gate.
- 30-day key expiry with client-side silent re-attestation.
- `POST /device/revoke` endpoint (self-revoke only; §4.4).
- Per-`appAttestKeyId` three-tier sliding-window rate limits (1 / 30s, 10 / hr, 50 / day).
- `assertion` column on `transfer_events_v2` (stored but not used post-ingress; retrofit hook for
  future recipient-side verification — see §11.1).

**Unchanged:**

- Grumpkin ECDH + XChaCha20-Poly1305 encryption of `senderAddress` to recipient's tagging pubkey.
- `recipientHash` derivation (still `SHA256(domain ‖ address.toLowerCase())`).
- 30-day cleanup of `transfer_events_v2` rows.
- Per-IP rate limits as outer defense.
- Polling by `recipientHash` as the receiver flow.

---

## Appendix B: Normative App Attest verification algorithm

This appendix specifies exactly what the server must do to verify attestations and assertions.
**Implementations MUST follow this algorithm precisely.** Apple's reference is
<https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server>;
the steps below are a specialization of that guide to our specific request shapes.

### B.1 Environment selection

Apple's App Attest service has two environments:

- **Production** — for App Store and production TestFlight builds. Served by production Apple
  infrastructure.
- **Development (sandbox)** — for Xcode builds and Ad-Hoc / developer-provisioned builds. Served
  by a separate, less strict Apple endpoint.

The environment is **not carried as a string anywhere in the attestation CBOR**; it is determined
by inspecting the 16-byte `aaguid` value inside `authData` (§B.3 step 2). The two canonical aaguid
values are pinned in §B.2.

**Deployment rule — critical.** Each backend deployment MUST accept exactly one environment:

- **Production backend:** accepts only attestations whose `aaguid == AAGUID_PROD`. Reject any
  development-aaguid attestation.
- **Staging / sandbox backend:** accepts only `aaguid == AAGUID_DEV`.

If a backend accepts both, an attacker can attest in the development environment (less policed,
rate limits looser, fraud detection weaker) and then use the resulting key against the production
service. Do not allow this.

**Storage.** `device_keys_v2.environment` is a short enum-like code — `'prod'` or `'sandbox'` —
derived from which aaguid matched at attestation time. We store this as a tag rather than echoing
back the aaguid string for clarity and for a narrower column width. The column is defined as
`VARCHAR(16)` which fits both values with room to spare.

**TestFlight and App Store review.** TestFlight builds (internal and external testing) are
distributed through the App Store signing path and therefore produce production-aaguid
attestations; they talk to the production backend. Apple's App Review team typically tests
through the same production-signed build. We ship the production floor as-is and iterate if
review fails with an App-Attest-specific rejection — do **not** pre-emptively weaken the
aaguid check or relax the `MIN_APP_VERSION` gate to accommodate a hypothetical review
failure. If Apple raises a real issue, the reactive fix is cheaper than a doc-level
compromise that erodes the security property for every user.

### B.2 Constants

Pinned at compile time:

```
TEAM_ID           = <our Apple Team ID, 10 chars>
BUNDLE_ID         = "com.obsidion.zkmoney"              -- example; use real value
APP_ID            = TEAM_ID || "." || BUNDLE_ID
RP_ID_HASH        = SHA256(UTF-8(APP_ID))                -- 32 bytes
APPLE_ROOT_CERT   = Apple App Attestation Root CA        -- PEM, shipped with server

// aaguids are RAW 16-BYTE VALUES found inside authData, not string labels.
// Bytes below are ASCII/hex. Implementations MUST compare as 16 bytes, not as strings.
AAGUID_PROD       = bytes "appattest"      || 0x00 × 7   -- "appattest" is 9 ASCII bytes, padded
                                                            with 7 null bytes to 16 bytes total
                    = 61 70 70 61 74 74 65 73 74   00 00 00 00 00 00 00
AAGUID_DEV        = bytes "appattestdevelop"             -- 16 ASCII bytes, no padding
                    = 61 70 70 61 74 74 65 73 74 64 65 76 65 6c 6f 70

// Environment tag stored in device_keys_v2.environment
ENV_PROD          = "prod"
ENV_SANDBOX       = "sandbox"
```

Note: the raw 16-byte aaguids and the `'prod'` / `'sandbox'` storage tags are separate concepts.
The aaguids are Apple's wire format, used only during attestation verification to decide which
environment a key belongs to. The tags are our internal column values, used by the rest of the
system.

### B.3 Attestation verification (`POST /register`)

Input: `appAttestKeyId` (base64 string), `attestation` (base64 CBOR).

1. **Decode.** Base64-decode `attestation` to `attestationObject` (bytes). CBOR-decode into a map
   with keys `"fmt"`, `"attStmt"`, `"authData"`. Assert `fmt == "apple-appattest"`.
2. **Parse `authData`.** First 32 bytes = `rpIdHash`. Byte 32 = flags. Bytes 33–36 =
   `signCount` (must be `0` at attestation time). Bytes 37–52 = `aaguid`. Bytes 53–54 =
   `credentialIdLength` (big-endian uint16). Next `credentialIdLength` bytes = `credentialId`.
   Remainder = CBOR-encoded `credentialPublicKey` (COSE_Key).
3. **Check `rpIdHash`** equals the pinned `RP_ID_HASH`.
4. **Check `signCount == 0`.**
5. **Check `aaguid`.** The 16-byte `aaguid` extracted from `authData` in step 2 MUST equal
   exactly one of `AAGUID_PROD` or `AAGUID_DEV` (both defined in §B.2 as raw 16-byte values).
   Reject if neither matches. Reject if the environment it indicates is not the one this
   deployment accepts (see §B.1). The matched aaguid determines the `environment` column value
   stored in step 12 (`'prod'` or `'sandbox'`).
6. **Check `credentialId`** is exactly the bytes of `StandardBase64Decode(appAttestKeyId)`. This
   binds the external `appAttestKeyId` string to the credential embedded in `authData`. See §B.6
   for the canonical encoding rules.
7. **Extract `credCert` and `caCert`** from `attStmt["x5c"]` (array of DER cert bytes).
8. **Build `nonce`.** Compute `clientDataHash_register` per **Appendix C.1** — that is the
   single normative definition of the preimage (it binds the domain separator + trailing colon
   + `network` + separator + `appAttestKeyId`; do not re-derive it inline here). Then:
   ```
   compositeNonce = SHA256(authData || clientDataHash_register)
   ```
   where `authData` is the raw bytes from the attestation object (step 2). `clientDataHash_register`
   and `compositeNonce` are both 32-byte SHA-256 digests.
9. **Verify `credCert` contains extension `1.2.840.113635.100.8.2`** whose DER-encoded value is
   an OCTET STRING equal to `compositeNonce`. This is the Apple-specified binding between the
   attestation and our challenge.
10. **Verify the cert chain.** `credCert → caCert → APPLE_ROOT_CERT`. Check validity periods,
    revocation (OCSP if enabled), and signature at each hop.
11. **Extract the attested public key** (`credentialPublicKey`) as a P-256 uncompressed point
    (65 bytes) or COSE key structure, whatever the implementation prefers. Verify it is the
    public key corresponding to the leaf cert's `subjectPublicKey`.
12. **If all checks pass:** insert into `device_keys_v2` with `attested_public_key`,
    `attestation_object = attestationObject` (full CBOR blob), `environment` (from §B.1),
    `counter_floor = 0`, `attested_at = now()`, `expires_at = now() + 30 days`.

Any failure → reject with `401`. Log only the error code; do not log attestation bytes.

### B.4 Assertion verification (pure, no state changes)

**This function is pure.** It takes an assertion plus the parameters needed to verify it, runs
every cryptographic check, and returns a verdict along with any parsed fields the caller needs
for downstream stateful work. It does **not** read from or write to any database, does not check
any counter floor, does not apply rate limits. All of those live in the callers (§4.2 and §4.4).
Keeping B.4 pure makes it unit-testable against vectors and keeps the "did the signature
verify?" logic separate from the "should we accept this assertion given current DB state?"
logic.

**Inputs:** `assertion` (base64 CBOR), `clientDataHash` (32 bytes, computed by the caller per
Appendix C), `attestedPublicKey` (P-256 point loaded from `device_keys_v2`).

**Outputs:** on success, `{ valid: true, counter: uint32 }`. On any failure,
`{ valid: false, reason: <string> }`.

1. **Decode.** Base64-decode `assertion` to the CBOR bytes. CBOR-decode to a map with keys
   `"signature"` (bytes) and `"authenticatorData"` (bytes). If decoding fails or keys are
   missing → `{ valid: false, reason: "bad_assertion_cbor" }`.
2. **Parse `authenticatorData`.** First 32 bytes = `rpIdHash`. Byte 32 = flags (not used in
   assertions; ignored). Bytes 33–36 = `signCount` (big-endian uint32; this is the `counter`
   value returned to the caller).
3. **Check `rpIdHash`** equals the pinned `RP_ID_HASH` from §B.2. If not →
   `{ valid: false, reason: "rp_id_mismatch" }`.
4. **Construct the signed message:**
   ```
   signedMessage = SHA256(authenticatorData || clientDataHash)
   ```
   Note: Apple specifies the assertion signs the SHA-256 of `authenticatorData ‖ clientDataHash`,
   **not** `clientDataHash` directly. Easy bug to ship; implementations MUST match exactly.
5. **Verify ECDSA-P256 signature.** `signature` over `signedMessage` under `attestedPublicKey`.
   On failure → `{ valid: false, reason: "bad_signature" }`.
6. **Return** `{ valid: true, counter: signCount }`.

**Not in B.4 (caller's responsibility):**

- Looking up the device row (§4.2 step 2, §4.4 analogous).
- Checking `counter > counter_floor` (§4.2 step 5).
- Advancing `counter_floor` (§4.2 step 8).
- Rate limiting (§4.2 step 6).
- Persisting the row (§4.2 step 7).

Log only the failure reason code; do not log the assertion, authenticator data, or signature.

### B.5 Counter semantics

Apple's App Attest `signCount` is a **global per-key monotonic counter at the hardware level** —
every assertion generated by that key (via `generateAssertion`) advances the counter by 1,
regardless of which client data hash is signed or which server receives it.

**Our tracking is per-network, not global.** `device_keys_v2` is `UNIQUE (network,
app_attest_key_id)` (§5.1), so each network on which a key is registered has its own
`counter_floor` row. That is by design and is safe because:

- **Same-endpoint, same-network:** `/transfer` and `/device/revoke` on a single backend share the
  one `counter_floor` for that `(network, appAttestKeyId)` pair. Our implementation advances the
  floor on every accepted assertion on that backend, regardless of endpoint. Monotonic within a
  network.
- **Cross-network with the same key:** a device can register the same `appAttestKeyId` on sandbox
  and mainnet (§B.1 forbids this within one deployment environment, but testing setups often use
  the same dev-environment key against a local backend and a staging backend — two
  same-environment deployments, two separate rows). Apple's hardware counter increments globally,
  so sandbox might see assertions with counters `3, 7, 12` and mainnet sees `5, 8, 11`. Each
  backend's floor advances along only the subset of counters it observed. Both stay monotonic
  within their own view; neither sees the "gaps" the other consumed.
- **Cross-network replay is impossible by construction.** `network` is bound inside the
  signed preimage (§C.0). An assertion produced for `sandbox` has a different
  `authenticatorData‖clientDataHash` than one produced for `mainnet`, so the ECDSA signature
  verifies against exactly one network's intended context. The mainnet backend cannot be
  tricked into accepting a sandbox assertion — the signature check in §B.4 step 5 fails first.

**What the signed preimage does NOT bind: backend / deployment identity.** Only the `network`
tag is in the hash, not "which deployment on that network." So two backends sharing the same
network tag (for example, a local dev backend and a shared staging backend, both tagged
`sandbox`) both accept the same assertions. If the same assertion bytes arrive at both, both
will verify the signature and could each advance their own `counter_floor` to the same value.
That is functionally a replay across sibling backends.

In **production**, we run one backend per network, so this path does not exist. In **testing**,
where multiple sibling backends can coexist, there are two acceptable options:

- **Use a separate App Attest key per backend.** Each dev backend sees its own device row with
  its own counter stream. Recommended for any test setup that wants clean isolation.
- **Accept the overlap.** If test data being duplicated across dev backends is harmless for
  your workflow, do nothing. The cryptographic binding still holds — no third party can forge
  assertions — it's just that assertions addressed at `sandbox` are interchangeable across
  `sandbox` deployments.

**If we later need cryptographic backend isolation** (for example, a multi-tenant production
deployment where each tenant is its own backend), extend §C.0 to add a deployment tag alongside
`network` and bind that into the preimage. This is a non-breaking addition when scoped to a new
endpoint version — existing clients continue with the 2-component tag set until they're upgraded
to the 3-component one.

### B.6 Canonical `appAttestKeyId` encoding

There is exactly one canonical form for `appAttestKeyId`: **the string value returned verbatim
by `DCAppAttestService.generateKey(completionHandler:)` on iOS.** That API generates a fresh
hardware-backed key inside the Secure Enclave and returns its identifier. The same string is
then passed to `attestKey(_:clientDataHash:completionHandler:)` (which returns the attestation
blob for `/register`) and to every subsequent `generateAssertion(_:clientDataHash:completionHandler:)`
call (which returns an assertion for `/transfer` and `/device/revoke`). Apple returns the key
identifier as standard Base64 with padding (RFC 4648 §4) — not base64url, not without padding. A
typical value looks like `"X95B7WBbBfIi+D3p/Q/FakYjk1eqtPiQGSB5yhCQ8H0="` — 44 characters ending in
`=`, containing `+` and `/` rather than `-` and `_`.

**Client (mobile):** MUST store the string exactly as returned by `generateKey` and transmit the
same bytes to every endpoint. No trimming, no padding removal, no URL-safe re-encoding. Use its
UTF-8 bytes (44 bytes for a standard App Attest key ID) whenever it is included in a signed
preimage.

**Server:** MUST treat `appAttestKeyId` as an opaque string for storage and comparison. When
decoding it to compare against `authData.credentialId` (§B.3 step 6), use standard Base64 decode
with padding. Reject any submission whose `appAttestKeyId`:

- Contains characters outside the RFC 4648 alphabet (`A-Z a-z 0-9 + / =`).
- Has length ≠ 44 (since the underlying credential ID is always 32 bytes = 44 chars padded).
- Does not base64-decode cleanly to exactly 32 bytes.

This rejects any client attempting to submit a base64url (`-`/`_`) form, a no-padding form, a
truncated key ID, or any other re-encoded variant — all of which would produce a different
`clientDataHash` and break verification silently. Making the rejection explicit at input
validation prevents that silent failure mode.

The same string, bytes-for-bytes identical, must be used on mobile and backend everywhere it
appears in a SHA256 preimage. This is the single canonical representation; everything else is a
bug.

---

## Appendix C: Canonical byte layout for signed messages

Every concatenation below is **raw byte concatenation** with no separators, no length prefixes,
and no other framing. Where a hex string is mentioned, it is the ASCII UTF-8 bytes of the
lowercase hex digits, **not** the decoded binary value — this is an explicit choice so that the
client can construct the input by string concatenation without a hex-decode step. All domain
separators are ASCII UTF-8. All SHA-256 calls are stock RFC 6234.

### C.0 Shared tags bound into every preimage

Every preimage below binds two inputs that would otherwise be out-of-band:

**Network tag.** Prevents cross-network replay. Canonical values:

```
NETWORK_SANDBOX   = "sandbox"   -- 7 ASCII bytes
NETWORK_TESTNET   = "testnet"   -- 7 ASCII bytes
NETWORK_MAINNET   = "mainnet"   -- 7 ASCII bytes
```

Future networks add new tags; we never reuse or rename existing ones.

**Production deployment note.** Production builds ship mainnet-only — there is no
user-facing network switcher, no option to opt into sandbox or testnet. In production the
only `network` value that ever appears in a signed preimage is `NETWORK_MAINNET`. The
sandbox and testnet tags exist for dev, staging, and CI builds where engineers target local
or pre-prod backends. Server-side, each backend deployment accepts exactly one `network`
value (the one it's deployed for); mismatched `network` is a signature mismatch in §B.4
step 5, not a separate check.

**App version.** Prevents forged version headers (§4.5). Format is the canonical semver-style
string defined in §4.5 — three dot-separated decimal integers, matching
`/^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/`. The UTF-8 bytes of this string appear at the
`appVersion` position of every preimage.

The client MUST use the exact same bytes for the header value and the preimage — if
`X-App-Version: 2.14.3` is sent but the preimage included `"2.14.03"` (or any other variant),
signature verification will fail with `401 bad_signature` when the server recomputes the hash
from the header.

The server validates both fields match its own deployment context (own network for the network
tag; floor comparison for the app version) **after** signature verification, so a tampered
header returns `401` and an honest old client returns `426` — see §4.5 for the check-order
rationale.

### C.1 `/register` — attestation client data

Preimage is:

```
"OBSIDION_SENDER_DISCOVERY_V2:REGISTER:"    -- 38 ASCII bytes (domain sep + trailing colon)
  || network                                 -- UTF-8 bytes of the network tag (§C.0)
  || ":"                                     -- 1 ASCII byte separator
  || appVersion                              -- UTF-8 bytes of the canonical version string (§C.0)
  || ":"                                     -- 1 ASCII byte separator
  || appAttestKeyId                          -- UTF-8 bytes of the canonical string per §B.6
                                                (44 bytes for a standard App Attest key ID)
```

`clientDataHash_register = SHA256(preimage)`. Passed to App Attest attestation per §B.3 step 8.

Example total length for mainnet + version `"2.14.3"`: 38 + 7 + 1 + 6 + 1 + 44 = 97 bytes.

### C.2 `/transfer` — assertion client data

Preimage is:

```
"OBSIDION_SENDER_DISCOVERY_V2:TRANSFER:"    -- 38 ASCII bytes (domain sep + trailing colon)
  || network                                 -- UTF-8 bytes of the network tag (§C.0)
  || ":"                                     -- 1 ASCII byte separator
  || appVersion                              -- UTF-8 bytes of the canonical version string (§C.0)
  || ":"                                     -- 1 ASCII byte separator
  || recipientHash                           -- exactly 64 ASCII lowercase-hex bytes
                                                MUST be validated by the server to match [0-9a-f]{64}
                                                Client MUST lowercase before sending
  || SHA256(encryptedSenderUtf8)             -- 32 raw bytes
```

where `encryptedSenderUtf8` is the **UTF-8 bytes of the parsed `encryptedSender` string value**,
not the raw JSON request-body bytes. Parse the JSON, extract the `encryptedSender` string, take
its UTF-8 encoding, SHA-256 it, and append the 32-byte digest. This avoids cross-language
discrepancies in JSON escape handling (e.g. Go escapes `/` as `\/` by default, Node does not;
hashing the request body directly would diverge).

The input to this inner SHA256 is the literal base64 string as the client transmitted it — both
sides have the string in hand, neither side needs to base64-decode it first. We do not hash the
decoded ciphertext because decoding adds a failure mode (invalid base64 from the wire) right at
the hashing step.

`clientDataHash_transfer = SHA256(preimage)`. Passed as `clientDataHash` to §B.4 assertion
verification.

Example total length for mainnet + version `"2.14.3"`: 38 + 7 + 1 + 6 + 1 + 64 + 32 = 149 bytes.

### C.3 `/device/revoke` — assertion client data

Preimage is:

```
"OBSIDION_SENDER_DISCOVERY_V2:REVOKE:"      -- 36 ASCII bytes (domain sep + trailing colon)
  || network                                 -- UTF-8 bytes of the network tag (§C.0)
  || ":"                                     -- 1 ASCII byte separator
  || appVersion                              -- UTF-8 bytes of the canonical version string (§C.0)
  || ":"                                     -- 1 ASCII byte separator
  || appAttestKeyId                          -- UTF-8 bytes of the canonical string per §B.6
```

`clientDataHash_revoke = SHA256(preimage)`.

Example total length for mainnet + version `"2.14.3"`: 36 + 7 + 1 + 6 + 1 + 44 = 95 bytes.

### C.4 Test vectors

Vectors are intentionally **deferred** to implementation time. Generating them upfront in this
doc would be work the coding milestone already has to redo anyway — it requires running a
reference implementation that matches this spec end-to-end, which doesn't exist yet.

**What the implementing teams MUST do, before either the iOS or backend PR merges:**

- Write a short reference script that produces each `clientDataHash_*` from specified inputs.
- Run it in both Node (backend language) and Swift (client language). Compare byte-for-byte.
- Check the output in `packages/backend/sender-discovery/test/clientDataHash_vectors.md` (file
  does not exist yet; create it). Each PR touching the preimage format references and validates
  against that file.

**What the file MUST contain (minimum):**

- A register vector: example `network`, example `appAttestKeyId` in canonical form (§B.6), the
  full preimage in hex, `SHA256(preimage)` in hex.
- A transfer vector: example `network`, `recipientHash`, `encryptedSender` base64 string,
  `SHA256(encryptedSenderUtf8)` in hex, full preimage in hex, `clientDataHash_transfer` in hex.
- A revoke vector: example `network`, `appAttestKeyId`, preimage in hex,
  `clientDataHash_revoke` in hex.

**Why deferred:** the cost of writing the ref impl upfront and pinning vectors here would
effectively be the same as writing it during the milestone. The content of this spec is already
specific enough that both sides should be able to implement from the byte-layout rules and then
confirm against each other's outputs at integration time. If we discover the spec is ambiguous
enough that Node and Swift produce different bytes even from the same inputs, that is a *spec
bug* we need to fix — vectors pinned today wouldn't have caught it anyway, since the author of
the vectors would have made a choice that silently becomes the spec.

**What this means for planning:** budget half a day in the implementation milestone for the
reference-vector exercise, with both the iOS and backend engineer in the same review. First
deliverable before any route handler or mobile call-site lands.
