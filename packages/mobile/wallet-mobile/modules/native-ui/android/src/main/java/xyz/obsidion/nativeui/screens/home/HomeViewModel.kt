package xyz.obsidion.nativeui.screens.home

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import xyz.obsidion.nativeui.components.HomeTransaction

/**
 * Compose state holder mirroring the `HomeViewModel: ObservableObject` in
 * ios/Bridge/Home/NativeHomeExpoView.swift. Props are pushed from React via
 * the Expo Module Prop closures.
 */
class HomeViewModel {
    var userName by mutableStateOf("")
    var userHandle by mutableStateOf("")
    var balanceAmount by mutableStateOf("$0.00")
    var userHasFunded by mutableStateOf(false)
    var hasUnviewedStory by mutableStateOf(false)
    var hasUnreadNotifications by mutableStateOf(false)
    var showInviteCard by mutableStateOf(true)
    var balanceError by mutableStateOf<String?>(null)
    var transactions by mutableStateOf<List<HomeTransaction>>(emptyList())
    var pendingTransactions by mutableStateOf<List<HomeTransaction>>(emptyList())

    /**
     * Driven by the RN side via the `isRefreshing` prop. Gates the
     * pull-to-refresh re-fire and drives the balance shimmer (the iOS
     * closure-provider indirection isn't needed — Compose recomposition
     * always reads the latest value).
     */
    var isRefreshing by mutableStateOf(false)

    /**
     * Driven by the RN side via the `isInitialLoad` prop. True only until
     * the cold-start balance fetch settles; tells `HomeBalanceSection` to
     * render a blurred placeholder instead of the (still-unknown) amount.
     */
    var isInitialLoad by mutableStateOf(false)
}
