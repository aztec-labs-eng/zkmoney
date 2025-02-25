import { PXE } from "@aztec/circuit-types"
import { createPXEClient } from "@aztec/aztec.js"
import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import { getDefaultPXEURL } from "src/utils"
import { assert } from "ts-essentials"
import { NetworkStorage } from "src/backend"

interface PXEContextProps {
  pxe: PXE | null
  pxeURL: string
  changePXEURL: (url: string) => void
}

const PXEContext = createContext<PXEContextProps | undefined>(undefined)

const key = "obsidion_pxe_url"

export const PXEProvider = ({ children }: { children: ReactNode }) => {
  // const { pxe, pxeURL, changePXEURL } = usePXE()
  const [pxeURL, setPXEURL] = useState<string>(() => {
    // Initialize pxeURL from localStorage if available
    return localStorage.getItem(key) || getDefaultPXEURL()
  })
  const [pxe, setPXE] = useState<PXE | null>(null)

  useEffect(() => {
    if (!pxe) return
    const getPXEInfo = async () => {
      const pxeInfo = await pxe.getPXEInfo()
      console.log("pxe.getPXEInfo(): ", pxeURL, pxeInfo)
    }
    getPXEInfo()
  }, [pxe])

  useEffect(() => {
    if (pxeURL) {
      // Save pxeURL to localStorage
      localStorage.setItem(key, pxeURL)
      // Instantiate pxe with the new pxeURL
      const client = createPXEClient(pxeURL)
      setPXE(client)
    } else {
      // If pxeURL is null, remove it from localStorage and reset pxe
      localStorage.removeItem(key)
      setPXE(null)
    }
  }, [pxeURL])

  const changePXEURL = (url: string) => {
    setPXEURL(url)

    const normalizedUrl = url.replace(/\/$/, "")
    if (normalizedUrl === "https://pxe.obsidion.xyz") {
      NetworkStorage.setNetwork("remote_sandbox")
    } else {
      NetworkStorage.setNetwork("local_sandbox")
    }
  }

  return (
    <PXEContext.Provider
      value={{
        pxe,
        pxeURL,
        changePXEURL,
      }}
    >
      {children}
    </PXEContext.Provider>
  )
}

export const usePXEContext = () => {
  const context = useContext(PXEContext)
  assert(context, "usePXEContext must be used within a PXEProvider")
  return context
}
