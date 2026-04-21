# L2 Tag-to-Address Resolver System

## Context

Users need human-readable tags (e.g. `@mary.zk.money`) to send funds and find contacts instead of
raw Aztec L2 addresses. The ens-gateway server already handles L1 stealth deposits via CCIP-Read
but has no L2 tag resolution. Mobile hardcodes 3 mock tags (`@zk.mary`, `@zk.theo`, `@zk.niall`)
with a dictionary lookup. This plan wires real tag registration, resolution, and management across
server, shared packages, and mobile.

**Design decisions (agreed in brainstorming):**
- One tag per user, one registration, two resolution paths (L2 lookup + L1 stealth)
- Schnorr on Grumpkin for L2 auth (not secp256k1) — dedicated domain separator
- l2Address as identity anchor with dual-map store (users + owners)
- Burn old tag on edit (tombstone, unregistrable by anyone else)
- Tag format: stored as `mary`, displayed as `@mary.zk.money`
- FIFO queue for mutations, App Attest for registration DOS prevention
- Mock tags seeded from `Fr.ZERO` (maria) and `Fr.ONE` (theo)

---

## Phase 0: Pre-requisites (before any coding)

### 0A. Route Shadowing Fix

The existing CCIP-Read route `GET /:sender/:data` is mounted on root (`/`) and will shadow any
new `GET /lookup/:tag` and `GET /resolve-l2/:tag` routes. **Must be fixed first.**

**Modify** `packages/backend/ens-gateway/app.ts`:
- Move CCIP-Read resolver under a prefix: `app.use("/ccip", createResolveRouter(...))`
  — so it becomes `GET /ccip/:sender/:data`
- Mount new L2 tag routes on root **before** any catch-all
- Update on-chain resolver contract's gateway URL config to include `/ccip` prefix
  (this is a config change on the deployed `ObsidionStealthResolver`, not a code change)

**Alternatively:** Mount new routes with explicit prefixes (`/lookup`, `/resolve-l2`) **before**
the CCIP catch-all in Express middleware order. Express matches routes in registration order, so
explicit paths win over `/:sender/:data` if mounted first. Both approaches work; namespacing CCIP
is cleaner long-term.

**Add test:** Verify that `GET /lookup/sometag` is NOT captured by CCIP route.

### 0B. CORS Fix

**Modify** `packages/backend/ens-gateway/app.ts`:
- Add `"PUT"` to CORS `methods` array: `methods: ["GET", "POST", "PUT", "OPTIONS"]`

### 0C. Tag Normalization Utility

**Create** `packages/backend/ens-gateway/src/utils/normalizeTag.ts` (server)
**Create** shared version in `packages/front-core/src/utils/normalizeTag.ts` (client)

Both export the same pure function:
```typescript
function normalizeTag(input: string): string {
  // 1. Strip leading "@" if present
  // 2. Strip trailing ".zk.money" if present
  // 3. Lowercase
  // 4. Trim whitespace
  // 5. Return bare tag: "mary"
}

function validateTag(tag: string): { valid: boolean; error?: string } {
  const normalized = normalizeTag(tag)
  // 3-32 chars, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/
  // No leading/trailing hyphens
}
```

All layers (server routes, TagService client, mobile UI) must pipe through `normalizeTag` before
any operation. This prevents mismatches between `"mary"`, `"@mary"`, `"@mary.zk.money"`, `"Mary"`.

---

## Phase 1: Server Foundation

### 1A. TagStore + MutationQueue

**Create** `packages/backend/ens-gateway/src/stores/TagStore.ts`
- **Single-file atomic persistence:** Store both maps in one file `data/tags-snapshot.json`
  as `{ users: {...}, owners: {...} }`. Write via temp file + rename (`writeFileSync` to
  `tags-snapshot.tmp` then `renameSync` to `tags-snapshot.json`). This guarantees crash
  consistency — you either get the old snapshot or the new one, never a partial write.
- Instance-based (not static like UserStore) for testability
- **All uniqueness checks happen inside the mutation**, not before enqueue. The public API
  methods (`register`, `updateTag`) are themselves the mutation functions passed to the queue.
  They read + validate + write atomically within the serialized queue execution.

```typescript
interface TagUserRecord {
  l2Address: string
  grumpkinPublicKey: string       // Grumpkin Point hex for Schnorr auth
  status: "active" | "retired"
  successor?: string              // new tag if retired
  spendingPublicKey?: string      // L1 stealth (optional, future)
  viewingKeyNodeXpriv?: string    // L1 stealth (optional, future)
  registeredAt: number
}

interface OwnerRecord {
  tag: string                     // current active tag
  previousTag?: string            // burned tag
  grumpkinPublicKey: string
  editCount: number
  registeredAt: number
}
```

Methods:
- `register(tag, l2Address, grumpkinPubKey)` — enqueues: check hasOwner + hasTag → write both
- `getByTag(tag)` — direct read (no queue)
- `getByOwner(l2Address)` — direct read
- `hasTag(tag)` / `hasOwner(l2Address)` — direct read
- `updateTag(oldTag, newTag, l2Address)` — enqueues: validate editCount, retire old, create new
- `retireTag(tag, successor)` — internal, called within updateTag

**Create** `packages/backend/ens-gateway/src/stores/MutationQueue.ts`
- Simple async promise chain (~30 lines) — each mutation awaits previous completion
- `enqueue<T>(fn: () => Promise<T>): Promise<T>`

**Create** `packages/backend/ens-gateway/test/unit/tagStore.test.ts`
- Register, lookup, duplicate rejection, owner enforcement, retire + successor, edit count
- **Concurrent register race test:** two simultaneous `register("same-tag", ...)` — only one wins
- **Crash consistency test:** verify snapshot file is valid JSON after reload

### 1B. AddressEntry Refactor

**Modify** `packages/front-core/src/types/account.ts`
- Add `tag?: string` to `AddressEntry`

**Modify** `packages/front-core/src/backend/storages/AddressBookStorage.ts`
- Add `findByTag(tag: string): Promise<AddressEntry | undefined>` — scan network entries
- Add tag uniqueness check in `validateDuplicateEntry`

> 1A and 1B have zero dependencies on each other — execute in parallel.

---

## Phase 2: Server Endpoints + Mobile Native Modules

### 2A. Schnorr Auth Utility + Auth Message V1 Spec

**Modify** `packages/backend/ens-gateway/package.json`
- Add `@aztec/bb.js` and `@aztec/foundation` (use `workspace:*` if available in monorepo,
  otherwise pin to `0.73.0` matching v4.1.0-rc.4 — check existing package.json version style)

**Create** `packages/backend/ens-gateway/src/utils/schnorrAuth.ts`
- Dedicated tag auth domain separator: `TAG_AUTH_SK = 0x4F425349_54414741n`
  (distinct from any `DomainSeparator` enum value in `@aztec/constants`)
- `deriveTagSigningKey(secretKey: Fr): GrumpkinScalar` —
  `sha512ToGrumpkinScalar([secretKey, new Fr(TAG_AUTH_SK)])`

**Auth Message V1 Format** (explicit spec, used by both server and mobile):
```
Register:  sha256("OBSIDION_TAG_AUTH_V1:REGISTER:" || tag || ":" || l2Address || ":" || grumpkinPubKey)
Update:    sha256("OBSIDION_TAG_AUTH_V1:UPDATE:" || oldTag || ":" || newTag || ":" || l2Address)
```
- Fields are `:`-delimited to prevent ambiguous concatenation (e.g. `"a"+"bc"` vs `"ab"+"c"`)
- Tags cannot contain `:` (alphanumeric + hyphens only), so delimiter is unambiguous
- `tag` / `oldTag` / `newTag`: bare string, already normalized
- `l2Address`: 0x-prefixed hex, lowercase, validated via `AztecAddress.fromString`
- `grumpkinPubKey`: 0x-prefixed hex, lowercase, validated as 64-byte Grumpkin point
- No nonce/timestamp for V1 — replay of a register is idempotent (409), replay of an update
  after one successful update fails (editCount check). Revisit if needed.

Functions:
- `computeRegisterMessage(tag, l2Address, grumpkinPubKey): Buffer`
- `computeUpdateMessage(oldTag, newTag, l2Address): Buffer`
- `verifyTagSignature(msg: Buffer, pubKey: Point, sig: SchnorrSignature): Promise<boolean>`
- Pre-warm `BarretenbergSync.initSingleton()` on server start

**Create** `packages/backend/ens-gateway/test/unit/schnorrAuth.test.ts`
- Message determinism, sign+verify roundtrip with Fr.ZERO/Fr.ONE test keys

**CRITICAL — Schnorr length-prefix compatibility:**
Mobile fork (`BarretenbergNative`) prepends `numToInt32BE(msg.length) || msg` before calling
barretenberg. Server (`BarretenbergSync` WASM) passes `{ message: msg }` and the WASM binding
handles serialization. Both ultimately call the same C++ `schnorr_construct_signature`. The
cross-verification test in `schnorrAuth.test.ts` must confirm signatures created with
`sha512ToGrumpkinScalar([Fr.ZERO, TAG_AUTH_SK])` verify correctly. If they don't match, the
server's `verifyTagSignature` must replicate the mobile's length-prefix manually.

### 2B. L2 Routes

**Create** `packages/backend/ens-gateway/src/routes/registerTag.ts` — `POST /register-tag`
1. Normalize tag via `normalizeTag()` + validate via `validateTag()`
2. **Validate fields before any crypto:**
   - `l2Address`: validate via `AztecAddress.fromString()`, enforce lowercase 0x-prefix
   - `grumpkinPublicKey`: validate length (128 hex chars = 64 bytes), validate as Grumpkin point
   - Reject with 400 if any field is malformed
3. Verify Schnorr signature over register auth message
4. If App Attest enabled + not test mode: verify assertion
5. Enqueue mutation (uniqueness checks happen **inside** the queued function):
   - Check `owners[l2Address]` doesn't exist → 409 "account already has a tag"
   - Check `users[tag]` doesn't exist (including retired) → 409 "tag taken"
   - Write both maps atomically
6. Return `{ tag, l2Address }`

**Create** `packages/backend/ens-gateway/src/routes/lookupTag.ts` — `GET /lookup/:tag`
- Normalize tag first
- Returns `{ exists, status: "active"|"retired"|"not_found", successor? }`
- No auth

**Create** `packages/backend/ens-gateway/src/routes/resolveL2.ts` — `GET /resolve-l2/:tag`
- Normalize tag first
- Active → `{ l2Address }` (200)
- Retired → `{ successor }` (410 Gone)
- Not found → 404

**Create** `packages/backend/ens-gateway/src/routes/updateTag.ts` — `PUT /update-tag`
1. Normalize both oldTag and newTag
2. **Validate `l2Address` format** (same as register)
3. Verify Schnorr signature over update auth message (look up owner's grumpkinPubKey)
4. Enqueue mutation (checks inside queue):
   - **Check `owners[l2Address].tag === oldTag`** → 403 "tag does not belong to this account"
   - Check `editCount < 1` → 403 "edit limit reached"
   - Check new tag not taken/retired → 409
   - Retire old tag (tombstone with successor), create new tag, update owner
5. Return `{ oldTag, newTag }`

**Modify** `packages/backend/ens-gateway/app.ts`
- Mount new routes **before** CCIP catch-all:
  ```
  app.use("/register-tag", ...)
  app.use("/lookup", ...)
  app.use("/resolve-l2", ...)
  app.use("/update-tag", ...)
  app.use("/ccip", createResolveRouter(...))   // moved from "/"
  ```
- Initialize TagStore + MutationQueue
- Pre-warm BarretenbergSync on startup

**Modify** `packages/backend/ens-gateway/src/utils/config.ts`
- Add: `APP_ATTEST_ENABLED` (default false), `IS_TEST_MODE` (default false),
  `APPLE_TEAM_ID`, `APPLE_BUNDLE_ID`

**Create** `packages/backend/ens-gateway/test/e2e-l2.test.ts`
- Full flow: register → lookup → resolve → update → lookup retired → re-register rejected
- **Route shadowing test:** `GET /lookup/sometag` returns lookup result (not CCIP error)
- **CCIP compatibility test:** existing CCIP resolution still works via `/ccip/:sender/:data`
- **Concurrent race test:** parallel register of same tag → exactly one 200, rest 409

### 2C. App Attest — Server Verifier

**Create** `packages/backend/ens-gateway/src/services/AppAttestVerifier.ts`
- Verify Apple App Attest assertions (CBOR decode, authenticator data parse, nonce check,
  certificate chain validation against Apple root CA)
- Uses `cbor-x` (already in monorepo via fees/) + `@noble/hashes`
- Consider extracting shared CBOR/attestation parsing into a utility if `backend/fees` ever
  needs real Apple attestation too

**Create** `packages/backend/ens-gateway/src/stores/AppAttestStore.ts`
- JSON-backed `data/app-attest.json`
- Maps `keyId → { publicKey, l2Address, createdAt }`
- Tracks attested devices

**Modify** `packages/backend/ens-gateway/package.json` — add `cbor-x`

### 2D. App Attest — Mobile Native Module

**Create** `packages/mobile/wallet-mobile/modules/app-attest/` (new Expo module):
- `ios/AppAttestModule.swift` — wraps `DCAppAttestService`:
  - `isSupported() -> Bool`
  - `generateKey() -> Promise<String>` (keyId)
  - `attestKey(keyId: String, clientDataHash: String) -> Promise<String>` (base64 attestation)
  - `generateAssertion(keyId: String, clientDataHash: String) -> Promise<String>` (base64 assertion)
- `index.ts` — TypeScript exports via `requireNativeModule("AppAttest")`
  - If `IS_TEST_ACCOUNT`: all methods return mock values (skip device attestation)
- `expo-module.config.json` — module registration

Pattern reference: `packages/mobile/obsidion/react-native-keys/` for non-UI native module structure.
**Verify full scaffold requirements** against existing local modules in `modules/native-ui/`
before implementation — may need `Package.swift`, podspec, or additional autolinking config
beyond the three files listed above.

### 2E. TagService API Client

**Create** `packages/front-core/src/backend/services/TagService.ts`
- Constructor takes `baseUrl: string`
- **All tag inputs piped through `normalizeTag()` before sending to server**
- `registerTag(tag, l2Address, grumpkinPubKey, schnorrSig, attestAssertion?) → Promise<{tag}>`
- `lookupTag(tag) → Promise<{exists, status, successor?}>`
- `resolveL2(tag) → Promise<{l2Address}>`
  - On 410: return `{ retired: true, successor }` (caller decides UX)
- `updateTag(oldTag, newTag, l2Address, schnorrSig) → Promise<{oldTag, newTag}>`
- Uses `fetch()` (works in both web and React Native)
- Export from `packages/front-core/src/backend/services/index.ts` and `src/index.ts`

**Modify** `packages/mobile/wallet-mobile/src/config.ts`
- Add `ENS_GATEWAY_URL = "http://localhost:5030"` (dev default)

> 2A-2E are mostly independent. 2B depends on 2A (schnorrAuth). 2C/2D are fully independent.

---

## Phase 3: Mobile Integration

### 3A. Tag Auth Signing Helper (Mobile)

**Create** `packages/mobile/wallet-mobile/src/utils/tagAuth.ts`
- `deriveTagSigningKey(secretKey: Fr): Promise<GrumpkinScalar>` —
  `sha512ToGrumpkinScalar([secretKey, new Fr(0x4F425349_54414741n)])`
- `computeRegisterMessage(tag, l2Address, grumpkinPubKey): Buffer` —
  **must produce identical bytes as server's `schnorrAuth.ts`** — same V1 format
- `computeUpdateMessage(oldTag, newTag, l2Address): Buffer` — same
- `signTagRegistration(secretKey: Fr, tag, l2Address): Promise<{signature, grumpkinPubKey}>` —
  derives key, computes pubkey, constructs Schnorr signature
- `signTagUpdate(secretKey: Fr, oldTag, newTag, l2Address): Promise<{signature}>` — for edit
- Imports from `@aztec/foundation` (mobile fork): `sha512ToGrumpkinScalar`, `Schnorr`,
  `GrumpkinScalar`, `Fr`

### 3B. Onboarding Claim Tag

**Modify** SwiftUI — `modules/native-ui/ios/Screens/Onboarding/OnboardingContentView.swift`:
- Add to ViewModel: `@Published var tagInput: String = ""`,
  `@Published var tagError: String = ""`, `@Published var isRegistering: Bool = false`
- Replace disabled "Claim tag" button with:
  - Text input field (placeholder: "Choose your tag", `@.zk.money` suffix display)
  - Client-side validation (3-32 chars, alphanumeric + hyphens, lowercase auto-transform)
  - "Claim tag" enabled when `tagInput` valid and `!isRegistering`
  - Error text below input when `tagError` non-empty
  - Loading spinner when `isRegistering`

**Modify** Bridge — `modules/native-ui/ios/Bridge/NativeOnboardingModule.swift`:
- Add Props: `tagInput` (String), `tagError` (String), `isRegistering` (Bool)
- Add Event: `onTagInputChanged` (emits `{ text: String }`)
- Keep `onClaimTag` event (now emits `{ tag: String }`)

**Modify** Bridge — `modules/native-ui/ios/Bridge/NativeOnboardingExpoView.swift`:
- Wire new ViewModel props + events

**Modify** TS — `modules/native-ui/index.ts`:
- Add to `NativeOnboardingViewProps`: `tagInput`, `tagError`, `isRegistering`,
  `onTagInputChanged`, update `onClaimTag` type

**Modify** TS — `app/(tabs)/index.tsx` `OnboardingFlow` component:
- Add state: `tagInput`, `tagError`, `isRegistering`
- Implement `handleClaimTag(tag)`:
  1. `setIsRegistering(true)`
  2. Load MSK: `SecureKeys.loadMasterSecret()` → `Fr.fromString(hex)`
  3. Call `signTagRegistration(secretKey, tag, l2Address)` from `tagAuth.ts`
  4. Get App Attest assertion (or skip if `IS_TEST_ACCOUNT`)
  5. Call `TagService.registerTag(tag, l2Address, grumpkinPubKey, sig, assertion)`
  6. Success → add self to AddressBook, proceed to home
  7. Error → `setTagError(message)`, `setIsRegistering(false)`
- Wire `onTagInputChanged` to update `tagInput` state + clear `tagError`
- Pass new props to `NativeOnboardingView`

**Also modify** `app/onboarding.tsx` — same changes (this is a duplicate onboarding route;
keep them in sync or deduplicate into a shared hook)

### 3C. Replace Mocks + Contact Resolution

**Modify** `app/(tabs)/index.tsx` `HomeWithAccount`:
- **Ensure `AddressBookStorage.get().initialize()` is called** on mount (via useEffect or
  existing hook) before any `findByTag` calls
- **Remove** `TAG_TO_ADDRESS` dictionary entirely
- Replace `TAG_TO_ADDRESS[selectedContact.tag]` in `handleConfirmSend` with:
  - First check AddressBook cache: `addressBook.findByTag(tag)`
  - If not cached, call `TagService.resolveL2(tag)` and cache result
- **Handle retired tags (410 with successor):**
  - Show alert: "This tag has been changed to @{successor}.zk.money. Update contact?"
  - If user confirms: call `resolveL2(successor)`, update AddressBook entry
  - Do NOT auto-follow without confirmation (prevents loops, user stays in control)
  - If successor is also retired, show "Contact's tag is no longer active" error

**Modify** `modules/native-ui/ios/Screens/NewPayment/NewPaymentContentView.swift`:
- Remove hardcoded `contacts` array
- Add `contacts` as `@Binding` or ViewModel `@Published` property (received from React via prop)
- Add `searchResults: [ContactOption]` from ViewModel
- Wire search bar `onChange` to emit `onSearchChanged` event to React

**Modify** `modules/native-ui/ios/Bridge/NativeNewPaymentModule.swift`:
- Add Props: `contacts` (String, JSON), `searchResults` (String, JSON)
- Add Event: `onSearchChanged` (emits `{ text: String }`)

**Modify** `modules/native-ui/ios/Bridge/NativeNewPaymentExpoView.swift`:
- Wire new props/events, parse JSON contacts into `[ContactOption]`

**Modify** `app/(tabs)/index.tsx`:
- Pass `contacts` prop (from AddressBook entries) to NativeNewPaymentView
- Handle `onSearchChanged`: debounce → `TagService.lookupTag(text)` → set searchResults
- Handle contact selection from search: resolve l2Address, add to AddressBook

### 3D. Mock Tag Seeding (Test Mode)

**Create** `packages/mobile/wallet-mobile/src/utils/seedTestTags.ts`
- If `IS_TEST_ACCOUNT`:
  1. Derive maria's keys from `Fr.ZERO`: `deriveTagSigningKey(Fr.ZERO)` → pubkey,
     derive l2Address from `Fr.ZERO` using `deriveKeys` + `computeAddress`
  2. Derive theo's keys from `Fr.ONE`
  3. Call `TagService.registerTag("maria", ...)` — ignore 409 (already registered)
  4. Call `TagService.registerTag("theo", ...)` — ignore 409
  5. Add both to local AddressBook: `{ name: "Maria Teixeira", tag: "maria", address: l2Addr }`
     and `{ name: "Theo", tag: "theo", address: l2Addr }`
- Called from `useEffect` in `HomeWithAccount` on mount, **after** AddressBookStorage init

### 3E. Edit Tag UI

**Placement:** Add to an existing settings/profile screen, or as a simple modal accessible from
home screen (exact placement TBD — "doesn't have to be the best place, more of feature-testing").

Minimal implementation:
- Text input for new tag + "Update" button
- Calls `signTagUpdate` then `TagService.updateTag(oldTag, newTag, l2Address, schnorrSig)`
- Shows errors: "tag taken", "already edited once", "auth failed"
- On success: update local AddressBook entry

> 3A is a prerequisite for 3B-3E. 3B-3E can be parallelized once 3A is done.

---

## Phase 4: Verification

### Server tests
```bash
cd packages/backend/ens-gateway
pnpm test                          # all unit + e2e tests
```

### Required test coverage
- **Unit:** TagStore CRUD, race conditions, crash recovery, message hashing, Schnorr roundtrip
- **Route shadowing:** `/lookup/sometag` not captured by CCIP; `/ccip/:sender/:data` still works
- **E2E L2:** register → lookup → resolve → update → retired lookup → re-register rejected
- **Concurrent:** parallel register same tag → exactly one 200, rest 409
- **CCIP regression:** existing CCIP-Read e2e tests still pass with new route layout
- **Message parity:** mobile `computeRegisterMessage` produces identical bytes as server for
  same inputs (Fr.ZERO/Fr.ONE test vectors)
- **Field validation:** malformed l2Address, invalid grumpkinPubKey → 400 (not crash)
- **updateTag ownership:** oldTag must match owner's current tag, not just any tag

### Cross-layer smoke test
1. Start ens-gateway: `cd packages/backend/ens-gateway && pnpm start`
2. Register mock tags (curl):
   ```
   curl -X POST http://localhost:5030/register-tag -H "Content-Type: application/json" \
     -d '{"tag":"testuser","l2Address":"0x...","grumpkinPublicKey":"0x...","signature":"0x..."}'
   ```
3. Lookup: `curl http://localhost:5030/lookup/testuser`
4. Resolve: `curl http://localhost:5030/resolve-l2/testuser`
5. Build mobile: `cd packages/mobile/wallet-mobile && pnpm build:all`
6. Run on device: onboarding → claim tag → verify in server logs
7. Send flow: select contact → amount → confirm → verify tag resolves to correct l2Address
8. Edit tag: change tag → verify old tag returns 410, new tag resolves

### Existing tests still pass
```bash
cd packages/backend/ens-gateway && pnpm test     # existing L1 tests unaffected
cd packages/front-core && pnpm test               # AddressEntry changes don't break
```

---

## Phase 5: Post-Implementation TODO Doc

After implementation is complete, create `packages/backend/ens-gateway/TODO_TAG_RESOLVER.md`
capturing deferred hardening items:

- **Rate limiting** — Add IP-based rate limiting (e.g. `express-rate-limit`, 5 registrations
  per IP per hour) for when App Attest is disabled. Currently no DoS protection in dev mode.
- **Single normalizeTag implementation** — Currently duplicated in `ens-gateway/src/utils/`
  and `front-core/src/utils/`. Extract to a single shared package or add conformance test
  suite that both packages run to prevent drift.
- **Tombstone reclaim policy** — Tags are permanently burned on edit. Consider whether to
  allow reclaiming after a cooldown period (e.g. 90 days) under admin policy.
- **Database migration** — JSON file storage works for now but won't scale. Plan SQLite or
  Postgres migration for production.
- **App Attest attestation endpoint** — Current plan only verifies assertions. Full flow
  should include initial attestation registration (`attestKey` → server stores attested
  device). Add `POST /attest-device` endpoint.
- **Audit logging** — Log all mutations (register, edit) with timestamps and IP for
  abuse investigation.

---

## File Summary

| File | Action | Phase |
|------|--------|-------|
| `ens-gateway/app.ts` | MODIFY | 0A+0B+2B |
| `ens-gateway/src/utils/normalizeTag.ts` | CREATE | 0C |
| `front-core/src/utils/normalizeTag.ts` | CREATE | 0C |
| `ens-gateway/src/stores/TagStore.ts` | CREATE | 1A |
| `ens-gateway/src/stores/MutationQueue.ts` | CREATE | 1A |
| `ens-gateway/test/unit/tagStore.test.ts` | CREATE | 1A |
| `front-core/src/types/account.ts` | MODIFY | 1B |
| `front-core/src/backend/storages/AddressBookStorage.ts` | MODIFY | 1B |
| `ens-gateway/src/utils/schnorrAuth.ts` | CREATE | 2A |
| `ens-gateway/test/unit/schnorrAuth.test.ts` | CREATE | 2A |
| `ens-gateway/package.json` | MODIFY | 2A |
| `ens-gateway/src/routes/registerTag.ts` | CREATE | 2B |
| `ens-gateway/src/routes/lookupTag.ts` | CREATE | 2B |
| `ens-gateway/src/routes/resolveL2.ts` | CREATE | 2B |
| `ens-gateway/src/routes/updateTag.ts` | CREATE | 2B |
| `ens-gateway/src/utils/config.ts` | MODIFY | 2B |
| `ens-gateway/test/e2e-l2.test.ts` | CREATE | 2B |
| `ens-gateway/src/services/AppAttestVerifier.ts` | CREATE | 2C |
| `ens-gateway/src/stores/AppAttestStore.ts` | CREATE | 2C |
| `wallet-mobile/modules/app-attest/ios/AppAttestModule.swift` | CREATE | 2D |
| `wallet-mobile/modules/app-attest/index.ts` | CREATE | 2D |
| `wallet-mobile/modules/app-attest/expo-module.config.json` | CREATE | 2D |
| `front-core/src/backend/services/TagService.ts` | CREATE | 2E |
| `wallet-mobile/src/config.ts` | MODIFY | 2E |
| `wallet-mobile/src/utils/tagAuth.ts` | CREATE | 3A |
| `wallet-mobile/modules/native-ui/.../OnboardingContentView.swift` | MODIFY | 3B |
| `wallet-mobile/modules/native-ui/.../NativeOnboardingModule.swift` | MODIFY | 3B |
| `wallet-mobile/modules/native-ui/.../NativeOnboardingExpoView.swift` | MODIFY | 3B |
| `wallet-mobile/modules/native-ui/index.ts` | MODIFY | 3B |
| `wallet-mobile/app/(tabs)/index.tsx` | MODIFY | 3B+3C |
| `wallet-mobile/app/onboarding.tsx` | MODIFY | 3B |
| `wallet-mobile/modules/native-ui/.../NewPaymentContentView.swift` | MODIFY | 3C |
| `wallet-mobile/modules/native-ui/.../NativeNewPaymentModule.swift` | MODIFY | 3C |
| `wallet-mobile/modules/native-ui/.../NativeNewPaymentExpoView.swift` | MODIFY | 3C |
| `wallet-mobile/src/utils/seedTestTags.ts` | CREATE | 3D |

---

## Risks

1. **Schnorr length-prefix mismatch** (HIGH) — mobile prepends `numToInt32BE(msg.length)`,
   server WASM may not. Cross-verification test in 2A is the first thing to run. If mismatched,
   server replicates the prefix.

2. **`@aztec/bb.js` WASM cold start** (~2s) — pre-warm on server boot. Acceptable.

3. **App Attest on simulator** — `DCAppAttestService.isSupported()` returns false on simulator.
   Test mode bypass handles this.

4. **Duplicate onboarding** — `onboarding.tsx` and `(tabs)/index.tsx` both have `OnboardingFlow`.
   Changes must be applied to both, or extracted into a shared hook first.

---

## Review Fixes Applied

Changes based on two rounds of external review:

**Round 1:**
1. Route shadowing → Phase 0A (CCIP → `/ccip` prefix)
2. CORS PUT → Phase 0B
3. AddressBook init → Phase 3C explicit requirement
4. Tag normalization → Phase 0C canonical utility
5. Race protection → uniqueness checks inside queued mutation
6. Crash consistency → single-file atomic snapshot (temp+rename)
7. Update auth message → explicit V1 format with domain prefixes
8. CCIP regression tests → added to Phase 2B
9. Retired tag UX → explicit UI policy (prompt, don't auto-follow)

**Round 2:**
10. Message encoding ambiguity → `:`-delimited fields (tags can't contain `:`)
11. updateTag ownership → added `owners[l2Address].tag === oldTag` invariant
12. Field validation → validate l2Address/grumpkinPubKey format before crypto
13. Expo module scaffold → verify against existing modules before implementation
14. Message parity tests → mobile vs server byte-identical for same inputs

**Deferred to TODO doc (Phase 5):**
- Rate limiting when App Attest is off
- Single normalizeTag implementation (currently duplicated)
- Tombstone reclaim policy
- Database migration
- Audit logging
