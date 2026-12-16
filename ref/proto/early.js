const LIST_ENDPOINT = ""

const $ = (id) => document.getElementById(id)
const form = $("join")
const joined = $("joined")
const options = [...form.querySelectorAll(".e-option")]
const picksField = form.querySelector(".e-picks")
const emailField = form.querySelector('[data-kind="email"]')
const email = emailField.querySelector("input")
const emailError = emailField.querySelector(".e-error")
const button = form.querySelector('button[type="submit"]')
const region = form.elements.region
const params = new URLSearchParams(location.search)
const source = params.get("from") || "direct"
const FOLLOW = { mobile: "phone", card: "region", features: "crypto" }
const LABEL = { mobile: "Mobile app", card: "zk.money Card", features: "New features" }
const smooth = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"

const sync = (option) => {
  const on = option.querySelector('input[name="pick"]').checked
  option.classList.toggle("is-on", on)
  option.querySelector(".e-follow").inert = !on
  if (!on) option.querySelector(".e-follow .e-field").classList.remove("is-invalid")
}

for (const pick of (params.get("for") || "").split(",")) {
  const box = form.querySelector(`input[name="pick"][value="${CSS.escape(pick)}"]`)
  if (box) box.checked = true
}
options.forEach(sync)
region.classList.toggle("is-empty", !region.value)

form.addEventListener("change", (e) => {
  if (e.target.name === "pick") sync(e.target.closest(".e-option"))
  if (e.target === region) region.classList.toggle("is-empty", !region.value)
  e.target.closest(".e-field")?.classList.remove("is-invalid")
})
email.addEventListener("input", () => emailField.classList.remove("is-invalid"))

const showEmailError = (text) => {
  emailError.textContent = text
  emailField.classList.add("is-invalid")
}

form.addEventListener("submit", async (e) => {
  e.preventDefault()
  const picks = options.filter((o) => o.classList.contains("is-on")).map((o) => o.dataset.pick)
  const invalid = []
  if (!picks.length) invalid.push(picksField)
  for (const pick of picks) {
    if (!form.elements[FOLLOW[pick]].value) invalid.push(options.find((o) => o.dataset.pick === pick).querySelector(".e-follow .e-field"))
  }
  const address = email.value.trim()
  emailError.textContent = "Enter an email address, like you@example.com"
  if (!address || !email.checkValidity()) invalid.push(emailField)
  form.querySelectorAll(".e-field").forEach((f) => f.classList.toggle("is-invalid", invalid.includes(f)))
  if (invalid.length) {
    invalid[0].scrollIntoView({ behavior: smooth, block: "center" })
    invalid[0].querySelector("input, select")?.focus({ preventScroll: true })
    return
  }
  const answers = Object.fromEntries(picks.map((pick) => [FOLLOW[pick], form.elements[FOLLOW[pick]].value]))
  if (LIST_ENDPOINT) {
    button.disabled = true
    try {
      const r = await fetch(LIST_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: address, picks, ...answers, source }),
      })
      if (!r.ok) throw new Error(String(r.status))
    } catch {
      showEmailError("We couldn’t add you to the list. Try again.")
      return
    } finally {
      button.disabled = false
    }
  }
  const icons = $("e-pick-icons").content
  $("e-email").textContent = address
  $("e-list").replaceChildren(
    ...picks.map((pick) => {
      const li = document.createElement("li")
      const tile = document.createElement("span")
      tile.className = "e-tile"
      tile.append(icons.querySelector(`[data-pick="${pick}"] svg`).cloneNode(true))
      const name = document.createElement("strong")
      name.textContent = LABEL[pick]
      const detail = document.createElement("span")
      detail.textContent = answers[FOLLOW[pick]]
      li.append(tile, name, detail)
      return li
    }),
  )
  form.hidden = true
  joined.hidden = false
  const card = joined.closest(".e-card")
  if (card.getBoundingClientRect().top < 0) card.scrollIntoView({ behavior: smooth, block: "start" })
  joined.querySelector("h2").focus({ preventScroll: true })
})

$("e-edit").addEventListener("click", () => {
  joined.hidden = true
  form.hidden = false
  email.focus()
})
