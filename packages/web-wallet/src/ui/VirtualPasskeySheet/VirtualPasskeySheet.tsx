import { useRef, useState } from "react"
import { useStore } from "@obsidion/front-core"
import type { PasskeyHint } from "@obsidion/passkey-web"
import { fmt } from "../../lib/fmt"
import { useDomLayoutEffect } from "../useDomEffect"
import type {
  VirtualPasskey,
  VirtualPasskeyPrompt,
  VirtualProvider,
} from "../../platform/auth/virtualPasskey"
import copy from "./VirtualPasskeySheet.copy"
import styles from "./VirtualPasskeySheet.module.css"

const PROVIDERS: readonly VirtualProvider[] = ["gpm", "icloud", "unnamed"]

/** Stands in for the browser's passkey sheet while the virtual passkey holds a request. */
export function VirtualPasskeySheet({ virtualPasskey }: { virtualPasskey: VirtualPasskey }) {
  const prompt = useStore(virtualPasskey.prompt)
  return prompt ? <Sheet key={prompt.id} prompt={prompt} virtualPasskey={virtualPasskey} /> : null
}

function Sheet({
  prompt,
  virtualPasskey,
}: {
  prompt: VirtualPasskeyPrompt
  virtualPasskey: VirtualPasskey
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const proceed = useRef<HTMLButtonElement>(null)
  const choices = prompt.kind === "get" ? prompt.choices : []
  const [credentialId, setCredentialId] = useState(choices[0]?.credentialId)
  const chosen = choices.find((c) => c.credentialId === credentialId)
  const [route, setRoute] = useState<PasskeyHint | undefined>(
    prompt.kind === "create" ? prompt.route : chosen?.route,
  )
  const [provider, setProvider] = useState(prompt.kind === "create" ? prompt.provider : undefined)
  const routes = prompt.kind === "create" ? prompt.routes : chosen?.routes ?? []
  // Modal, so it sits over any sheet the wallet has open, as the browser's own does. Closing it on
  // the way out hands focus back to what had it.
  useDomLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    proceed.current?.focus()
    return () => node?.close()
  }, [])

  const title =
    prompt.kind === "create" ? copy.createTitle : choices.length ? copy.getTitle : copy.noneTitle
  return (
    <dialog
      ref={dialog}
      className={styles.sheet}
      aria-labelledby="virtual-passkey-title"
      data-testid="virtual-passkey-sheet"
      data-kind={prompt.kind}
      onCancel={(event) => {
        event.preventDefault()
        virtualPasskey.cancel()
      }}
    >
      <span className={styles.badge}>{copy.badge}</span>
      <h2 id="virtual-passkey-title" className={styles.title}>
        {fmt(title, { rpId: prompt.rpId })}
      </h2>
      {prompt.kind === "create" && <p className={styles.account}>{prompt.userName}</p>}
      {prompt.kind === "get" && !choices.length && <p className={styles.body}>{copy.none}</p>}
      {choices.length > 0 && (
        <fieldset className={styles.group}>
          <legend>{copy.passkey}</legend>
          {choices.map((choice) => (
            <label key={choice.credentialId} className={styles.option}>
              <input
                type="radio"
                name="virtual-passkey-credential"
                value={choice.credentialId}
                checked={choice.credentialId === credentialId}
                onChange={() => {
                  setCredentialId(choice.credentialId)
                  setRoute(choice.route)
                }}
              />
              {choice.userName}
            </label>
          ))}
        </fieldset>
      )}
      {routes.length > 0 && (
        <fieldset className={styles.group}>
          <legend>{prompt.kind === "create" ? copy.createRoute : copy.getRoute}</legend>
          {routes.map((option) => (
            <label key={option} className={styles.option}>
              <input
                type="radio"
                name="virtual-passkey-route"
                value={option}
                checked={option === route}
                onChange={() => setRoute(option)}
              />
              {copy.routes[option]}
            </label>
          ))}
        </fieldset>
      )}
      {prompt.kind === "create" && route === "client-device" && (
        <fieldset className={styles.group}>
          <legend>{copy.provider}</legend>
          {PROVIDERS.map((option) => (
            <label key={option} className={styles.option}>
              <input
                type="radio"
                name="virtual-passkey-provider"
                value={option}
                checked={option === provider}
                onChange={() => setProvider(option)}
              />
              {copy.providers[option]}
            </label>
          ))}
        </fieldset>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.secondary}
          data-testid="virtual-passkey-cancel"
          onClick={() => virtualPasskey.cancel()}
        >
          {copy.cancel}
        </button>
        {route && (prompt.kind === "create" || chosen) && (
          <button
            ref={proceed}
            type="button"
            className={styles.primary}
            data-testid="virtual-passkey-continue"
            onClick={() => virtualPasskey.approve({ route, credentialId, provider })}
          >
            {copy.continue}
          </button>
        )}
      </div>
      <p className={styles.note}>{copy.note}</p>
    </dialog>
  )
}
