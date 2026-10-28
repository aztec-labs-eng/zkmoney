import { expect, it } from "vitest"
import { ONBOARDING_EVENT_PROPS } from "../../../backend/zkmoney-api/src/routes/events"
import { ATTRIBUTED_EVENTS } from "../../src/lib/analytics"
import { CHANNELS, TRAFFIC_SOURCES } from "../../src/lib/trafficSource"

// The API drops a prop value it does not list, so a new channel or source must land there too.
it("every attributed event's channel and source survive the API's projection", () => {
  for (const event of ATTRIBUTED_EVENTS) {
    const spec = ONBOARDING_EVENT_PROPS.get(event) ?? {}
    for (const [key, values] of [
      ["channel", CHANNELS],
      ["source", TRAFFIC_SOURCES],
    ] as const) {
      const kept = spec[key]?.kind === "enum" ? [...spec[key].values] : []
      expect(kept, `${event}.${key}`).toEqual(expect.arrayContaining([...values]))
    }
  }
})
