package xyz.obsidion.nativeui.screens.shared

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Compose state holder mirroring ios/Screens/Shared/ErrorScreen/ErrorScreenViewModel.swift.
 * Props are pushed from React via the Expo Module Prop closures.
 */
class ErrorScreenViewModel {
    var primaryText by mutableStateOf("")
    var secondaryText by mutableStateOf("")
    var buttonLabel by mutableStateOf("")
    var dismissable by mutableStateOf(false)
}
