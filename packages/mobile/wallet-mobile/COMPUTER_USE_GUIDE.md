# Computer-Use Guide: zkMoney Mobile App (iOS Simulator)

Guide for AI agents (Claude Code + computer-use MCP) to build, launch, navigate, and test the
zkMoney mobile wallet on the iOS simulator. Written from hands-on walkthrough experience.

## Environment

| Item              | Value                                                  |
| ----------------- | ------------------------------------------------------ |
| Simulator device  | iPhone 17 (iOS 26.4)                                   |
| Simulator UUID    | `5F8E3C0C-8659-4D43-8409-9709104BCB8B`                 |
| App bundle ID     | `xyz.obsidion.mobile`                                  |
| App display name  | zkMoney                                                |
| Metro port        | `http://localhost:8081`                                 |
| Node.js           | >= 20.10.0 (use `nvm use 20.10.0` — system Node may be too old) |
| Backend LAN IP    | `10.13.132.164` (configured in `.env`)                 |
| Test account mode | `EXPO_PUBLIC_IS_TEST_ACCOUNT=true` in `.env`           |

## Build & Run Commands

### First-time setup (from repo root)

```bash
cd packages/mobile
pnpm setup              # Full setup: deps + CRS + native modules + TS + pods (~15-25 min)
```

### Build all TypeScript packages (after code changes)

```bash
cd packages/mobile/wallet-mobile
pnpm build:all          # Chains: foundation -> simulator -> pxe -> sdk -> core
```

### Start Metro dev server

```bash
cd packages/mobile/wallet-mobile
source ~/.nvm/nvm.sh && nvm use 20.10.0    # CRITICAL: Metro crashes on Node < 20
pnpm start --reset-cache                   # Starts Metro on localhost:8081
```

Metro crash `configs.toReversed is not a function` = wrong Node version.

### Build and install on simulator

```bash
# Full pipeline (JS bundle + pods + install)
cd packages/mobile/wallet-mobile
npx expo run:ios --device "iPhone 17"

# Swift-only incremental rebuild (~60-90s)
cd packages/mobile/wallet-mobile
xcodebuild -workspace ios/walletmobile.xcworkspace -scheme walletmobile \
  -sdk iphonesimulator -destination "id=5F8E3C0C-8659-4D43-8409-9709104BCB8B" build
```

### Reinstall after Swift rebuild

```bash
kill -9 $(pgrep -f xyz.obsidion.mobile) 2>/dev/null
xcrun simctl install booted ~/Library/Developer/Xcode/DerivedData/walletmobile-*/Build/Products/Debug-iphonesimulator/zkMoney.app
xcrun simctl launch booted xyz.obsidion.mobile
```

### Connect app to Metro (if app shows blank/disconnected)

Deep link to connect dev client to Metro:

```bash
xcrun simctl openurl 5F8E3C0C-8659-4D43-8409-9709104BCB8B \
  "xyz.obsidion.mobile://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081"
```

### Boot / shutdown simulator

```bash
xcrun simctl boot "iPhone 17"
xcrun simctl shutdown "iPhone 17"
open -a Simulator                          # Bring Simulator.app to front
```

### Backend services (run from repo root)

```bash
cd packages/backend/paylinkStorage && pnpm start    # Paylink storage (port 5020)
cd packages/backend/email-registry && pnpm start     # Email registry (port 5010)
cd packages/backend/fees && pnpm start               # Fee service
```

## App Structure & Navigation Map

```
App Launch
  |
  +-- Onboarding (first launch / after reset)
  |     Page 1: "The first private spending account"  [Next ->]
  |     Page 2: "Pay anyone and anywhere, privately"  [Let's go]
  |     Sign-in: Google / Apple / X / Skip
  |     Create Account: "Your wallet, your rules"     [Create Account]
  |     Claim Tag: "@______.zk.money"                  [Claim tag / Maybe later]
  |
  +-- Home Tab (main screen)
  |     - Profile icon (top-left) -- opens profile overlay
  |     - Search bar
  |     - QR scanner icon
  |     - Notification bell (top-right) -- ALSO triggers Reset App dialog
  |     - Balance card: USDC $X.XX / Available balance
  |     - Token carousel dots (USDC / other tokens)
  |     - "Add funds to get started" section (when empty)
  |     - [+ Add Funds]  [> New Payment] action buttons
  |
  +-- Activity Tab
  |     - Search bar
  |     - Filter tabs: All | Received | Sent | Deposits | Withdrawals
  |     - Transaction list (or "No transactions yet")
  |
  +-- Settings Tab
        - APP ATTEST / ZK SPONSOR: enrollment, cached proof, state, VKey hash
        - OBSIDIONFPC CONTRACT: address, fee juice balance
        - TOKEN DEBUG: USDC address, symbol, decimals, balance, FPC address
        - [Enroll] button
```

## New Payment Screen (from Home -> New Payment)

```
New Payment
  |
  +-- Search bar + QR scanner
  +-- Recent contacts (e.g. Maria Teixeira, Theo)
  +-- "Go to contacts" link
  +-- New Contact (add by @tag)
  |
  +-- Other payment methods:
        - Create payment link  --> Send Funds Via Link screen
        - Claim payment link   --> Claim Payment Link screen (URL paste)
        - Pay to X handle      --> Twitter paylink flow
```

## Key User Flows

### 1. Faucet (Add Funds) -- DO THIS FIRST

Without funds, ALL send operations fail with "Account, token, or token service not available."

```
Home -> [+ Add Funds] -> Add Funds sheet slides up
  -> "Fund your account" / "Deposit USDC from your wallet"
  -> [Connect Wallet] (triggers on-chain faucet in test mode)
  -> Wait for USDC to arrive
  -> Dismiss sheet
  -> Balance updates on Home
```

**This is required before any transfer, paylink creation, or send operation.**

### 2. Regular Transfer (Send to Contact)

```
Home -> [> New Payment] -> tap contact (e.g. Maria Teixeira)
  -> Contact Payment History ("No payments yet")
  -> [Send ->] button
  -> Send Amount screen (numpad, USD amount)
  -> [Send funds]
  -> Confirm Send screen:
       To: Maria Teixeira (@maria.zk.money)
       Amount: 10 USDC
       Network fee: Free (sponsored)
       Network: Aztec Testnet
  -> [Confirm Send]
  -> Proving screen (ZK proof generation)
  -> Success -> back to Home
```

### 3. Create Payment Link (Paylink)

```
Home -> [> New Payment] -> "Create payment link"
  -> Send Funds Via Link screen:
       Amount (numpad)
       Expiration Duration: "Expire in 7 days" (dropdown)
       Protect Payment: "Require validation to claim" (toggle)
  -> [Send funds]
  -> Proving -> generates shareable link
  -> Share sheet (copy/send link)
```

### 4. Claim Payment Link (Direct -- recommended for simulator)

Google/Apple Sign-In do NOT work on simulator. Use **direct paylink claim** (no auth required).

```
Home -> [> New Payment] -> "Claim payment link"
  -> Claim Payment Link screen
  -> Paste paylink URL in input field
  -> App parses link, shows amount
  -> [Claim] -> proves + claims funds
```

To paste a URL into the simulator:
1. Write the URL to clipboard: `mcp__computer-use__write_clipboard`
2. Tap the input field
3. Long-press to get paste menu, or use Cmd+V via `mcp__computer-use__key` with `cmd+v`

### 5. Reset App

```
Home -> tap notification bell icon (top-right)
  -> "Reset App" dialog: "Clear all data and restart? This will delete your account."
  -> [Reset] -> app reloads JS bundle -> back to Onboarding
```

## Computer-Use Tips & Gotchas

### Typing into fields

The `type` tool does NOT work with iOS simulator text fields. Instead:

1. **Use the on-screen keyboard** -- tap individual keys on the simulator's virtual keyboard
2. **Use clipboard paste** -- write text to clipboard, tap field, long-press for paste menu
3. **Zoom in first** (`mcp__computer-use__zoom`) to get accurate key positions before tapping

### Keyboard key positions

When the iOS keyboard is visible, zoom into the keyboard region to identify exact key coordinates.
Keys are small and easy to mis-tap. Common mistakes:
- Hitting adjacent keys (e.g. "t" instead of "r")
- Missing the key entirely if coordinates are slightly off

### Number pad

The Send Amount screens use a custom numpad (not the iOS keyboard). Keys are larger and easier
to tap accurately. Layout:

```
[1] [2] [3]
[4] [5] [6]
[7] [8] [9]
[,] [0] [<-]
```

### Simulator location on multi-monitor setups

The Simulator window may be on any monitor. After `open_application`, take a screenshot. If
Simulator isn't visible, use `switch_display` to check other monitors.

### Waiting for screens

- After tapping navigation buttons, wait 1-2 seconds before screenshot
- After app reset, wait 3-5 seconds for JS bundle reload
- After Create Account, wait 3-5 seconds for PXE initialization
- After faucet/send operations, wait longer (proving can take 10-30+ seconds)

### Scrolling

Some screens have content below the fold (e.g. New Payment list, Settings). Use
`mcp__computer-use__scroll` to reveal more content.

### Deep link to open paylink

To test paylink claim via deep link (skipping manual URL paste):

```bash
xcrun simctl openurl booted "https://zk.money/paylink?nonce=...&amount=..."
```

## Backend Services Required

| Service           | Port | Purpose                       | Required for           |
| ----------------- | ---- | ----------------------------- | ---------------------- |
| Paylink storage   | 5020 | Stores/retrieves paylink data | Create + claim paylink |
| Email registry    | 5010 | JWK / aud allowlist + email-hash lookup | Paylink-by-email claim |
| ENS gateway       | 5030 | Tag resolution                | @tag lookups           |
| Address registry  | 8082 | Contract registry             | Account deployment     |
| Aztec sandbox     | 8080 | L2 network                    | All on-chain operations|

Check sandbox status:
```bash
curl -s -X POST http://localhost:8080 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}'
```

## .env Configuration

```
EXPO_PUBLIC_IS_TEST_ACCOUNT=true
EXPO_PUBLIC_NETWORK=sandbox
EXPO_PUBLIC_USE_HARDCODED_ARTIFACT=true
EXPO_PUBLIC_USE_LOCAL_ARTIFACT_FOR_TOKEN=true
EXPO_PUBLIC_EMAIL_REGISTRY_URL=http://10.13.132.164:5010
EXPO_PUBLIC_PAYLINK_STORAGE_URL=http://10.13.132.164:5020
EXPO_PUBLIC_ENS_GATEWAY_URL=http://10.13.132.164:5030
EXPO_PUBLIC_ADDRESS_REGISTRY_URL=http://10.13.132.164:8082
```

`IS_TEST_ACCOUNT=true` swaps WebAuthn for ECDSA K256 signing, allowing automation without
biometric prompts.

## Test Account Mode vs Normal Mode

| Component        | Normal mode                         | Test mode                           |
| ---------------- | ----------------------------------- | ----------------------------------- |
| Wallet class     | `ObsidionWallet`                    | `ObsidionAlphaTestWallet`           |
| Auth service     | `MobileAlphaAuthService` (WebAuthn) | `TestAlphaAuthService` (ECDSA K256) |
| Contract         | `obsidionAccountAlpha`              | `obsidionAccountAlphaTest`          |
| Key storage      | iOS Keychain (SecureKeys JSI)       | Plain AsyncStorage (`TestModeAsyncStorageMasterKeyVault` for MSK at `test_msk_hex` + the existing `test_k256_private_key` for K256). No biometric gating at any layer. |
| Biometric prompt | Yes (blocks automation)             | Never — neither simulator nor physical device prompts in test mode. Maestro / on-device automation works without `#if targetEnvironment(simulator)` workarounds. |

## Recommended Test Sequence

1. Boot simulator + start Metro
2. Launch app -> complete Onboarding (skip sign-in, create account, claim tag)
3. **Faucet first**: Home -> Add Funds -> get test USDC
4. Regular transfer: New Payment -> contact -> amount -> send
5. Create paylink: New Payment -> Create payment link -> amount -> send
6. Claim paylink: New Payment -> Claim payment link -> paste URL -> claim
7. Check Activity tab for transaction history
8. Check Settings for debug info
