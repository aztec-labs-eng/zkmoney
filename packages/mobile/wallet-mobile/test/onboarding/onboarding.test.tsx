// @vitest-environment jsdom

import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { Platform } from "react-native"

const mocks = vi.hoisted(() => {
  const ensGatewayUrl = "https://ens-gateway.test"
  const l2Address = "0x" + "11".repeat(32)
  const rollupAddress = "rollup-test"
  const fakeSecret = { toBigInt: () => 1234n }
  const account = {
    getAddress: () => ({ toString: () => l2Address }),
    getCompleteAddress: () => ({
      publicKeys: {
        masterTaggingPublicKey: { toString: () => "0xtagging-master" },
      },
    }),
  }
  const accountState = { obsidionAccount: undefined as typeof account | undefined }
  const createAccount = vi.fn(async () => {
    accountState.obsidionAccount = account
    return account
  })
  const getSecretKey = vi.fn(async () => fakeSecret)
  const routerReplace = vi.fn()
  const openURL = vi.fn(async () => undefined)
  const waitlistUrl = "https://waitlist.test"
  const recordCurrentWalletIdentityTag = vi.fn(async () => undefined)
  const generate = vi.fn()
  const lookupResults = new Map<string, boolean>()
  // The create-flow availability probe reads the oxide Registry (via the
  // shared helper); registration itself goes through registerOxideAccount
  // below — the ens-gateway is out of the create path entirely.
  const isTagRegisteredOnRegistry = vi.fn(async (tag: string) => lookupResults.get(tag) ?? false)
  // l2Address (lowercase) -> tag returned by the gateway's /resolve-owner/.
  const ownerTags = new Map<string, string>()
  const fetchCalls: Array<{ url: string; body?: Record<string, unknown> }> = []
  const identityEntries: Record<string, { usertag: string; l2Address: string; updatedAt: number }> =
    {}
  const recordPasskeyIdentityMapping = vi.fn(async () => undefined)
  // Backing record for the AccountStorage mock (rename-after-login path).
  const storedAccount = { current: { name: "Account 1" } as { name: string } | undefined }
  const updateAccount = vi.fn(async (state: { name: string }) => {
    storedAccount.current = state
  })
  // Latest handler passed to useShakeOverride (null = default shake-to-reset).
  const shakeOverride = { handler: null as (() => void) | null }
  // Authoritative oxide a1 registration — the create flow AWAITS this and
  // blocks completion on the outcome. Default: every attempt lands; tests
  // drive "taken"/outages via mock*Once / mockResolvedValue, and
  // resetSharedMocks restores this default (mockReset wipes implementations).
  type OxideRegistrationOutcome =
    | { status: "registered"; name: string; oxideAccount: string }
    | { status: "taken" }
  const oxideAccountAddress = "0x" + "aa".repeat(20)
  const oxideRegistered = async (tag: string): Promise<OxideRegistrationOutcome> => ({
    status: "registered",
    name: tag,
    oxideAccount: oxideAccountAddress,
  })
  const registerOxideAccount = vi.fn(oxideRegistered)
  return {
    ensGatewayUrl,
    l2Address,
    rollupAddress,
    fakeSecret,
    account,
    accountState,
    createAccount,
    getSecretKey,
    routerReplace,
    openURL,
    waitlistUrl,
    recordCurrentWalletIdentityTag,
    generate,
    lookupResults,
    isTagRegisteredOnRegistry,
    ownerTags,
    fetchCalls,
    identityEntries,
    recordPasskeyIdentityMapping,
    storedAccount,
    updateAccount,
    shakeOverride,
    oxideRegistered,
    registerOxideAccount,
  }
})

vi.mock("react-native", async () => {
  const ReactModule = await import("react")
  const passthrough =
    (tag: keyof JSX.IntrinsicElements) =>
    ({ children, onPress, testID, ...props }: Record<string, unknown>) =>
      ReactModule.createElement(
        tag,
        {
          ...props,
          ...(testID ? { "data-testid": testID } : {}),
          ...(onPress ? { onClick: onPress as () => void } : {}),
        },
        children as React.ReactNode,
      )

  return {
    View: passthrough("div"),
    Text: passthrough("span"),
    TouchableOpacity: passthrough("button"),
    StyleSheet: {
      absoluteFill: {},
      create: <T extends Record<string, unknown>>(styles: T) => styles,
    },
    Linking: { openURL: mocks.openURL },
    // isSecurityKeyPrfSupported() (via prfOsFloor) reads Platform; below 26.4 it
    // returns false, so the create flow defaults to the platform passkey path.
    // The combined-mode tests bump Version to "26.4" to exercise the iOS 26.4 path.
    Platform: {
      OS: "ios",
      Version: "18.0",
      select: (options: Record<string, unknown>) => options.ios ?? options.default,
    },
  }
})

// onboarding.tsx now transitively imports mskPrf (via resolveCreateError →
// providerSteering), which loads Fr at module-eval — stub it so the suite doesn't
// pull the real @aztec field module. Mirrors the other passkey-layer tests.
vi.mock("@aztec/aztec.js/fields", () => {
  class Fr {
    static fromBufferReduce(_buf: Buffer | Uint8Array): Fr {
      return new Fr()
    }
  }
  return { Fr }
})

vi.mock("expo-router", () => ({
  useRouter: () => ({ replace: mocks.routerReplace }),
}))

vi.mock("@obsidion/front-core", async () => {
  const actual = await vi.importActual<typeof import("../shims/frontCore")>("@obsidion/front-core")
  return {
    ...actual,
    AccountStorage: {
      get: () => ({
        getAccount: async () => mocks.storedAccount.current,
        updateAccount: mocks.updateAccount,
      }),
    },
    useAccountContext: () => ({
      createAccount: mocks.createAccount,
      obsidionAccount: mocks.accountState.obsidionAccount,
      getSecretKey: mocks.getSecretKey,
    }),
    useAztecContext: () => ({ rollupAddress: mocks.rollupAddress }),
  }
})

vi.mock("@obsidion/sdk", () => ({
  AUTH_TYPE: { WEB_AUTHN: "WEB_AUTHN" },
  Network: { TESTNET: "testnet" },
  OtherActionEnum: { CONTRACT_CALL: "CONTRACT_CALL", FAUCET: "FAUCET" },
  QueueStatus: { FAILED: "FAILED", PENDING: "PENDING", SUCCESS: "SUCCESS" },
  TokenActionEnum: { RECEIVE: "RECEIVE", SEND: "SEND" },
  TransactionStatusEnum: { FAILED: "FAILED", PENDING: "PENDING", SUCCESS: "SUCCESS" },
}))

vi.mock("../../modules/native-ui", () => ({
  NativeOnboardingV3WelcomeView: (props: Record<string, any>) => {
    let tagInput: HTMLInputElement | null = null
    return (
      <div data-testid="onboarding-welcome">
        <span data-testid="welcome-usertag">{props.usertag}</span>
        <span data-testid="welcome-login-usertag">{props.loginUsertag}</span>
        <span data-testid="welcome-phase">{props.phase}</span>
        {props.errorMessage ? <span data-testid="welcome-error">{props.errorMessage}</span> : null}
        <button data-testid="lets-go" onClick={props.onLetsGo}>
          lets go
        </button>
        <button data-testid="create-account" onClick={props.onCreateAccount}>
          create account
        </button>
        <button data-testid="join-waitlist" onClick={props.onJoinWaitlist}>
          join waitlist
        </button>
        <button data-testid="log-in" onClick={props.onLogIn}>
          log in
        </button>
        <button data-testid="type-tag" onClick={props.onTypeTagManually}>
          type tag
        </button>
        <input data-testid="tag-input" ref={(el) => (tagInput = el)} />
        <button
          data-testid="submit-tag"
          onClick={() => props.onSubmitTag?.({ nativeEvent: { tag: tagInput?.value ?? "" } })}
        >
          submit tag
        </button>
        <button data-testid="claim-tag" onClick={props.onClaimTag}>
          claim tag
        </button>
        <button data-testid="dismiss-picker" onClick={props.onDismissAccountPicker}>
          dismiss
        </button>
        <button data-testid="show-all-passkeys" onClick={props.onShowAllPasskeys}>
          show all passkeys
        </button>
        {(props.savedUsertags ?? []).map((tag: string) => (
          <button
            key={tag}
            data-testid={`account-${tag}`}
            onClick={() => props.onSelectAccount?.({ nativeEvent: { usertag: tag } })}
          >
            {tag}
          </button>
        ))}
      </div>
    )
  },
  NativeOnboardingV3TutorialView: (props: Record<string, any>) => (
    <div data-testid="onboarding-tutorial">
      <button data-testid="get-started" onClick={props.onComplete}>
        get started
      </button>
    </div>
  ),
}))

vi.mock("../../src/config", () => ({
  // ENS_GATEWAY_URL survives only for the login-recovery resolveOwner path
  // (dropped in the U4 self-tag persistence cutover); the create flow makes
  // zero gateway calls.
  ENS_GATEWAY_URL: mocks.ensGatewayUrl,
  IS_SIMULATOR: true,
  WAITLIST_URL: mocks.waitlistUrl,
}))

vi.mock("../../src/profile/currentWalletIdentity", () => ({
  recordCurrentWalletIdentityTag: mocks.recordCurrentWalletIdentityTag,
}))

vi.mock("../../src/platform/passkey/passkeyIdentityMapping", () => ({
  recordPasskeyIdentityMapping: mocks.recordPasskeyIdentityMapping,
}))

// The real module pulls in the native shake bridge; capture registrations
// instead so tests can fire the override by hand.
vi.mock("../../src/hooks/useShakeToReset", () => ({
  useShakeOverride: (handler: (() => void) | null) => {
    mocks.shakeOverride.handler = handler
  },
}))

// The real hook drags the a1 oxide-registration chain (wallet/config → viem,
// Expo runtime) into the module graph. The stub keeps those deps out of the
// suite; the create flow awaits it as the authoritative registration, so the
// mock's resolved outcome drives claim/retry/failure behavior.
vi.mock("../../src/hooks/useOxideAccountRegistration", () => ({
  useOxideAccountRegistration: () => mocks.registerOxideAccount,
}))

// The error mapper (resolveOxideRegistrationError) imports AccountServiceError
// from the client module, which hard-imports the App-Attest Expo native module
// — unloadable in jsdom. The mapper only needs the class for instanceof.
vi.mock("../../src/platform/accountService/AccountServiceClient", () => {
  class AccountServiceError extends Error {
    status: number
    constructor(status: number, message = "account-service error") {
      super(message)
      this.status = status
    }
  }
  return { AccountServiceError }
})

// The create-flow availability probe resolves through the shared helper, which
// pulls in config.ts + viem + wallet-config. Stub it so the probe is a
// controllable boolean and those deps stay out of the onboarding suite.
vi.mock("../../src/platform/oxide/registryTagResolution", () => ({
  isTagRegisteredOnRegistry: mocks.isTagRegisteredOnRegistry,
  resolveTagViaRegistry: vi.fn(),
}))

vi.mock("../../src/platform/passkey/PasskeyIdentityMapStore", () => ({
  PasskeyIdentityMapStore: {
    get: () => ({
      entries: async () => ({ ...mocks.identityEntries }),
      lookup: async (id: string) => mocks.identityEntries[id] ?? null,
      upsert: vi.fn(async () => undefined),
    }),
  },
}))

vi.mock("random-words", () => ({
  generate: mocks.generate,
}))

vi.mock("../../src/utils/resetApp", () => ({
  resetApp: vi.fn(),
}))

import OnboardingScreen from "../../app/onboarding"
import { PasskeyCreateError } from "../../src/platform/passkey/passkeyCreateError"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function mockEnsGatewayFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const parsedBody = init?.body ? JSON.parse(init.body as string) : undefined
      mocks.fetchCalls.push({ url, body: parsedBody })

      if (url.includes("/lookup/")) {
        const tag = decodeURIComponent(url.split("/lookup/")[1] ?? "")
        return jsonResponse({
          exists: mocks.lookupResults.get(tag) ?? false,
          status: mocks.lookupResults.get(tag) ? "active" : "not_found",
        })
      }

      if (url.includes("/resolve-owner/")) {
        const address = decodeURIComponent(url.split("/resolve-owner/")[1] ?? "")
        return jsonResponse({
          tag: mocks.ownerTags.get(address.toLowerCase()) ?? null,
          xmtpAddress: null,
        })
      }

      return jsonResponse({ error: `unexpected URL: ${url}` }, 500)
    }),
  )
}

function resetSharedMocks() {
  mocks.accountState.obsidionAccount = undefined
  mocks.shakeOverride.handler = null
  mocks.storedAccount.current = { name: "Account 1" }
  mocks.lookupResults.clear()
  mocks.ownerTags.clear()
  mocks.fetchCalls.length = 0
  for (const key of Object.keys(mocks.identityEntries)) {
    delete mocks.identityEntries[key]
  }
  mocks.generate.mockReset()
  // mockReset wipes queued *Once outcomes a test left behind; re-apply the
  // registered-by-default implementation (clearAllMocks below keeps impls).
  mocks.registerOxideAccount.mockReset()
  mocks.registerOxideAccount.mockImplementation(mocks.oxideRegistered)
  vi.clearAllMocks()
  mockEnsGatewayFetch()
}

describe("OnboardingScreen tag registration", () => {
  beforeEach(() => {
    resetSharedMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("creates a passkey account, registers the pre-generated tag, and exits via the tutorial", async () => {
    mocks.generate.mockReturnValueOnce(["honk", "goose"])

    render(<OnboardingScreen />)
    expect(screen.getByTestId("welcome-usertag").textContent).toBe("honk-goose")

    // "Get started" first opens the explainer sheet; "Create account" there
    // starts the real passkey + claim flow.
    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("introCreate")
    fireEvent.click(screen.getByTestId("create-account"))

    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())

    // The passkey is labeled with the tag — it's what the system sheet shows.
    // On iOS < 26.4 the create dispatches the platform passkey path; the
    // no-backup acknowledgement gate is wired in via onSecurityKeyDetected.
    expect(mocks.createAccount).toHaveBeenCalledWith(
      false,
      "WEB_AUTHN",
      expect.any(Function),
      "@honk-goose",
      undefined,
      { mode: "platform", onSecurityKeyDetected: expect.any(Function) },
    )
    // Registration is the blocking oxide a1 claim; the ens-gateway is out of
    // the create path entirely — no attest, no /register-tag, no /lookup.
    expect(mocks.isTagRegisteredOnRegistry).toHaveBeenCalledWith("honk-goose")
    expect(mocks.registerOxideAccount).toHaveBeenCalledWith("honk-goose", mocks.account)
    expect(mocks.fetchCalls).toHaveLength(0)

    // Recovery breadcrumbs: the profile store AND the synced Keychain identity
    // map both carry the claimed tag (own-tag recovery depends on these writes).
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      tag: "honk-goose",
    })
    expect(mocks.recordPasskeyIdentityMapping).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
    })
    expect(mocks.recordPasskeyIdentityMapping).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      usertag: "honk-goose",
    })

    fireEvent.click(screen.getByTestId("get-started"))
    expect(mocks.routerReplace).toHaveBeenCalledWith("/(tabs)")
  })

  it("retries with fresh random tags when the displayed tag is already taken", async () => {
    mocks.generate
      .mockReturnValueOnce(["used", "tag"]) // mount: displayed tag
      .mockReturnValueOnce(["fresh", "tag"]) // claim retry
    mocks.lookupResults.set("used-tag", true)
    mocks.lookupResults.set("fresh-tag", false)

    render(<OnboardingScreen />)
    expect(screen.getByTestId("welcome-usertag").textContent).toBe("used-tag")

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("create-account"))

    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())

    expect(mocks.isTagRegisteredOnRegistry).toHaveBeenCalledWith("used-tag")
    expect(mocks.isTagRegisteredOnRegistry).toHaveBeenCalledWith("fresh-tag")
    // The taken tag was swapped out BEFORE passkey creation, so the passkey
    // label carries the tag that actually got claimed.
    expect(mocks.createAccount).toHaveBeenCalledWith(
      false,
      "WEB_AUTHN",
      expect.any(Function),
      "@fresh-tag",
      undefined,
      { mode: "platform", onSecurityKeyDetected: expect.any(Function) },
    )
    // Only the fresh (pre-swapped) tag ever reaches registration.
    expect(mocks.registerOxideAccount).toHaveBeenCalledTimes(1)
    expect(mocks.registerOxideAccount).toHaveBeenCalledWith("fresh-tag", mocks.account)
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      tag: "fresh-tag",
    })
  })

  it("claims a fresh random tag when the Registry claim races to taken", async () => {
    mocks.generate
      .mockReturnValueOnce(["honk", "goose"]) // mount: displayed tag (probe says free)
      .mockReturnValueOnce(["fresh", "tag"]) // claim retry after the on-chain race
    mocks.registerOxideAccount.mockResolvedValueOnce({ status: "taken" })

    render(<OnboardingScreen />)
    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("create-account"))

    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())

    // The probe said free but another claimant landed first — the passkey label
    // keeps the raced tag (stale, accepted); the claimed tag is the fresh one.
    expect(mocks.createAccount).toHaveBeenCalledTimes(1)
    expect(mocks.registerOxideAccount).toHaveBeenNthCalledWith(1, "honk-goose", mocks.account)
    expect(mocks.registerOxideAccount).toHaveBeenNthCalledWith(2, "fresh-tag", mocks.account)
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      tag: "fresh-tag",
    })
  })

  it("a registration outage blocks with mapped copy and retries without recreating the account", async () => {
    mocks.generate.mockReturnValueOnce(["honk", "goose"])
    // fetch rejects with a TypeError on a dropped connection — the offline bucket.
    mocks.registerOxideAccount.mockRejectedValueOnce(new TypeError("Network request failed"))

    render(<OnboardingScreen />)
    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("create-account"))

    await waitFor(() =>
      expect(screen.getByTestId("welcome-error").textContent).toBe(
        "You appear to be offline. Check your connection and try again.",
      ),
    )
    expect(screen.getByTestId("welcome-phase").textContent).toBe("idle")
    expect(screen.queryByTestId("onboarding-tutorial")).toBeNull()
    expect(mocks.createAccount).toHaveBeenCalledTimes(1)
    // No half-claimed state: breadcrumbs are only written on a confirmed claim.
    expect(mocks.recordCurrentWalletIdentityTag).not.toHaveBeenCalled()

    // Service back — "Get started" resumes straight into registration with the
    // SAME passkey (accountRef), no second creation.
    fireEvent.click(screen.getByTestId("lets-go"))
    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())
    expect(mocks.createAccount).toHaveBeenCalledTimes(1)
    expect(mocks.registerOxideAccount).toHaveBeenLastCalledWith("honk-goose", mocks.account)
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      tag: "honk-goose",
    })
  })

  it("blocks on tag exhaustion and retries without recreating the account", async () => {
    // Mount + every retry generates an already-taken tag; the Registry claim
    // (authoritative) reports every attempt as taken until the tag frees up.
    mocks.generate.mockReturnValue(["used", "tag"])
    mocks.lookupResults.set("used-tag", true)
    mocks.registerOxideAccount.mockResolvedValue({ status: "taken" })

    render(<OnboardingScreen />)
    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("create-account"))

    await waitFor(() =>
      expect(screen.getByTestId("welcome-error").textContent).toBe(
        "Could not find an available tag",
      ),
    )
    expect(screen.queryByTestId("onboarding-tutorial")).toBeNull()
    // claimRandomTag's full retry budget was spent before giving up.
    expect(mocks.registerOxideAccount).toHaveBeenCalledTimes(5)
    expect(mocks.createAccount).toHaveBeenCalledTimes(1)
    expect(mocks.recordCurrentWalletIdentityTag).not.toHaveBeenCalled()

    // The tag frees up; retrying claims it WITHOUT a second passkey creation.
    // The half-finished passkey is resumed directly, skipping the explainer.
    mocks.lookupResults.set("used-tag", false)
    mocks.registerOxideAccount.mockImplementation(mocks.oxideRegistered)
    fireEvent.click(screen.getByTestId("lets-go"))

    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())
    expect(mocks.createAccount).toHaveBeenCalledTimes(1)
    expect(mocks.registerOxideAccount).toHaveBeenLastCalledWith("used-tag", mocks.account)
  })

  it("an unsupported passkey provider surfaces kind-specific steering copy (not a raw error)", async () => {
    mocks.generate.mockReturnValueOnce(["honk", "goose"])
    // createAccount rethrows the typed PasskeyCreateError from the passkey layer.
    mocks.createAccount.mockRejectedValueOnce(
      new PasskeyCreateError("unsupported-provider", {
        aaguid: "d548826e-79b4-db40-a3d8-11116f7e8349", // Bitwarden
        credentialId: "orphan-cred",
      }),
    )

    render(<OnboardingScreen />)
    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("create-account"))

    await waitFor(() => expect(screen.queryByTestId("welcome-error")).toBeTruthy())
    const text = screen.getByTestId("welcome-error").textContent ?? ""
    expect(text).toContain("Bitwarden")
    expect(text).toContain("iCloud Keychain") // the switch-to-supported steer
    expect(text).not.toContain("orphan-cred") // credentialId never rendered
    expect(screen.getByTestId("welcome-phase").textContent).toBe("idle")
    expect(screen.queryByTestId("onboarding-tutorial")).toBeNull()
  })

  it("on iOS 26.4+, the create flow dispatches a COMBINED create (passkey + security key in one sheet)", async () => {
    const original = (Platform as { Version?: unknown }).Version
    ;(Platform as { Version?: unknown }).Version = "26.4"
    try {
      mocks.generate.mockReturnValueOnce(["honk", "goose"])
      render(<OnboardingScreen />)

      fireEvent.click(screen.getByTestId("lets-go"))
      fireEvent.click(screen.getByTestId("create-account"))

      await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())
      // The COMBINED sheet offers both a platform passkey and a security key in
      // one popup; the chosen authenticator is detected post-ceremony in
      // useAccount, which gates a security key behind onSecurityKeyDetected.
      expect(mocks.createAccount).toHaveBeenCalledWith(
        false,
        "WEB_AUTHN",
        expect.any(Function),
        "@honk-goose",
        undefined,
        { mode: "combined", onSecurityKeyDetected: expect.any(Function) },
      )
    } finally {
      ;(Platform as { Version?: unknown }).Version = original
    }
  })
})

describe("OnboardingScreen login flow", () => {
  beforeEach(() => {
    resetSharedMocks()
    mocks.generate.mockReturnValue(["honk", "goose"])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function seedSavedAccounts() {
    // mocks.account derives mocks.l2Address — "honk-goose" is the matching entry.
    mocks.identityEntries["cred-1"] = {
      usertag: "honk-goose",
      l2Address: mocks.l2Address,
      updatedAt: 2000,
    }
    mocks.identityEntries["cred-2"] = {
      usertag: "old-tag",
      l2Address: "0x" + "33".repeat(32),
      updatedAt: 1000,
    }
  }

  it("logs in with the selected saved account and goes straight home", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    // Newest entry first.
    const rows = screen.getAllByTestId(/^account-/)
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "account-honk-goose",
      "account-old-tag",
    ])

    // With saved accounts, "Let's go" opens the picker instead of creating.
    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("chooseAccount")

    fireEvent.click(screen.getByTestId("account-honk-goose"))

    await waitFor(() => expect(mocks.routerReplace).toHaveBeenCalledWith("/(tabs)"))

    expect(mocks.createAccount).toHaveBeenCalledWith(
      true,
      "WEB_AUTHN",
      expect.any(Function),
      "@honk-goose",
      "cred-1",
    )
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      tag: "honk-goose",
    })
    expect(mocks.recordPasskeyIdentityMapping).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      usertag: "honk-goose",
    })
    // The selected tag drives the "You're almost in @<tag>" progress label
    // (shared loginToSavedAccount path, same as manual entry).
    expect(screen.getByTestId("welcome-login-usertag").textContent).toBe("honk-goose")
    // Login never registers a tag and never shows the tutorial.
    expect(mocks.registerOxideAccount).not.toHaveBeenCalled()
    expect(screen.queryByTestId("onboarding-tutorial")).toBeNull()
  })

  it("blocks when the recovered account derives a different address than the map entry", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-old-tag")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("account-old-tag"))

    await waitFor(() =>
      expect(screen.getByTestId("welcome-error").textContent).toBe(
        "Couldn't log in to this account on this device",
      ),
    )
    expect(screen.getByTestId("welcome-phase").textContent).toBe("idle")
    expect(mocks.routerReplace).not.toHaveBeenCalled()
    expect(mocks.recordCurrentWalletIdentityTag).not.toHaveBeenCalled()
  })

  it("returns to the picker silently when the passkey prompt is cancelled", async () => {
    seedSavedAccounts()
    mocks.createAccount.mockRejectedValueOnce(new Error("UserCancelled"))

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("account-honk-goose"))

    await waitFor(() =>
      expect(screen.getByTestId("welcome-phase").textContent).toBe("chooseAccount"),
    )
    expect(screen.queryByTestId("welcome-error")).toBeNull()
    expect(mocks.routerReplace).not.toHaveBeenCalled()
  })

  it("logs in via Show all passkeys and recovers the tag from the gateway", async () => {
    seedSavedAccounts()

    // The picked credential is unknown to the identity map: it derives an
    // address absent from the saved list, and only the gateway knows its tag.
    const unknownAddress = "0x" + "44".repeat(32)
    mocks.createAccount.mockResolvedValueOnce({
      ...mocks.account,
      getAddress: () => ({ toString: () => unknownAddress }),
    })
    mocks.ownerTags.set(unknownAddress, "lost-tag")

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("chooseAccount")

    fireEvent.click(screen.getByTestId("show-all-passkeys"))

    await waitFor(() => expect(mocks.routerReplace).toHaveBeenCalledWith("/(tabs)"))

    // No credentialId: the iOS sheet must list EVERY passkey for the app.
    expect(mocks.createAccount).toHaveBeenCalledWith(true, "WEB_AUTHN", expect.any(Function))
    expect(mocks.fetchCalls.map((call) => call.url)).toContain(
      `${mocks.ensGatewayUrl}/resolve-owner/${encodeURIComponent(unknownAddress)}`,
    )
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: unknownAddress,
      tag: "lost-tag",
    })
    // The map gets healed with the recovered tag.
    expect(mocks.recordPasskeyIdentityMapping).toHaveBeenCalledWith({
      l2Address: unknownAddress,
      usertag: "lost-tag",
    })
    // The placeholder account name is patched so a future signing-key
    // rotation labels its replacement passkey with the tag.
    expect(mocks.updateAccount).toHaveBeenCalledWith(expect.objectContaining({ name: "@lost-tag" }))
    expect(mocks.registerOxideAccount).not.toHaveBeenCalled()
  })

  it("matches the picked passkey to a saved account by address without a gateway lookup", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("show-all-passkeys"))

    await waitFor(() => expect(mocks.routerReplace).toHaveBeenCalledWith("/(tabs)"))

    // mocks.account derives the honk-goose entry's address — resolved locally.
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      tag: "honk-goose",
    })
    expect(mocks.fetchCalls.map((call) => call.url)).not.toContain(
      `${mocks.ensGatewayUrl}/resolve-owner/${encodeURIComponent(mocks.l2Address)}`,
    )
  })

  it("returns to the picker when the all-passkeys prompt is cancelled", async () => {
    seedSavedAccounts()
    mocks.createAccount.mockRejectedValueOnce(new Error("UserCancelled"))

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("show-all-passkeys"))

    await waitFor(() =>
      expect(screen.getByTestId("welcome-phase").textContent).toBe("chooseAccount"),
    )
    expect(screen.queryByTestId("welcome-error")).toBeNull()
    expect(mocks.routerReplace).not.toHaveBeenCalled()
  })

  it("ignores Show all passkeys while the picker is closed", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("show-all-passkeys"))
    await act(async () => {})

    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(screen.getByTestId("welcome-phase").textContent).toBe("idle")
  })

  it("creates a fresh account via Let's go when no accounts are saved", async () => {
    render(<OnboardingScreen />)

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("create-account"))

    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())
    expect(mocks.createAccount).toHaveBeenCalledWith(
      false,
      "WEB_AUTHN",
      expect.any(Function),
      "@honk-goose",
      undefined,
      { mode: "platform", onSecurityKeyDetected: expect.any(Function) },
    )
  })

  it("dismissing the create-account explainer returns to the welcome screen and re-arms it", async () => {
    render(<OnboardingScreen />)

    // No saved accounts: "Get started" opens the explainer, not the picker.
    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("introCreate")

    // Backdrop tap dismisses the explainer without creating a passkey.
    fireEvent.click(screen.getByTestId("dismiss-picker"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("idle")
    expect(mocks.createAccount).not.toHaveBeenCalled()

    // ...and "Get started" still re-opens it.
    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("introCreate")
    expect(mocks.createAccount).not.toHaveBeenCalled()
  })

  it("ignores a second Create account tap once creation is underway", async () => {
    render(<OnboardingScreen />)

    fireEvent.click(screen.getByTestId("lets-go"))
    // Two taps back-to-back: the first advances to creatingAccount, the second
    // is a no-op (handleCreateAccount only fires while phase === introCreate,
    // and the synchronous inFlightCreateRef fences a re-entrant startCreationFlow),
    // so exactly one passkey is minted.
    fireEvent.click(screen.getByTestId("create-account"))
    fireEvent.click(screen.getByTestId("create-account"))

    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())
    expect(mocks.createAccount).toHaveBeenCalledTimes(1)
  })

  it("never creates a passkey while saved accounts exist; dismissing the picker re-arms it", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("chooseAccount")
    expect(mocks.createAccount).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId("dismiss-picker"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("idle")

    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("chooseAccount")
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.registerOxideAccount).not.toHaveBeenCalled()
  })

  it("shake on the welcome screen with saved accounts starts a fresh passkey creation", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())
    expect(mocks.shakeOverride.handler).not.toBeNull()

    await act(async () => {
      mocks.shakeOverride.handler?.()
    })

    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())
    expect(mocks.createAccount).toHaveBeenCalledWith(
      false,
      "WEB_AUTHN",
      expect.any(Function),
      "@honk-goose",
      undefined,
      { mode: "platform", onSecurityKeyDetected: expect.any(Function) },
    )
    expect(mocks.registerOxideAccount).toHaveBeenCalledTimes(1)
    // Off the welcome screen the override is gone — shake resets again.
    expect(mocks.shakeOverride.handler).toBeNull()
  })

  it("shake-to-create on iOS 26.4+ dispatches a COMBINED create (same as the create flow)", async () => {
    const original = (Platform as { Version?: unknown }).Version
    ;(Platform as { Version?: unknown }).Version = "26.4"
    try {
      seedSavedAccounts()
      render(<OnboardingScreen />)
      await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

      await act(async () => {
        mocks.shakeOverride.handler?.()
      })

      await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())
      expect(mocks.createAccount).toHaveBeenCalledWith(
        false,
        "WEB_AUTHN",
        expect.any(Function),
        "@honk-goose",
        undefined,
        { mode: "combined", onSecurityKeyDetected: expect.any(Function) },
      )
    } finally {
      ;(Platform as { Version?: unknown }).Version = original
    }
  })

  it("shake-to-create also works while the account picker is open", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("chooseAccount")

    await act(async () => {
      mocks.shakeOverride.handler?.()
    })

    await waitFor(() => expect(screen.getByTestId("onboarding-tutorial")).toBeTruthy())
    expect(mocks.createAccount).toHaveBeenCalledTimes(1)
    expect(mocks.createAccount).toHaveBeenCalledWith(
      false,
      "WEB_AUTHN",
      expect.any(Function),
      "@honk-goose",
      undefined,
      { mode: "platform", onSecurityKeyDetected: expect.any(Function) },
    )
  })

  it("keeps the default shake-to-reset when no accounts are saved", async () => {
    render(<OnboardingScreen />)

    // Let the saved-accounts load effect settle; no override must appear.
    await act(async () => {})
    expect(mocks.shakeOverride.handler).toBeNull()
  })

  it("opens the manual-tag entry sheet from the picker", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("chooseAccount")

    fireEvent.click(screen.getByTestId("type-tag"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("typeTag")
    expect(mocks.createAccount).not.toHaveBeenCalled()
  })

  it("logs in when the manually-typed tag matches a saved account", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("type-tag"))
    fireEvent.change(screen.getByTestId("tag-input"), { target: { value: "honk-goose" } })
    fireEvent.click(screen.getByTestId("submit-tag"))

    await waitFor(() => expect(mocks.routerReplace).toHaveBeenCalledWith("/(tabs)"))
    expect(mocks.createAccount).toHaveBeenCalledWith(
      true,
      "WEB_AUTHN",
      expect.any(Function),
      "@honk-goose",
      "cred-1",
    )
    // The typed tag drives the "You're almost in @<tag>" progress label.
    expect(screen.getByTestId("welcome-login-usertag").textContent).toBe("honk-goose")
    expect(mocks.registerOxideAccount).not.toHaveBeenCalled()
  })

  it("shows No account found when the typed tag has no passkey on this device", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("type-tag"))
    fireEvent.change(screen.getByTestId("tag-input"), { target: { value: "stranger" } })
    fireEvent.click(screen.getByTestId("submit-tag"))

    await waitFor(() =>
      expect(screen.getByTestId("welcome-phase").textContent).toBe("noAccountFound"),
    )
    // Stubbed lookup: an unknown tag never reaches a passkey prompt.
    expect(mocks.createAccount).not.toHaveBeenCalled()

    // "Claim your tag" pivots to account creation, seeded with the typed tag.
    fireEvent.click(screen.getByTestId("claim-tag"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("introCreate")
    expect(screen.getByTestId("welcome-usertag").textContent).toBe("stranger")
  })

  it("ignores an empty typed tag and strips a leading @ before matching", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("type-tag"))

    // Whitespace-only input is a no-op: stays on the entry sheet, no login.
    fireEvent.change(screen.getByTestId("tag-input"), { target: { value: "   " } })
    fireEvent.click(screen.getByTestId("submit-tag"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("typeTag")
    expect(mocks.createAccount).not.toHaveBeenCalled()

    // A leading "@" is stripped, so "@honk-goose" still matches the saved account.
    fireEvent.change(screen.getByTestId("tag-input"), { target: { value: "@honk-goose" } })
    fireEvent.click(screen.getByTestId("submit-tag"))

    await waitFor(() => expect(mocks.routerReplace).toHaveBeenCalledWith("/(tabs)"))
    expect(mocks.createAccount).toHaveBeenCalledWith(
      true,
      "WEB_AUTHN",
      expect.any(Function),
      "@honk-goose",
      "cred-1",
    )
  })

  it("shows all passkeys from the manual-tag sheet (unconstrained login)", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("type-tag"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("typeTag")

    fireEvent.click(screen.getByTestId("show-all-passkeys"))

    await waitFor(() => expect(mocks.routerReplace).toHaveBeenCalledWith("/(tabs)"))
    // No credentialId: the iOS sheet lists every passkey for the app.
    expect(mocks.createAccount).toHaveBeenCalledWith(true, "WEB_AUTHN", expect.any(Function))
  })

  it("dismisses the manual-tag and no-account sheets back to the welcome screen", async () => {
    seedSavedAccounts()

    render(<OnboardingScreen />)
    await waitFor(() => expect(screen.getByTestId("account-honk-goose")).toBeTruthy())

    // typeTag -> dismiss -> idle
    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("type-tag"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("typeTag")
    fireEvent.click(screen.getByTestId("dismiss-picker"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("idle")

    // noAccountFound -> dismiss -> idle
    fireEvent.click(screen.getByTestId("lets-go"))
    fireEvent.click(screen.getByTestId("type-tag"))
    fireEvent.change(screen.getByTestId("tag-input"), { target: { value: "stranger" } })
    fireEvent.click(screen.getByTestId("submit-tag"))
    await waitFor(() =>
      expect(screen.getByTestId("welcome-phase").textContent).toBe("noAccountFound"),
    )
    fireEvent.click(screen.getByTestId("dismiss-picker"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("idle")
    expect(mocks.createAccount).not.toHaveBeenCalled()
  })

  it("waitlist: Log in opens the manual-tag sheet directly (no picker)", async () => {
    render(<OnboardingScreen />)
    await act(async () => {})

    fireEvent.click(screen.getByTestId("log-in"))
    expect(screen.getByTestId("welcome-phase").textContent).toBe("typeTag")
    expect(mocks.createAccount).not.toHaveBeenCalled()
  })

  it("waitlist: Join waitlist opens the external waitlist URL", async () => {
    render(<OnboardingScreen />)
    await act(async () => {})

    fireEvent.click(screen.getByTestId("join-waitlist"))
    expect(mocks.openURL).toHaveBeenCalledWith(mocks.waitlistUrl)
  })
})
