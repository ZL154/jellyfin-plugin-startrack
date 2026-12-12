using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace Jellyfin.Plugin.InternalRating.ExternalSync.Providers
{
    // -------------------------------------------------------------------------
    // Yamtrack JSON DTOs
    //
    // [#35, captmaltese] Every shape here was guessed when this provider was
    // written and every guess was wrong, which is how a sync turned into 40,000
    // duplicate rows on a real server. They now follow Yamtrack's published
    // OpenAPI document (openapi.yaml, info.version 0.1.2):
    //
    //   * a list response is an ENVELOPE, { pagination, results }, not an array
    //   * the external id lives at item.media_id and is a STRING, not an int
    //   * the title is item.title; there is no year field anywhere
    //   * score is a nullable double at the top level, not an int
    //   * status is an integer enum, and omitting it means 0 = Planning
    // -------------------------------------------------------------------------

    /// <summary>The <c>pagination</c> block of a Yamtrack list response.</summary>
    internal sealed class YamtrackPagination
    {
        [JsonPropertyName("total")]  public int?    Total  { get; set; }
        [JsonPropertyName("limit")]  public int?    Limit  { get; set; }
        [JsonPropertyName("offset")] public int?    Offset { get; set; }
        [JsonPropertyName("next")]   public string? Next   { get; set; }
    }

    /// <summary>The <c>item</c> block: the title itself, as opposed to the user's tracking of it.</summary>
    internal sealed class YamtrackItem
    {
        /// <summary>The provider's id for the title — a STRING in Yamtrack's schema, e.g. "100088".</summary>
        [JsonPropertyName("media_id")]  public string? MediaId   { get; set; }
        [JsonPropertyName("source")]    public string? Source    { get; set; }
        [JsonPropertyName("media_type")] public string? MediaType { get; set; }
        [JsonPropertyName("title")]     public string? Title     { get; set; }
    }

    /// <summary>One row of <c>GET /api/v1/media/{media_type}/</c>.</summary>
    internal sealed class YamtrackMedia
    {
        [JsonPropertyName("id")]     public int?           Id     { get; set; }
        [JsonPropertyName("item")]   public YamtrackItem?  Item   { get; set; }
        [JsonPropertyName("score")]  public double?        Score  { get; set; }
        [JsonPropertyName("status")] public int?           Status { get; set; }
    }

    /// <summary>The envelope <c>GET /api/v1/media/{media_type}/</c> returns.</summary>
    internal sealed class YamtrackPage
    {
        [JsonPropertyName("pagination")] public YamtrackPagination? Pagination { get; set; }
        [JsonPropertyName("results")]    public List<YamtrackMedia>? Results    { get; set; }
    }

    // -------------------------------------------------------------------------
    // YamtrackProvider
    // -------------------------------------------------------------------------

    /// <summary>
    /// Implements <see cref="IExternalRatingProvider"/> for Yamtrack and its
    /// forks (Floppy), self-hosted media trackers with a documented REST API.
    ///
    /// Media type map: "movie" → "movie", "show"/"episode" → "tv".
    /// Id strategy: <c>source=tmdb</c> with <c>media_id</c> = the Tmdb id as a
    /// string. Ratings with no Tmdb id are skipped; there is no other reliable
    /// mapping, and guessing by title is how entries land on the wrong film.
    /// </summary>
    public sealed class YamtrackProvider : IExternalRatingProvider
    {
        /// <summary>Yamtrack's MediaStatusEnum: 0 Planning, 1 In Progress, 2 Paused, 3 Completed, 4 Dropped.</summary>
        private const int StatusCompleted = 3;

        /// <summary>One page of a list response. The server caps this; it is a request, not a promise.</summary>
        private const int PageSize = 100;

        /// <summary>Stop following pagination after this many pages, so a server that always reports a next page cannot spin forever.</summary>
        private const int MaxPages = 200;

        private readonly HttpClient _http;

        /// <summary>
        /// The auth scheme each base URL answered to, remembered after the first
        /// successful request. Yamtrack's own schema documents bearer and
        /// X-API-Key; the DRF-style "Token" prefix is what this plugin shipped
        /// with and what at least one fork accepts, so all three are tried
        /// rather than breaking the servers that already work.
        /// </summary>
        private static readonly ConcurrentDictionary<string, string> _authScheme = new(StringComparer.OrdinalIgnoreCase);

        private static readonly string[] AuthSchemes = { "Bearer", "Token", "X-API-Key" };

        /// <param name="http">Injected HttpClient. Tests pass a stub; runtime passes a real client.</param>
        public YamtrackProvider(HttpClient http)
            => _http = http ?? throw new ArgumentNullException(nameof(http));

        /// <inheritdoc />
        public ProviderId Id => ProviderId.Yamtrack;

        /// <inheritdoc />
        /// <remarks>Yamtrack uses a static API token. There is no refresh flow and no HTTP call here.</remarks>
        public Task<bool> EnsureTokenAsync(ProviderConnection conn, CancellationToken ct)
            => Task.FromResult(false);

        // ------------------------------------------------------------------ //
        // Push
        // ------------------------------------------------------------------ //

        /// <summary>
        /// Sends ratings to Yamtrack, updating what is already tracked instead
        /// of tracking it again.
        /// </summary>
        /// <remarks>
        /// [#35] The previous version POSTed every rating on every sync in the
        /// belief that the endpoint upserted. It does not: POST means "track a
        /// new media item" and answers 409 when the title is already tracked.
        /// Updating is a PATCH to the item's own URL. Combined with a pull that
        /// silently reported the remote as empty, that produced one new row per
        /// film per ten-minute tick — 40,000 of them over two days.
        ///
        /// So: read what is tracked first, PATCH those, POST only the rest, and
        /// treat a 409 as "someone tracked it in between" and PATCH instead.
        /// If the read fails this throws rather than guessing the remote is
        /// empty, because guessing empty is what caused the damage.
        /// </remarks>
        public async Task<int> PushRatingsAsync(
            ProviderConnection conn,
            IReadOnlyList<ExternalRating> ratings,
            CancellationToken ct)
        {
            if (ratings.Count == 0) return 0;

            var baseUrl  = conn.BaseUrl?.TrimEnd('/');
            var apiToken = conn.ApiToken;
            if (string.IsNullOrEmpty(baseUrl) || string.IsNullOrEmpty(apiToken)) return 0;

            // What the server already tracks, per type, keyed "source:media_id".
            var tracked = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);

            int pushed = 0;

            foreach (var r in ratings)
            {
                if (!r.Tmdb.HasValue) continue;           // no id we can trust

                var type    = ToYamtrackType(r.MediaType);
                var mediaId = r.Tmdb.Value.ToString(CultureInfo.InvariantCulture);

                if (!tracked.TryGetValue(type, out var have))
                {
                    have = await TrackedKeysAsync(baseUrl, apiToken, type, ct).ConfigureAwait(false);
                    tracked[type] = have;
                }

                var key = "tmdb:" + mediaId;
                var ok  = have.Contains(key)
                    ? await PatchAsync(baseUrl, apiToken, type, mediaId, r, ct).ConfigureAwait(false)
                    : await PostAsync(baseUrl, apiToken, type, mediaId, r, have, ct).ConfigureAwait(false);

                if (ok) pushed++;
            }

            return pushed;
        }

        /// <summary>Track a title that is not tracked yet; a 409 means it is after all, so update it.</summary>
        private async Task<bool> PostAsync(
            string baseUrl, string apiToken, string type, string mediaId,
            ExternalRating r, HashSet<string> have, CancellationToken ct)
        {
            var body = JsonSerializer.Serialize(new
            {
                source   = "tmdb",
                media_id = mediaId,
                title    = r.Title,
                score    = ToScore(r.Stars),
                // A rating is StarTrack's record that somebody watched the thing
                // and formed an opinion about it, so it is tracked as Completed.
                // Leaving this out is what filed everything under Planning (#35).
                status   = StatusCompleted
            });

            using var resp = await SendAsync(HttpMethod.Post, $"{baseUrl}/api/v1/media/{type}/", baseUrl, apiToken, body, ct)
                                   .ConfigureAwait(false);

            if (resp.StatusCode == HttpStatusCode.Conflict)
            {
                have.Add("tmdb:" + mediaId);
                return await PatchAsync(baseUrl, apiToken, type, mediaId, r, ct).ConfigureAwait(false);
            }

            if (resp.IsSuccessStatusCode) { have.Add("tmdb:" + mediaId); return true; }
            return false;
        }

        /// <summary>Update the score and status of something already tracked.</summary>
        private async Task<bool> PatchAsync(
            string baseUrl, string apiToken, string type, string mediaId,
            ExternalRating r, CancellationToken ct)
        {
            var body = JsonSerializer.Serialize(new
            {
                score  = ToScore(r.Stars),
                status = StatusCompleted
            });

            using var resp = await SendAsync(
                new HttpMethod("PATCH"),
                $"{baseUrl}/api/v1/media/{type}/tmdb/{mediaId}/",
                baseUrl, apiToken, body, ct).ConfigureAwait(false);

            return resp.IsSuccessStatusCode;
        }

        // ------------------------------------------------------------------ //
        // Pull
        // ------------------------------------------------------------------ //

        /// <inheritdoc />
        /// <remarks>
        /// Reads <c>GET /api/v1/media/movie/</c> and <c>/api/v1/media/tv/</c>,
        /// following the pagination envelope. Items with no score are skipped:
        /// they are tracked, but unrated, and StarTrack syncs ratings.
        /// </remarks>
        public async Task<IReadOnlyList<ExternalRating>> PullRatingsAsync(
            ProviderConnection conn,
            CancellationToken ct)
        {
            var result   = new List<ExternalRating>();
            var baseUrl  = conn.BaseUrl?.TrimEnd('/');
            var apiToken = conn.ApiToken;

            if (string.IsNullOrEmpty(baseUrl) || string.IsNullOrEmpty(apiToken)) return result;

            foreach (var (type, mediaType) in new[] { ("movie", "movie"), ("tv", "show") })
            {
                foreach (var m in await FetchAllAsync(baseUrl, apiToken, type, ct).ConfigureAwait(false))
                {
                    if (!m.Score.HasValue || m.Score.Value <= 0) continue;   // tracked but unrated

                    int? tmdb = null;
                    if (string.Equals(m.Item?.Source, "tmdb", StringComparison.OrdinalIgnoreCase) &&
                        int.TryParse(m.Item?.MediaId, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed))
                        tmdb = parsed;

                    result.Add(new ExternalRating(
                        Imdb:      null,                 // the list API exposes only the tracked source's id
                        Tmdb:      tmdb,
                        Tvdb:      null,
                        Title:     m.Item?.Title ?? string.Empty,
                        Year:      null,                 // Yamtrack's item schema has no year
                        MediaType: mediaType,
                        Stars:     FromScore(m.Score.Value),
                        RatedAt:   DateTime.UtcNow));    // the list API does not expose when it was rated
                }
            }

            return result;
        }

        // ------------------------------------------------------------------ //
        // Private helpers
        // ------------------------------------------------------------------ //

        /// <summary>The "source:media_id" of everything tracked under one media type.</summary>
        private async Task<HashSet<string>> TrackedKeysAsync(
            string baseUrl, string apiToken, string type, CancellationToken ct)
        {
            var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var m in await FetchAllAsync(baseUrl, apiToken, type, ct).ConfigureAwait(false))
            {
                var src = m.Item?.Source;
                var mid = m.Item?.MediaId;
                if (!string.IsNullOrEmpty(src) && !string.IsNullOrEmpty(mid))
                    keys.Add(src + ":" + mid);
            }
            return keys;
        }

        /// <summary>
        /// Every page of one media type.
        /// </summary>
        /// <remarks>
        /// [#35] A body this cannot read is an error, not an empty library. The
        /// version that swallowed a parse failure and returned an empty list
        /// told the caller "the server has nothing", and the caller dutifully
        /// created everything — every ten minutes. Failing loudly stops the
        /// whole sync for this provider instead, which is the safe direction.
        /// </remarks>
        private async Task<List<YamtrackMedia>> FetchAllAsync(
            string baseUrl, string apiToken, string type, CancellationToken ct)
        {
            var all = new List<YamtrackMedia>();
            int offset = 0;

            for (var page = 0; page < MaxPages; page++)
            {
                var url = $"{baseUrl}/api/v1/media/{type}/?limit={PageSize}&offset={offset}";

                using var resp = await SendAsync(HttpMethod.Get, url, baseUrl, apiToken, body: null, ct).ConfigureAwait(false);
                if (!resp.IsSuccessStatusCode) throw ReadFailure(resp.StatusCode, baseUrl, type);
                var json = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);

                List<YamtrackMedia> rows;
                string? next;
                try
                {
                    var env = JsonSerializer.Deserialize<YamtrackPage>(json);
                    if (env?.Results != null)
                    {
                        rows = env.Results;
                        next = env.Pagination?.Next;
                    }
                    else
                    {
                        // A fork may answer with a bare array; accept that too.
                        rows = JsonSerializer.Deserialize<List<YamtrackMedia>>(json) ?? new List<YamtrackMedia>();
                        next = null;
                    }
                }
                catch (JsonException ex)
                {
                    throw new InvalidOperationException(
                        $"Yamtrack returned a response for {type} that StarTrack could not read. " +
                        "Nothing was written. Check the server version and the API token.", ex);
                }

                all.AddRange(rows);

                if (string.IsNullOrEmpty(next) || rows.Count == 0) break;
                offset += rows.Count;
            }

            return all;
        }

        /// <summary>
        /// Turns a failed read into something the user can act on.
        /// </summary>
        /// <remarks>
        /// [#35] The sync status line is where a user actually reads this, and
        /// "Response status code does not indicate success: 404 (Not Found)"
        /// tells them nothing. The 404 in particular has one overwhelmingly
        /// likely cause, confirmed by running a real server: Yamtrack's REST
        /// API is NOT in the released build. ghcr.io/fuzzygrim/yamtrack:latest
        /// was 0.26.3 when this was written and serves no /api/ route at all,
        /// with neither DRF nor django-ninja installed. The /api/v1/media/
        /// endpoints this provider speaks to exist in the dev branch's
        /// openapi.yaml and in forks built from it, such as the Floppy that
        /// #35 was reported against. So a 404 here almost always means "this
        /// Yamtrack has no API", not "something broke", and saying so saves
        /// somebody the hour it took to find out.
        /// </remarks>
        private static InvalidOperationException ReadFailure(HttpStatusCode code, string baseUrl, string type)
        {
            if (code == HttpStatusCode.NotFound)
            {
                return new InvalidOperationException(
                    $"{baseUrl} has no Yamtrack API at /api/v1/media/{type}/ (404). Yamtrack's REST API is " +
                    "not part of a released Yamtrack: the current published build serves no /api/ route, so " +
                    "only a dev build or a fork that ships one (Floppy, for example) can be synced to. " +
                    "Nothing was written.");
            }

            if (code == HttpStatusCode.Unauthorized || code == HttpStatusCode.Forbidden)
            {
                return new InvalidOperationException(
                    $"Yamtrack at {baseUrl} refused the API token ({(int)code}). StarTrack tried it as " +
                    "Bearer, as Token and as X-API-Key, and all three were rejected, so the token itself is " +
                    "most likely wrong or expired. Nothing was written.");
            }

            return new InvalidOperationException(
                $"Yamtrack at {baseUrl} answered {(int)code} when StarTrack read your {type} list. " +
                "Nothing was written, because writing without knowing what is already there is what " +
                "created forty thousand duplicate rows in #35.");
        }

        /// <summary>
        /// Send a request, finding the auth scheme this server accepts the first
        /// time and reusing it afterwards.
        /// </summary>
        private async Task<HttpResponseMessage> SendAsync(
            HttpMethod method, string url, string baseUrl, string apiToken, string? body, CancellationToken ct)
        {
            if (_authScheme.TryGetValue(baseUrl, out var known))
            {
                var r = await SendOnceAsync(method, url, known, apiToken, body, ct).ConfigureAwait(false);
                if (r.StatusCode != HttpStatusCode.Unauthorized && r.StatusCode != HttpStatusCode.Forbidden) return r;
                r.Dispose();                                   // the token or the scheme changed; find it again
                _authScheme.TryRemove(baseUrl, out _);
            }

            HttpResponseMessage? last = null;
            foreach (var scheme in AuthSchemes)
            {
                last?.Dispose();
                last = await SendOnceAsync(method, url, scheme, apiToken, body, ct).ConfigureAwait(false);
                if (last.StatusCode == HttpStatusCode.Unauthorized || last.StatusCode == HttpStatusCode.Forbidden) continue;
                _authScheme[baseUrl] = scheme;
                return last;
            }
            return last!;                                      // all refused: hand back the last answer
        }

        private Task<HttpResponseMessage> SendOnceAsync(
            HttpMethod method, string url, string scheme, string apiToken, string? body, CancellationToken ct)
        {
            var req = new HttpRequestMessage(method, url);

            if (string.Equals(scheme, "X-API-Key", StringComparison.OrdinalIgnoreCase))
                req.Headers.TryAddWithoutValidation("X-API-Key", apiToken);
            else
                req.Headers.Authorization = new AuthenticationHeaderValue(scheme, apiToken);

            if (body != null)
                req.Content = new StringContent(body, Encoding.UTF8, "application/json");

            return _http.SendAsync(req, ct);
        }

        /// <summary>
        /// StarTrack's half-stars as a Yamtrack score. Yamtrack's score is a
        /// double and its own examples use halves (8.5), so 3.5 stars is 7 and
        /// nothing is rounded away.
        /// </summary>
        internal static double ToScore(double stars) => Math.Clamp(stars * 2, 0.5, 10);

        /// <summary>The reverse, snapped to the nearest half-star StarTrack can hold.</summary>
        internal static double FromScore(double score)
            => Math.Clamp(Math.Round(score / 2 * 2, MidpointRounding.AwayFromZero) / 2, 0.5, 5);

        /// <summary>"movie" → "movie"; shows and episodes → "tv".</summary>
        private static string ToYamtrackType(string mediaType) =>
            mediaType == "movie" ? "movie" : "tv";
    }
}
