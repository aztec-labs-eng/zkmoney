package xyz.obsidion.nativeui.screens.activity

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop

/**
 * Kotlin port of ios/Screens/Activity/ActivityPinnedHeader.swift — top nav +
 * search bar + filter pills pinned over the scrolling list, backed by the
 * shared aurora top-bar backdrop so content slides under it and fades away.
 */
object ActivityPinnedHeaderDefaults {
    /** Mirrors `ActivityPinnedHeader.height` on iOS. */
    val height: Dp = 196.dp
}

@Composable
fun ActivityPinnedHeader(
    searchText: String,
    onSearchTextChange: (String) -> Unit,
    activeFilter: ActivityFilter?,
    onActiveFilterChange: (ActivityFilter?) -> Unit,
    onBack: () -> Unit = {},
    onFilter: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxWidth()) {
        AuroraTopBarBackdrop(
            maskFadeStart = 0.85f,
            modifier = Modifier.matchParentSize(),
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 32.dp),
        ) {
            ActivityTopNav(
                onBack = onBack,
                onFilter = onFilter,
            )

            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                ActivitySearchBar(
                    text = searchText,
                    onTextChange = onSearchTextChange,
                    modifier = Modifier.padding(horizontal = 24.dp),
                )

                ActivityFilterPills(
                    activeFilter = activeFilter,
                    onActiveFilterChange = onActiveFilterChange,
                )
            }
        }
    }
}
