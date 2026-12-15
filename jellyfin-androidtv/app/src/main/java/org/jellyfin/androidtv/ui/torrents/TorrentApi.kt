package org.jellyfin.androidtv.ui.torrents

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.jellyfin.sdk.api.client.ApiClient
import org.jellyfin.sdk.api.client.HttpMethod
import org.jellyfin.sdk.api.client.exception.InvalidStatusException

enum class TorrentKind(val id: String, val label: String) {
	Movie("movie", "Filmy"),
	Series("series", "Seriale"),
}

data class TorrentResult(
	val id: String,
	val title: String,
	val size: String?,
	val seeds: Int?,
	val provider: String?,
)

data class TorrentDownload(
	val infoHash: String,
	val name: String,
	val kind: String,
	val status: String,
	val error: String?,
	val progress: Double,
	val downloadSpeed: Long,
	val length: Long,
	val numPeers: Int,
)

class TorrentException(message: String) : Exception(message)

/**
 * Calls the TorrentSearch endpoints of our Jellyfin fork, which forward to torrent-app
 * on the server machine.
 */
class TorrentApi(private val api: ApiClient) {
	suspend fun capabilities(): Boolean =
		call(HttpMethod.GET, "/TorrentSearch/Capabilities").jsonObject.bool("canDownload") ?: false

	suspend fun search(query: String, kind: TorrentKind): List<TorrentResult> =
		call(HttpMethod.GET, "/TorrentSearch/Search", mapOf("query" to query, "kind" to kind.id, "limit" to 30))
			.jsonArray.map { it.jsonObject }
			.map {
				TorrentResult(
					id = it.string("id").orEmpty(),
					title = it.string("title").orEmpty(),
					size = it.string("size"),
					seeds = it["seeds"]?.jsonPrimitive?.intOrNull,
					provider = it.string("provider"),
				)
			}

	suspend fun download(result: TorrentResult, kind: TorrentKind) {
		call(HttpMethod.POST, "/TorrentSearch/Download/{id}", mapOf("kind" to kind.id), mapOf("id" to result.id))
	}

	suspend fun downloads(): List<TorrentDownload> =
		call(HttpMethod.GET, "/TorrentSearch/Downloads")
			.jsonArray.map { it.jsonObject }
			.map {
				TorrentDownload(
					infoHash = it.string("infoHash").orEmpty(),
					name = it.string("name").orEmpty(),
					kind = it.string("kind") ?: "movie",
					status = it.string("status").orEmpty(),
					error = it.string("error"),
					progress = it["progress"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
					downloadSpeed = it.long("downloadSpeed"),
					length = it.long("length"),
					numPeers = it["numPeers"]?.jsonPrimitive?.intOrNull ?: 0,
				)
			}

	suspend fun cancel(download: TorrentDownload) {
		call(HttpMethod.DELETE, "/TorrentSearch/Downloads/{infoHash}", mapOf("deleteFiles" to true), mapOf("infoHash" to download.infoHash))
	}

	private suspend fun call(
		method: HttpMethod,
		path: String,
		query: Map<String, Any?> = emptyMap(),
		pathParameters: Map<String, Any?> = emptyMap(),
	): JsonElement = withContext(Dispatchers.IO) {
		val response = try {
			api.request(method, path, pathParameters, query, null)
		} catch (e: InvalidStatusException) {
			throw TorrentException(statusMessage(e.status))
		}
		val body = response.body.decodeToString()
		if (response.status !in 200..299) {
			val error = runCatching { Json.parseToJsonElement(body).jsonObject.string("error") }.getOrNull()
			throw TorrentException(error ?: statusMessage(response.status))
		}
		Json.parseToJsonElement(body.ifEmpty { "{}" })
	}

	private fun statusMessage(status: Int) = when (status) {
		403 -> "Tylko administrator może pobierać."
		404 -> "Serwer nie ma wyszukiwarki torrentów (zwykły Jellyfin?)."
		502 -> "Agent torrentów na serwerze nie odpowiada."
		503 -> "Wyszukiwarka torrentów nie jest skonfigurowana na serwerze."
		else -> "Błąd serwera (HTTP $status)."
	}

	private fun JsonObject.string(key: String) = this[key]?.jsonPrimitive?.takeIf { it.isString }?.content
	private fun JsonObject.bool(key: String) = this[key]?.jsonPrimitive?.booleanOrNull
	private fun JsonObject.long(key: String) = this[key]?.jsonPrimitive?.longOrNull
		?: this[key]?.jsonPrimitive?.doubleOrNull?.toLong()
		?: 0L
}
