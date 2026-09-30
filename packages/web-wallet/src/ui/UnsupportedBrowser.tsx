import { useState } from "react"

export function UnsupportedBrowser({ missing }: { missing: string[] }) {
  useState(() => history.replaceState(history.state, "", location.pathname + location.search))
  return (
    <div role="alert" style={{ padding: 24 }}>
      <h1>Browser not supported</h1>
      <p>
        This browser is too old to run zk.money. Update your browser to its latest version. On an
        iPhone or iPad, update iOS to 17.4 or later.
      </p>
      <p>Missing: {missing.join(", ")}</p>
    </div>
  )
}
