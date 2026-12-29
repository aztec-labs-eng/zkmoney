import { expect, it } from "vitest"
import { projectOnboardingEvent } from "../../src/routes/events.js"

const details = {
  utm_medium: "paid",
  utm_campaign: "welcome-back-dec26",
  utm_content: "ad-video-a",
  referring_domain: "reddit.com",
}

it.each([
  "landing_viewed",
  "onboarding_started",
  "onboarding_create_attempted",
  "onboarding_account_created",
  "wallet_entered",
  "login_opened",
  "login_succeeded",
  "login_failed",
])("stores only approved acquisition values on %s", (event) => {
  const project = (props: Record<string, unknown>) =>
    projectOnboardingEvent({ event, platform: "web-signup", props }).payload
  expect(project(details)).toEqual(details)
  expect(
    project({
      utm_medium: "user@example.com",
      utm_campaign: "0x" + "ab".repeat(20),
      utm_content: "some-handle",
      referring_domain: "https://www.reddit.com/r/private",
      channel: "site",
      source: "reddit",
    }),
  ).toEqual({ channel: "site", source: "reddit" })
})

it("does not store landing details on unrelated signup events", () => {
  expect(projectOnboardingEvent({ event: "wallet_opened", props: details }).payload).toEqual({})
})
