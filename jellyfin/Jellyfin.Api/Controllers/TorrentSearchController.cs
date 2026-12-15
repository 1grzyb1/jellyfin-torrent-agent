using System;
using System.Collections.Generic;
using System.ComponentModel.DataAnnotations;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.Mime;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Jellyfin.Api.Constants;
using MediaBrowser.Common.Net;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Api.Controllers;

/// <summary>
/// Torrent search and downloads, shown on the home page of the web and TV clients.
/// Only forwards requests to torrent-app (the "agent") on the same machine, which searches
/// and downloads into the library folders. Configured with environment variables:
/// TORRENT_AGENT_URL (default http://127.0.0.1:8098), TORRENT_AGENT_TOKEN (same as AGENT_TOKEN
/// of torrent-app) and TORRENT_ADMINS_ONLY=true to let only administrators download.
/// </summary>
[Authorize]
public class TorrentSearchController : BaseJellyfinApiController
{
    // search asks every source in parallel, each with its own 15 s timeout
    private static readonly TimeSpan _agentTimeout = TimeSpan.FromSeconds(60);
    private static readonly string[] _kinds = { "movie", "series" };

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<TorrentSearchController> _logger;

    /// <summary>
    /// Initializes a new instance of the <see cref="TorrentSearchController"/> class.
    /// </summary>
    /// <param name="httpClientFactory">Instance of the <see cref="IHttpClientFactory"/> interface.</param>
    /// <param name="logger">Instance of the <see cref="ILogger{TorrentSearchController}"/> interface.</param>
    public TorrentSearchController(IHttpClientFactory httpClientFactory, ILogger<TorrentSearchController> logger)
    {
        _httpClientFactory = httpClientFactory;
        _logger = logger;
    }

    private static string AgentUrl => (Environment.GetEnvironmentVariable("TORRENT_AGENT_URL") ?? "http://127.0.0.1:8098").TrimEnd('/');

    private static string AgentToken => Environment.GetEnvironmentVariable("TORRENT_AGENT_TOKEN") ?? string.Empty;

    private static bool AdminsOnly => string.Equals(Environment.GetEnvironmentVariable("TORRENT_ADMINS_ONLY"), "true", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Searches the torrent sources.
    /// </summary>
    /// <param name="query">The title to look for.</param>
    /// <param name="kind">Optional. "movie" or "series"; skips sources that only carry the other kind.</param>
    /// <param name="limit">Optional. Maximum number of results (1-50, default 30).</param>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">Results, best seeded first. Their ids are valid for 10 minutes.</response>
    /// <returns>The results as returned by the agent.</returns>
    [HttpGet("Search")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<ActionResult> Search([FromQuery, Required] string query, [FromQuery] string? kind, [FromQuery] int? limit, CancellationToken cancellationToken)
    {
        var path = string.Create(
            CultureInfo.InvariantCulture,
            $"api/search?query={Uri.EscapeDataString(query)}&limit={Math.Clamp(limit ?? 30, 1, 50)}{KindQuery(kind)}");
        return Relay(await Send(HttpMethod.Get, path, null, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Starts downloading a search result on this server.
    /// </summary>
    /// <param name="id">The search result id.</param>
    /// <param name="kind">Optional. "movie" (default) or "series" - decides the library folder.</param>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">Download started.</response>
    /// <response code="403">Only administrators may download.</response>
    /// <returns>The new download.</returns>
    [HttpPost("Download/{id}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<ActionResult> Download([FromRoute, Required] string id, [FromQuery] string? kind, CancellationToken cancellationToken)
    {
        if (!CanManageDownloads())
        {
            return Error(StatusCodes.Status403Forbidden, "Pobieranie jest dostępne tylko dla administratorów.");
        }

        var magnetResponse = await Send(HttpMethod.Post, "api/magnet/" + Uri.EscapeDataString(id), null, cancellationToken).ConfigureAwait(false);
        if (magnetResponse.Status != StatusCodes.Status200OK)
        {
            return Relay(magnetResponse);
        }

        string? magnet;
        try
        {
            using var doc = JsonDocument.Parse(magnetResponse.Body);
            magnet = doc.RootElement.GetProperty("magnet").GetString();
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            magnet = null;
        }

        if (string.IsNullOrEmpty(magnet))
        {
            return Error(StatusCodes.Status502BadGateway, "Agent nie zwrócił linku magnet.");
        }

        var body = JsonContent.Create(new { magnet, kind = Array.IndexOf(_kinds, kind) >= 0 ? kind : "movie" });
        return Relay(await Send(HttpMethod.Post, "api/downloads", body, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Lists active and finished downloads.
    /// </summary>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">Downloads.</response>
    /// <returns>The downloads as returned by the agent.</returns>
    [HttpGet("Downloads")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<ActionResult> Downloads(CancellationToken cancellationToken)
        => Relay(await Send(HttpMethod.Get, "api/downloads", null, cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// Stops a download, optionally deleting its files.
    /// </summary>
    /// <param name="infoHash">The torrent info hash.</param>
    /// <param name="deleteFiles">Whether to delete the downloaded files.</param>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">Download removed.</response>
    /// <response code="403">Only administrators may remove downloads.</response>
    /// <returns>The agent's answer.</returns>
    [HttpDelete("Downloads/{infoHash}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<ActionResult> Remove([FromRoute, Required] string infoHash, [FromQuery] bool deleteFiles, CancellationToken cancellationToken)
    {
        if (!CanManageDownloads())
        {
            return Error(StatusCodes.Status403Forbidden, "Usuwanie pobrań jest dostępne tylko dla administratorów.");
        }

        var path = "api/downloads/" + Uri.EscapeDataString(infoHash) + "?deleteFiles=" + (deleteFiles ? "true" : "false");
        return Relay(await Send(HttpMethod.Delete, path, null, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Gets the state of the torrent sources; also tells whether the agent is reachable.
    /// </summary>
    /// <param name="refresh">Whether to probe the sources again.</param>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">Source states.</response>
    /// <returns>The source states as returned by the agent.</returns>
    [HttpGet("Status")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<ActionResult> Status([FromQuery] bool refresh, CancellationToken cancellationToken)
        => Relay(await Send(HttpMethod.Get, "api/providers/status" + (refresh ? "?refresh=1" : string.Empty), null, cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// Gets what the current user may do, so clients can hide buttons.
    /// </summary>
    /// <response code="200">Capabilities.</response>
    /// <returns>Whether the user may start and remove downloads.</returns>
    [HttpGet("Capabilities")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult Capabilities() => new OkObjectResult(new { canDownload = CanManageDownloads() });

    /// <summary>
    /// Gets whether the Claude agent on the server machine is running (agent-runner polls torrent-app).
    /// </summary>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">{ online, lastSeen }.</response>
    /// <returns>The agent state.</returns>
    [HttpGet("Agent/Status")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<ActionResult> AgentStatus(CancellationToken cancellationToken)
        => Relay(await Send(HttpMethod.Get, "api/agent/status", null, cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// Lists the agent jobs, newest first.
    /// </summary>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">Jobs.</response>
    /// <returns>The jobs as returned by the agent.</returns>
    [HttpGet("Agent/Jobs")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<ActionResult> AgentJobs(CancellationToken cancellationToken)
        => Relay(await Send(HttpMethod.Get, "api/agent/jobs", null, cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// Asks the Claude agent to find a film or series; it proposes torrents for the user to confirm.
    /// </summary>
    /// <param name="query">The title, as the user typed it.</param>
    /// <param name="kind">Optional. "movie" or "series"; when omitted the agent decides per proposal.</param>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">The new job.</response>
    /// <response code="403">Only administrators may download.</response>
    /// <returns>The new job.</returns>
    [HttpPost("Agent/Jobs")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<ActionResult> AgentCreate([FromQuery, Required] string query, [FromQuery] string? kind, CancellationToken cancellationToken)
    {
        if (!CanManageDownloads())
        {
            return Error(StatusCodes.Status403Forbidden, "Pobieranie jest dostępne tylko dla administratorów.");
        }

        var body = JsonContent.Create(new { query, kind = Array.IndexOf(_kinds, kind) >= 0 ? kind : null });
        return Relay(await Send(HttpMethod.Post, "api/agent/jobs", body, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Confirms one of the torrents the agent proposed; the agent then downloads it with subtitles.
    /// </summary>
    /// <param name="id">The job id.</param>
    /// <param name="candidateId">The id of the chosen candidate.</param>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">The updated job.</response>
    /// <response code="403">Only administrators may download.</response>
    /// <returns>The updated job.</returns>
    [HttpPost("Agent/Jobs/{id}/Confirm")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<ActionResult> AgentConfirm([FromRoute, Required] string id, [FromQuery, Required] string candidateId, CancellationToken cancellationToken)
    {
        if (!CanManageDownloads())
        {
            return Error(StatusCodes.Status403Forbidden, "Pobieranie jest dostępne tylko dla administratorów.");
        }

        var body = JsonContent.Create(new { candidateId });
        return Relay(await Send(HttpMethod.Post, "api/agent/jobs/" + Uri.EscapeDataString(id) + "/confirm", body, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Cancels an agent job (and its download, if it is still running).
    /// </summary>
    /// <param name="id">The job id.</param>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">The updated job.</response>
    /// <response code="403">Only administrators may cancel.</response>
    /// <returns>The updated job.</returns>
    [HttpPost("Agent/Jobs/{id}/Cancel")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<ActionResult> AgentCancel([FromRoute, Required] string id, CancellationToken cancellationToken)
    {
        if (!CanManageDownloads())
        {
            return Error(StatusCodes.Status403Forbidden, "Anulowanie jest dostępne tylko dla administratorów.");
        }

        return Relay(await Send(HttpMethod.Post, "api/agent/jobs/" + Uri.EscapeDataString(id) + "/cancel", null, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Removes a finished agent job from the list.
    /// </summary>
    /// <param name="id">The job id.</param>
    /// <param name="cancellationToken">The cancellation token.</param>
    /// <response code="200">Removed.</response>
    /// <response code="403">Only administrators may manage downloads.</response>
    /// <returns>The agent's answer.</returns>
    [HttpPost("Agent/Jobs/{id}/Dismiss")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<ActionResult> AgentDismiss([FromRoute, Required] string id, CancellationToken cancellationToken)
    {
        if (!CanManageDownloads())
        {
            return Error(StatusCodes.Status403Forbidden, "Usuwanie zadań jest dostępne tylko dla administratorów.");
        }

        return Relay(await Send(HttpMethod.Post, "api/agent/jobs/" + Uri.EscapeDataString(id) + "/dismiss", null, cancellationToken).ConfigureAwait(false));
    }

    private static string KindQuery(string? kind)
        => Array.IndexOf(_kinds, kind) >= 0 ? "&kind=" + kind : string.Empty;

    private static ContentResult Relay(AgentResponse response) => new()
    {
        StatusCode = response.Status,
        Content = response.Body,
        ContentType = MediaTypeNames.Application.Json,
    };

    private static ContentResult Error(int status, string message) => Relay(AgentResponse.Failure(status, message));

    private bool CanManageDownloads() => !AdminsOnly || User.IsInRole(UserRoles.Administrator);

    private async Task<AgentResponse> Send(HttpMethod method, string path, HttpContent? content, CancellationToken cancellationToken)
    {
        var token = AgentToken;
        if (string.IsNullOrWhiteSpace(token))
        {
            return AgentResponse.Failure(StatusCodes.Status503ServiceUnavailable, "Wyszukiwarka torrentów nie jest skonfigurowana: brak TORRENT_AGENT_TOKEN.");
        }

        using var request = new HttpRequestMessage(method, AgentUrl + "/" + path) { Content = content };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue(MediaTypeNames.Application.Json));

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(_agentTimeout);
        try
        {
            using var response = await _httpClientFactory.CreateClient(NamedClient.Default)
                .SendAsync(request, timeout.Token)
                .ConfigureAwait(false);
            var body = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);

            // A 401 relayed to the clients would log the user out - here it means a wrong token.
            if (response.StatusCode == HttpStatusCode.Unauthorized)
            {
                _logger.LogWarning("TorrentSearch: agent rejected the token (TORRENT_AGENT_TOKEN != AGENT_TOKEN)");
                return AgentResponse.Failure(StatusCodes.Status502BadGateway, "Agent odrzucił token - sprawdź TORRENT_AGENT_TOKEN.");
            }

            return new AgentResponse((int)response.StatusCode, string.IsNullOrEmpty(body) ? "{}" : body);
        }
        catch (Exception e) when (e is HttpRequestException || (e is OperationCanceledException && !cancellationToken.IsCancellationRequested))
        {
            _logger.LogWarning("TorrentSearch: agent {Url} unreachable: {Message}", AgentUrl, e.Message);
            return AgentResponse.Failure(StatusCodes.Status502BadGateway, $"Agent niedostępny ({AgentUrl}): {e.Message}");
        }
    }

    private sealed record AgentResponse(int Status, string Body)
    {
        public static AgentResponse Failure(int status, string message)
            => new(status, JsonSerializer.Serialize(new { error = message }));
    }
}
