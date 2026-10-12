import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  choose: vi.fn(async () => {}),
  status: "",
  invite: { credited: false } as { code?: string; credited: boolean },
  sign: vi.fn(async () => "0x5151"),
  claimPastUser: vi.fn(async () => {}),
  AlreadyUsed: class extends Error {},
  fire: vi.fn(),
  remember: vi.fn(),
}))
vi.mock("../src/lib/analytics", () => ({ fireOnboardingEvent: h.fire }))
vi.mock("../src/features/onboarding/registrationFunnel", () => ({
  rememberRegistrationRoute: h.remember,
}))
const [account, wallet] = [{ getAddress: () => "0xaztec" }, {}]
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}))
vi.mock("../src/features/invite/useInvite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/invite/useInvite")>()),
  useInvite: () => h.invite,
}))
vi.mock("../src/features/onboarding/chooseOwnName", () => ({ chooseOwnName: h.choose }))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({ account: `0x3f${"00".repeat(17)}a91c`, connect: vi.fn() }),
  isWalletRejection: () => false,
}))
vi.mock("../src/features/onboarding/pastUserProver", () => ({
  signPastUserMessage: h.sign,
  NotPastUserError: class extends Error {},
}))
vi.mock("../src/features/onboarding/pastUserClaim", () => ({
  claimPastUser: h.claimPastUser,
  grantPastUser: vi.fn(),
  PastUserAlreadyUsedError: h.AlreadyUsed,
  PastUserNameTakenError: class extends Error {},
}))
vi.mock("../src/features/onboarding/nameAvailability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/nameAvailability")>()),
  useNameAvailability: (_typed: string, enabled: boolean) => ({
    status: enabled ? h.status : "unknown",
    checking: false,
  }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: account }),
  useAztecContext: () => ({ obsidionWallet: wallet }),
}))
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  PrimaryGradientButton: (p: { title: string; onClick?: () => void; isDisabled?: boolean }) => (
    <button type="button" disabled={p.isDisabled} onClick={p.onClick}>
      {p.title}
    </button>
  ),
}))

const { ChooseNameSheet } = await import("../src/features/onboarding/ChooseNameSheet")

describe("ChooseNameSheet", () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()
  const text = () => document.body.textContent
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === label)!
  const pay = () => button("Add $5 to my deposit")

  const open = async (path = "/deposit") => {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <ChooseNameSheet tag="brave-otter-42" onClose={onClose} />
        </MemoryRouter>,
      ),
    )
    expect(pay().disabled).toBe(true)
    await act(async () => {
      const input = document.querySelector<HTMLInputElement>("input[aria-label='Your name']")!
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setValue.call(input, "river")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    h.status = "available"
    h.invite = { credited: false }
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("pays for an available name and returns Home", async () => {
    await open("/settings")
    expect(text()).toContain("@river is available")
    expect(text()).toContain("Invite a friendFree")
    expect(text()).toContain("Used zk.money beforeFree")
    expect(text()).toContain("Pay$5")
    await act(async () => pay().click())
    expect(h.choose).toHaveBeenCalledWith("river", account, wallet, false)
    expect(onClose).toHaveBeenCalledOnce()
    expect(h.navigate).toHaveBeenCalledWith("/")
    expect(h.fire.mock.calls).toEqual([
      ["name_sheet_opened", { screen: "settings" }],
      ["onboarding_handle_checked", { status: "available" }],
      ["name_route_chosen", { route: "pay" }],
    ])
    expect(h.remember).toHaveBeenCalledWith("river", "paid")
  })

  it("shows the refusal for a held name, and Keep closes with the drawn tag", async () => {
    h.status = "reserved"
    await open()
    expect(text()).toContain("@river is being claimed by someone else.")
    expect(pay().disabled).toBe(true)
    expect(h.fire).toHaveBeenCalledWith("onboarding_handle_checked", { status: "taken" })
    await act(async () => button("Keep @brave-otter-42").click())
    expect(onClose).toHaveBeenCalledOnce()
    expect(h.choose).not.toHaveBeenCalled()
  })

  it("says why a claim failed and stays open", async () => {
    h.choose.mockRejectedValueOnce(new Error("The name was taken."))
    await open()
    await act(async () => pay().click())
    expect(text()).toContain("The name was taken.")
    expect(onClose).not.toHaveBeenCalled()
    expect(h.fire).not.toHaveBeenCalledWith("name_route_chosen", expect.anything())
    expect(h.remember).not.toHaveBeenCalled()
  })

  const pickInvite = () =>
    act(async () => document.querySelector<HTMLButtonElement>("[role='radio']")!.click())

  it("has no invite link until the code arrives", async () => {
    await open()
    await pickInvite()
    expect(text()).toContain("Creating your link…")
    expect(button("Copy invite link").disabled).toBe(true)
  })

  it("copies the pending invite link, and deposits now on the drawn tag", async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    h.invite = { code: "k7q2m9x", credited: false }
    await open("/settings")
    await pickInvite()
    expect(text()).toContain("Your invite linkinvite.zk.money/k7q2m9x")
    expect(text()).toContain("Free when a friend makes their first deposit")
    await act(async () => button("Copy invite link").click())
    expect(writeText).toHaveBeenCalledWith("https://invite.zk.money/k7q2m9x")
    writeText.mockClear()
    await act(async () =>
      [...document.querySelectorAll("button")]
        .find((b) => b.textContent?.startsWith("Your invite link"))!
        .click(),
    )
    expect(writeText).toHaveBeenCalledWith("https://invite.zk.money/k7q2m9x")
    expect(text()).toContain("Copied")
    await act(async () => button("Deposit now as @brave-otter-42").click())
    expect(onClose).toHaveBeenCalledOnce()
    expect(h.navigate).toHaveBeenCalledWith("/deposit")
    expect(h.choose).not.toHaveBeenCalled()
  })

  it("claims the name for free once a friend has deposited", async () => {
    h.invite = { code: "k7q2m9x", credited: true }
    await open()
    await pickInvite()
    expect(text()).toContain("A friend you invited made their first deposit")
    await act(async () => button("Claim @river for free").click())
    expect(h.choose).toHaveBeenCalledWith("river", account, wallet, true)
    expect(onClose).toHaveBeenCalledOnce()
  })

  const pickPastUser = async () => {
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>("[role='radio']")]
        .find((r) => r.textContent?.startsWith("Used zk.money before"))!
        .click(),
    )
    expect(h.sign).not.toHaveBeenCalled()
    await act(async () =>
      [...document.querySelectorAll("button")]
        .find((b) => b.textContent?.startsWith("Use 0x3f00"))!
        .click(),
    )
  }

  it("confirms a past user in three steps, then claims the name for free", async () => {
    await open()
    await pickPastUser()
    expect(h.sign).toHaveBeenCalledWith(`0x3f${"00".repeat(17)}a91c`)
    expect(h.claimPastUser).toHaveBeenCalledWith(account, "0x5151")
    expect(text()).toContain("Wallet connected0x3f00…a91cMessage signedPast user confirmed")
    await act(async () => button("Claim @river for free").click())
    expect(h.choose).toHaveBeenCalledWith("river", account, wallet, true)
    expect(h.fire).toHaveBeenCalledWith("name_route_chosen", { route: "past_user" })
    expect(h.remember).toHaveBeenCalledWith("river", "past_user")
  })

  it("remembers a finished check after the sheet is closed", async () => {
    await open()
    await pickPastUser()
    await act(async () => root.unmount())
    root = createRoot(container)
    h.sign.mockClear()
    await open()
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>("[role='radio']")]
        .find((r) => r.textContent?.startsWith("Used zk.money before"))!
        .click(),
    )
    expect(h.sign).not.toHaveBeenCalled()
    expect(text()).toContain("Wallet connected0x3f00…a91cMessage signedPast user confirmed")
    expect(button("Claim @river for free").disabled).toBe(false)
  })

  it("offers Try again beside the step that failed", async () => {
    h.sign.mockRejectedValueOnce(new Error("rejected"))
    await open()
    await pickPastUser()
    expect(button("Try again").parentElement!.textContent).toMatch(/^Sign the message/)
  })

  it("keeps the free claim closed when the old address was already used", async () => {
    h.claimPastUser.mockRejectedValueOnce(new h.AlreadyUsed())
    await open()
    await pickPastUser()
    expect(text()).toContain("This address was already used")
    expect(button("Try again").parentElement!.textContent).toMatch(/^Checking privately/)
    expect(button("Claim @river for free").disabled).toBe(true)
  })
})
