package xyz.obsidion.nativeui.screens.storyonboarding

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Compose state holder mirroring the `StoryViewModel: ObservableObject` in
 * ios/Bridge/Story/NativeStoryExpoView.swift.
 */
class StoryViewModel {
    var isActive by mutableStateOf(false)
}
