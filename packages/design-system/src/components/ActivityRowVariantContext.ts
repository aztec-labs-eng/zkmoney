import { createContext, useContext } from "react"

export type ActivityListRowVariant = "card" | "compact" | "split"

export const ActivityRowVariantContext = createContext<ActivityListRowVariant>("card")
export const useActivityRowVariant = () => useContext(ActivityRowVariantContext)
