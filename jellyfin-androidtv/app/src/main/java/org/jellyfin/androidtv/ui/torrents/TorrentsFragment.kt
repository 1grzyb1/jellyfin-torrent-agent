package org.jellyfin.androidtv.ui.torrents

import android.os.Bundle
import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.compose.foundation.background
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusRestorer
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.fragment.app.Fragment
import androidx.fragment.compose.content
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jellyfin.androidtv.ui.base.JellyfinTheme
import org.jellyfin.androidtv.ui.base.Text
import org.jellyfin.androidtv.ui.base.button.Button
import org.jellyfin.androidtv.ui.base.button.ButtonDefaults
import org.jellyfin.androidtv.ui.search.composable.SearchTextInput
import org.jellyfin.androidtv.ui.shared.toolbar.MainToolbar
import org.jellyfin.androidtv.ui.shared.toolbar.MainToolbarActiveButton
import org.jellyfin.sdk.api.client.ApiClient
import org.jellyfin.sdk.api.client.HttpClientOptions
import org.koin.compose.koinInject
import timber.log.Timber
import java.util.Locale
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.time.Duration.Companion.seconds
import org.jellyfin.sdk.Jellyfin as JellyfinSdk

private const val POLL_MS = 3000L
private val Accent = Color(0xFF00A4DC)
private val Dimmed = Color.White.copy(alpha = 0.7f)

class TorrentsFragment : Fragment() {
	override fun onCreateView(
		inflater: LayoutInflater,
		container: ViewGroup?,
		savedInstanceState: Bundle?
	) = content {
		JellyfinTheme {
			TorrentsScreen()
		}
	}
}

@Composable
private fun TorrentsScreen() {
	val jellyfin = koinInject<JellyfinSdk>()
	val apiClient = koinInject<ApiClient>()
	val httpClientOptions = koinInject<HttpClientOptions>()
	val torrentApi = remember(apiClient) {
		// A search waits for every torrent source (up to 15 s each) - longer than the default timeouts
		val options = httpClientOptions.copy(requestTimeout = 90.seconds, socketTimeout = 90.seconds)
		TorrentApi(
			jellyfin.createApi(
				baseUrl = apiClient.baseUrl,
				accessToken = apiClient.accessToken,
				clientInfo = apiClient.clientInfo,
				deviceInfo = apiClient.deviceInfo,
				httpClientOptions = options,
			)
		)
	}
	val scope = rememberCoroutineScope()

	var query by rememberSaveable { mutableStateOf("") }
	var kind by rememberSaveable { mutableStateOf(TorrentKind.Movie) }
	var message by remember { mutableStateOf<String?>(null) }
	var canDownload by remember { mutableStateOf(false) }
	val results = remember { mutableStateListOf<TorrentResult>() }
	val added = remember { mutableStateListOf<String>() }
	var downloads by remember { mutableStateOf<List<TorrentDownload>>(emptyList()) }
	val inputFocusRequester = remember { FocusRequester() }
	val resultsFocusRequester = remember { FocusRequester() }
	val kindFocusRequester = remember { FocusRequester() }

	fun search() {
		if (query.isBlank()) return
		val searchedKind = kind
		message = "Szukam…"
		results.clear()
		scope.launch {
			try {
				val found = torrentApi.search(query.trim(), searchedKind)
				if (searchedKind != kind) return@launch
				results.addAll(found)
				message = if (found.isEmpty()) "Nic nie znaleziono." else null
				if (found.isNotEmpty()) runCatching { resultsFocusRequester.requestFocus() }
			} catch (e: TorrentException) {
				message = "Błąd wyszukiwania: ${e.message}"
			} catch (@Suppress("TooGenericExceptionCaught") e: Exception) {
				Timber.w(e, "Torrent search failed")
				message = "Brak połączenia z serwerem (${e.javaClass.simpleName})."
			}
		}
	}

	suspend fun refreshDownloads() {
		runCatching { torrentApi.downloads() }.onSuccess { downloads = it }
	}

	LaunchedEffect(Unit) {
		inputFocusRequester.requestFocus()
		canDownload = runCatching { torrentApi.capabilities() }
			.onFailure { message = it.message }
			.getOrDefault(false)
		while (true) {
			refreshDownloads()
			delay(POLL_MS)
		}
	}

	Column(modifier = Modifier.fillMaxSize()) {
		MainToolbar(MainToolbarActiveButton.Torrents)

		Row(
			horizontalArrangement = Arrangement.spacedBy(12.dp),
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier
				.focusRestorer()
				.focusGroup()
				.padding(horizontal = 48.dp)
		) {
			for (option in TorrentKind.entries) {
				Button(
					modifier = if (kind == option) Modifier.focusRequester(kindFocusRequester) else Modifier,
					onClick = {
						if (kind != option) {
							kind = option
							if (results.isNotEmpty() || message != null) search()
						}
					},
					colors = if (kind == option) ButtonDefaults.colors(
						containerColor = Accent,
						contentColor = Color.White,
					) else ButtonDefaults.colors(),
				) { Text(option.label) }
			}

			SearchTextInput(
				query = query,
				onQueryChange = { query = it },
				onQuerySubmit = {
					search()
					// Focus MUST leave the text field on submit, otherwise some vendors (Amazon) keep showing a
					// fullscreen keyboard - same as in SearchFragment. Results take a while, so park it on the kind.
					kindFocusRequester.requestFocus()
				},
				modifier = Modifier
					.weight(1f)
					.focusRequester(inputFocusRequester),
			)
		}

		message?.let {
			Text(it, color = Dimmed, modifier = Modifier.padding(horizontal = 48.dp, vertical = 8.dp))
		}

		Row(
			horizontalArrangement = Arrangement.spacedBy(32.dp),
			modifier = Modifier
				.fillMaxSize()
				.padding(start = 48.dp, end = 48.dp, top = 12.dp)
		) {
			LazyColumn(
				verticalArrangement = Arrangement.spacedBy(4.dp),
				modifier = Modifier
					.weight(3f)
					.fillMaxHeight()
					.focusRequester(resultsFocusRequester)
					.focusRestorer()
					.focusGroup(),
			) {
				items(results, key = { it.id }) { result ->
					TorrentRow(
						title = result.title,
						meta = listOfNotNull(result.size, result.seeds?.let { "$it seedów" }, result.provider).joinToString(" · "),
						progress = null,
						action = when {
							!canDownload -> null
							result.id in added -> "Dodano"
							else -> "Pobierz"
						},
						onAction = {
							if (result.id in added) return@TorrentRow
							val downloadKind = kind
							scope.launch {
								try {
									torrentApi.download(result, downloadKind)
									added.add(result.id)
									refreshDownloads()
								} catch (@Suppress("TooGenericExceptionCaught") e: Exception) {
									message = "Nie udało się dodać: ${e.message}"
								}
							}
						},
					)
				}
			}

			Column(
				modifier = Modifier
					.weight(2f)
					.fillMaxHeight()
			) {
				Text("Pobierane", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
				Spacer(Modifier.height(8.dp))
				if (downloads.isEmpty()) Text("Brak.", color = Dimmed)
				LazyColumn(
					verticalArrangement = Arrangement.spacedBy(4.dp),
					modifier = Modifier
						.fillMaxSize()
						.focusRestorer()
						.focusGroup(),
				) {
					items(downloads, key = { it.infoHash }) { download ->
						TorrentRow(
							title = (if (download.kind == "series") "[serial] " else "") + download.name,
							meta = downloadState(download),
							progress = download.progress.toFloat(),
							action = if (canDownload && download.status != "done") "Anuluj" else null,
							onAction = {
								scope.launch {
									try {
										torrentApi.cancel(download)
										refreshDownloads()
									} catch (@Suppress("TooGenericExceptionCaught") e: Exception) {
										message = "Nie udało się anulować: ${e.message}"
									}
								}
							},
						)
					}
				}
			}
		}
	}
}

@Composable
private fun TorrentRow(
	title: String,
	meta: String,
	progress: Float?,
	action: String?,
	onAction: () -> Unit,
) {
	Row(
		horizontalArrangement = Arrangement.spacedBy(12.dp),
		verticalAlignment = Alignment.CenterVertically,
		modifier = Modifier
			.fillMaxWidth()
			.padding(vertical = 6.dp)
	) {
		Column(modifier = Modifier.weight(1f)) {
			Text(title, color = Color.White, maxLines = 2, overflow = TextOverflow.Ellipsis)
			Text(meta, fontSize = 13.sp, color = Dimmed, maxLines = 1, overflow = TextOverflow.Ellipsis)
			if (progress != null) {
				Box(
					modifier = Modifier
						.padding(top = 4.dp)
						.fillMaxWidth()
						.height(4.dp)
						.background(Color.White.copy(alpha = 0.2f))
				) {
					Box(
						modifier = Modifier
							.fillMaxWidth(progress.coerceIn(0f, 1f))
							.fillMaxHeight()
							.background(Accent)
					)
				}
			}
		}
		if (action != null) {
			Button(onClick = onAction) { Text(action) }
		}
	}
}

private fun downloadState(d: TorrentDownload) = when (d.status) {
	"done" -> "gotowe - zaraz pojawi się w bibliotece"
	"error" -> "błąd: ${d.error}"
	"metadata" -> "szukam peerów…"
	else -> "${(d.progress * 100).roundToInt()}% · ${bytes(d.downloadSpeed)}/s · ${d.numPeers} peerów"
} + if (d.length > 0) " · ${bytes(d.length)}" else ""

private fun bytes(n: Long): String {
	if (n <= 0) return "0 B"
	val units = listOf("B", "kB", "MB", "GB", "TB")
	val i = (ln(n.toDouble()) / ln(1000.0)).toInt().coerceAtMost(units.size - 1)
	return String.format(Locale.ROOT, if (i == 0) "%.0f %s" else "%.1f %s", n / 1000.0.pow(i), units[i])
}
