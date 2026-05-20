// @vitest-environment jsdom

import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

const mocks = vi.hoisted(() => {
  const ensGatewayUrl = "https://ens-gateway.test"
  const l2Address = "0x" + "11".repeat(32)
  const xmtpAddress = "0x" + "22".repeat(20)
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
  const prepareXmtpIdentity = vi.fn(async () => ({
    status: "ready" as const,
    identity: { xmtpAddress },
  }))
  const recordCurrentWalletIdentityTag = vi.fn(async () => undefined)
  const signTagRegistration = vi.fn(async () => ({
    signature: "0xsignature",
    taggingPubKey: "0xtagging-public-key",
  }))
  const computeRegisterMessage = vi.fn(() => new Uint8Array([1, 2, 3]))
  const generateTagAssertion = vi.fn(async () => ({
    attestAssertion: "attestation",
    attestKeyId: "key-id",
  }))
  const attestForAccount = vi.fn(async () => undefined)
  const generate = vi.fn()
  const lookupResults = new Map<string, boolean>()
  const fetchCalls: Array<{ url: string; body?: Record<string, unknown> }> = []
  return {
    ensGatewayUrl,
    l2Address,
    xmtpAddress,
    rollupAddress,
    fakeSecret,
    account,
    accountState,
    createAccount,
    getSecretKey,
    routerReplace,
    prepareXmtpIdentity,
    recordCurrentWalletIdentityTag,
    signTagRegistration,
    computeRegisterMessage,
    generateTagAssertion,
    attestForAccount,
    generate,
    lookupResults,
    fetchCalls,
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
  }
})

vi.mock("expo-router", () => ({
  useRouter: () => ({ replace: mocks.routerReplace }),
}))

vi.mock("@obsidion/front-core", async () => {
  const actual = await vi.importActual<typeof import("../shims/frontCore")>("@obsidion/front-core")
  return {
    ...actual,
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

vi.mock("../../modules/native-ui", async () => {
  const React = await import("react")
  return {
    NativeOnboardingView: (props: Record<string, any>) => {
      if (props.step === "splash") {
        return (
          <div data-testid="onboarding-splash">
            <button data-testid="splash-next" onClick={props.onNext}>
              next
            </button>
          </div>
        )
      }

      return (
        <div data-testid="onboarding-claim-tag">
          <button
            data-testid="claim-manual-tag"
            onClick={() => props.onClaimTag({ nativeEvent: { tag: "manual-tag" } })}
          >
            claim manual
          </button>
          <button data-testid="claim-generated-tag" onClick={props.onMaybeLater}>
            maybe later
          </button>
          {props.tagError ? <span data-testid="tag-error">{props.tagError}</span> : null}
        </div>
      )
    },
    NativeOnboardingV2VerifyView: (props: Record<string, any>) => (
      <div data-testid="onboarding-verify">
        <button data-testid="use-passkey" onClick={props.onUsePasskey}>
          use passkey
        </button>
      </div>
    ),
    NativeOnboardingV2WelcomeView: (props: Record<string, any>) => (
      <div data-testid="onboarding-welcome">
        <span data-testid="welcome-handle">{props.handle}</span>
        <button data-testid="continue" onClick={props.onContinue}>
          continue
        </button>
      </div>
    ),
  }
})

vi.mock("../../src/config", () => ({
  ENS_GATEWAY_URL: mocks.ensGatewayUrl,
  IS_SIMULATOR: true,
}))

vi.mock("../../src/platform/TagAttestService", () => ({
  TagAttestService: class {
    attestForAccount = mocks.attestForAccount
    generateTagAssertion = mocks.generateTagAssertion
  },
}))

vi.mock("../../src/backend/xmtp/XmtpIdentityService", () => ({
  XmtpIdentityService: class {
    prepareXmtpIdentity = mocks.prepareXmtpIdentity
  },
}))

vi.mock("../../src/profile/currentWalletIdentity", () => ({
  recordCurrentWalletIdentityTag: mocks.recordCurrentWalletIdentityTag,
}))

vi.mock("../../src/utils/tagAuth", () => ({
  signTagRegistration: mocks.signTagRegistration,
  computeRegisterMessage: mocks.computeRegisterMessage,
}))

vi.mock("@/utils/stealthAuth", () => ({
  computeRegistrationMessageHash: vi.fn(() => new Uint8Array([4, 5, 6])),
  signWithSecp256k1: vi.fn(() => "0xstealth-signature"),
}))

vi.mock("@obsidion/l1-bridge/stealth", () => ({
  RECOVER_ETH_ASSET: "0x0000000000000000000000000000000000000000",
  deriveResolverKeys: vi.fn(() => ({
    resolverPrivateKey: "0xspending-private-key",
    resolverPublicKey: "0xspending-public-key",
    resolverPrivateKey: "0xviewing-private-key",
  })),
  deriveBaseRecoveryKeys: vi.fn(() => ({
    baseRecoveryPublicKey: "0xrefund-base-public-key",
  })),
  extractResolverKeyNode: vi.fn(() => ({
    privateExtendedKey: "xpriv-viewing-key",
  })),
}))

vi.mock("random-words", () => ({
  generate: mocks.generate,
}))

vi.mock("../../src/utils/resetApp", () => ({
  resetApp: vi.fn(),
}))

import OnboardingScreen from "../../app/onboarding"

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

      if (url.endsWith("/register-tag")) {
        return jsonResponse({ tag: parsedBody?.tag }, 201)
      }

      return jsonResponse({ error: `unexpected URL: ${url}` }, 500)
    }),
  )
}

async function renderAtClaimTag() {
  render(<OnboardingScreen />)
  fireEvent.click(screen.getByTestId("splash-next"))
  await waitFor(() => expect(screen.getByTestId("onboarding-verify")).toBeTruthy())

  fireEvent.click(screen.getByTestId("use-passkey"))
  await waitFor(() => expect(screen.getByTestId("onboarding-claim-tag")).toBeTruthy())
}

function registerCalls() {
  return mocks.fetchCalls.filter((call) => call.url === `${mocks.ensGatewayUrl}/register-tag`)
}

describe("OnboardingScreen tag registration", () => {
  beforeEach(() => {
    mocks.accountState.obsidionAccount = undefined
    mocks.lookupResults.clear()
    mocks.fetchCalls.length = 0
    mocks.generate.mockReset()
    vi.clearAllMocks()
    mockEnsGatewayFetch()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("walks splash → verify → manual tag claim and registers xmtpAddress with ens-gateway", async () => {
    await renderAtClaimTag()

    fireEvent.click(screen.getByTestId("claim-manual-tag"))

    await waitFor(() => expect(screen.getByTestId("onboarding-welcome")).toBeTruthy())
    expect(screen.getByTestId("welcome-handle").textContent).toBe("manual-tag")

    expect(mocks.createAccount).toHaveBeenCalledWith(
      false,
      "WEB_AUTHN",
      expect.any(Function),
      "Mobile Account",
    )
    expect(mocks.prepareXmtpIdentity).toHaveBeenCalledWith(mocks.fakeSecret)
    expect(mocks.signTagRegistration).toHaveBeenCalledWith(
      mocks.fakeSecret,
      "manual-tag",
      mocks.l2Address,
      mocks.xmtpAddress,
    )
    expect(mocks.computeRegisterMessage).toHaveBeenCalledWith(
      "manual-tag",
      mocks.l2Address,
      "0xtagging-public-key",
      mocks.xmtpAddress,
    )

    expect(mocks.fetchCalls.map((call) => call.url)).toContain(
      `${mocks.ensGatewayUrl}/lookup/manual-tag`,
    )
    const [register] = registerCalls()
    expect(register?.body).toMatchObject({
      tag: "manual-tag",
      l2Address: mocks.l2Address,
      taggingPublicKey: "0xtagging-public-key",
      rollupId: mocks.rollupAddress,
      signature: "0xsignature",
      xmtpAddress: mocks.xmtpAddress,
      attestAssertion: "attestation",
      keyId: "key-id",
      resolverPublicKey: "0xspending-public-key",
      resolverKeyNodeXpriv: "xpriv-viewing-key",
      baseRecoveryPublicKey: "0xrefund-base-public-key",
      stealthSignature: "0xstealth-signature",
    })
    expect(register?.body).not.toHaveProperty("xmtpInboxId")
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      tag: "manual-tag",
    })
  })

  it("auto-generates until an available tag, then registers that tag with ens-gateway", async () => {
    mocks.generate
      .mockReturnValueOnce(["used", "tag"])
      .mockReturnValueOnce(["fresh", "tag"])
    mocks.lookupResults.set("used-tag", true)
    mocks.lookupResults.set("fresh-tag", false)

    await renderAtClaimTag()

    fireEvent.click(screen.getByTestId("claim-generated-tag"))

    await waitFor(() => expect(screen.getByTestId("onboarding-welcome")).toBeTruthy())
    expect(screen.getByTestId("welcome-handle").textContent).toBe("fresh-tag")

    expect(mocks.fetchCalls.map((call) => call.url)).toContain(
      `${mocks.ensGatewayUrl}/lookup/used-tag`,
    )
    expect(mocks.fetchCalls.map((call) => call.url)).toContain(
      `${mocks.ensGatewayUrl}/lookup/fresh-tag`,
    )
    expect(mocks.prepareXmtpIdentity).toHaveBeenCalledTimes(1)
    expect(mocks.prepareXmtpIdentity).toHaveBeenCalledWith(mocks.fakeSecret)

    const [register] = registerCalls()
    expect(register?.body).toMatchObject({
      tag: "fresh-tag",
      l2Address: mocks.l2Address,
      taggingPublicKey: "0xtagging-public-key",
      rollupId: mocks.rollupAddress,
      signature: "0xsignature",
      xmtpAddress: mocks.xmtpAddress,
    })
    expect(register?.body).not.toHaveProperty("xmtpInboxId")
    expect(mocks.recordCurrentWalletIdentityTag).toHaveBeenCalledWith({
      l2Address: mocks.l2Address,
      tag: "fresh-tag",
    })
  })
})
