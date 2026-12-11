import { trafficSource } from "../metrics"
import { mountJoinForm } from "./form"
import { join, joinUrl } from "./join"

const source = trafficSource(location.href, document.referrer)

mountJoinForm({
  form: document.querySelector<HTMLFormElement>("[data-join]")!,
  joined: document.querySelector<HTMLElement>("[data-joined]")!,
  closing: document.querySelector<HTMLElement>("[data-join-closing]")!,
  submit: (email, website) => join(joinUrl(location.hostname), { email, source, website }, fetch),
})
