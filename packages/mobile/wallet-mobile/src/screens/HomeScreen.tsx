import React, { useEffect } from "react"
import { useNavigation } from "@react-navigation/native"
import { HomeEmptyView } from "../components/HomeScreen"
import { useAccountContext } from "@obsidion/front-core"

export function HomeScreen() {
  const navigation = useNavigation()
  const { accountExists, obsidionAccount } = useAccountContext()

  // Automatically navigate to Account tab when account is created
  useEffect(() => {
    if (accountExists && obsidionAccount) {
      // @ts-ignore - navigation types
      navigation.navigate("Account")
    }
  }, [accountExists, obsidionAccount, navigation])

  // Show the empty view with account creation button
  return <HomeEmptyView />
}
