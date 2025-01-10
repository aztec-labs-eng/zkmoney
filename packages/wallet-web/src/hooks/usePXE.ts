import { useEffect, useState } from "react"
import { createPXEClient, PXE } from "@aztec/aztec.js"
import { getDefaultPXEURL } from "src/utils"

// TODO: when pxe changed, many updates/reset are needed probably around local storage
export function usePXE() {
  const [pxeURL, setPXEURL] = useState<string>(() => {
    // Initialize pxeURL from localStorage if available
    return localStorage.getItem("pxeURL") || getDefaultPXEURL()
  })

  console.log("pxeURL", pxeURL)
  const [pxe, setPXE] = useState<PXE | null>(null)

  console.log(
    "pxe: ",
    (async () => {
      const _pxe = await pxe?.getPXEInfo()
      console.log("pxe: ", _pxe)
    })(),
  )

  useEffect(() => {
    if (pxeURL) {
      // Save pxeURL to localStorage
      localStorage.setItem("pxeURL", pxeURL)
      // Instantiate pxe with the new pxeURL
      const client = createPXEClient(pxeURL)
      setPXE(client)
    } else {
      // If pxeURL is null, remove it from localStorage and reset pxe
      localStorage.removeItem("pxeURL")
      setPXE(null)
    }
  }, [pxeURL])

  const changePXEURL = (url: string) => {
    setPXEURL(url)
  }

  return { pxe, pxeURL, changePXEURL }
}
