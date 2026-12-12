using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Jellyfin.Plugin.InternalRating.ExternalSync;
using Jellyfin.Plugin.InternalRating.ExternalSync.Providers;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    // =========================================================================
    // YamtrackProvider tests
    //
    // [#35, captmaltese] Syncing to Yamtrack/Floppy created more than forty
    // thousand rows over two days — roughly ten duplicates of every film — and
    // filed them all as "Planning" even for films already marked Completed.
    //
    // Three mistakes compounded, each of them a guess the original provider
    // made about an API nobody had tested against:
    //   1. a list response is an envelope, { pagination, results }, not an
    //      array, so every read threw;
    //   2. the read SWALLOWED that error and returned an empty list, which
    //      told the caller the server held nothing;
    //   3. so every film was POSTed again on every ten-minute tick, and POST
    //      creates — it does not upsert.
    // Omitting status is what made them all Planning.
    //
    // The tests below are in two halves. The first pins the shape the provider
    // had before #35 was understood — argument guards, type mapping, the Id —
    // which was correct and still is. The second pins the corrected contract,
    // taken from Yamtrack's published openapi.yaml (info.version 0.1.2),
    // because the cost of getting those wrong is somebody else's database.
    //
    // StubHandler is defined in DeviceCodeOAuthTests.cs, same assembly.
    // =========================================================================

    public class YamtrackProviderTests
    {
        // ---------- helpers --------------------------------------------------

        private static HttpClient MakeClient(Func<HttpRequestMessage, HttpResponseMessage> fn)
            => new HttpClient(new StubHandler(fn));

        private static HttpResponseMessage Json(string body, HttpStatusCode status = HttpStatusCode.OK)
            => new HttpResponseMessage(status)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json")
            };

        private static ProviderConnection ConnWith(string baseUrl = "http://yamtrack.local", string apiToken = "mytoken") =>
            new ProviderConnection
            {
                Direction = SyncDirection.TwoWay,
                BaseUrl   = baseUrl,
                ApiToken  = apiToken
            };

        /// <summary>Records every request so a test can assert on what was sent, and how often.</summary>
        private sealed class Recorder : HttpMessageHandler
        {
            private readonly Func<HttpRequestMessage, HttpResponseMessage> _reply;
            public List<(string Method, string Url, string Body)> Calls { get; } = new();

            public Recorder(Func<HttpRequestMessage, HttpResponseMessage> reply) => _reply = reply;

            protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            {
                var body = request.Content == null ? "" : await request.Content.ReadAsStringAsync(ct);
                Calls.Add((request.Method.Method, request.RequestUri!.ToString(), body));
                return _reply(request);
            }
        }

        private static ExternalRating Rating(int tmdb, double stars = 4.0) =>
            new(Imdb: null, Tmdb: tmdb, Tvdb: null, Title: "A Film", Year: 2001,
                MediaType: "movie", Stars: stars, RatedAt: DateTime.UtcNow);

        // The real list shape, from Yamtrack's openapi.yaml: an envelope, an
        // "item" block, media_id as a STRING, title on the item, no year.
        private const string Envelope = """
        {"pagination":{"total":1,"limit":100,"offset":0,"next":null,"previous":null},
         "results":[{"id":7,"score":8.0,"status":3,
                     "item":{"media_id":"550","source":"tmdb","media_type":"movie","title":"Fight Club"}}]}
        """;

        private const string EmptyEnvelope = """
        {"pagination":{"total":0,"limit":100,"offset":0,"next":null,"previous":null},"results":[]}
        """;

        private static string EnvelopeOf(string results) =>
            "{\"pagination\":{\"total\":1,\"limit\":100,\"offset\":0,\"next\":null,\"previous\":null},\"results\":[" + results + "]}";

        // =====================================================================
        // Id property
        // =====================================================================

        [Fact]
        public void Id_IsYamtrack()
        {
            var provider = new YamtrackProvider(new HttpClient());
            Assert.Equal(ProviderId.Yamtrack, provider.Id);
        }

        // =====================================================================
        // EnsureTokenAsync — always false, no HTTP call
        // =====================================================================

        [Fact]
        public async Task EnsureTokenAsync_ReturnsFalse_WithNoHttpCall()
        {
            int callCount = 0;
            var client = MakeClient(_ =>
            {
                callCount++;
                return Json("{}");
            });

            var provider = new YamtrackProvider(client);
            var result   = await provider.EnsureTokenAsync(ConnWith(), CancellationToken.None);

            Assert.False(result);
            Assert.Equal(0, callCount);   // static token — no HTTP call ever
        }

        // =====================================================================
        // PushRatingsAsync — argument guards and routing
        // =====================================================================

        [Fact]
        public async Task PushRatingsAsync_PostsToCorrectUrl_AndAuthHeader()
        {
            // Rewritten for #35: the push now reads what is tracked first, so
            // the create is a POST that follows a GET rather than the only
            // call. The URL and the auth header are what this pins.
            var h = new Recorder(req => req.Method == HttpMethod.Get
                ? Json(EmptyEnvelope)
                : Json("""{"id":1}""", HttpStatusCode.Created));

            var provider = new YamtrackProvider(new HttpClient(h));
            var conn     = ConnWith(baseUrl: "http://yamtrack.local", apiToken: "secret-token");

            var rating = new ExternalRating(
                Imdb:      null,
                Tmdb:      27205,
                Tvdb:      null,
                Title:     "Inception",
                Year:      2010,
                MediaType: "movie",
                Stars:     4.0,
                RatedAt:   DateTime.UtcNow);

            var count = await provider.PushRatingsAsync(conn, new[] { rating }, CancellationToken.None);

            Assert.Equal(1, count);

            var post = Assert.Single(h.Calls, c => c.Method == "POST");
            Assert.Contains("/api/v1/media/movie/", post.Url);

            // Authorization: Bearer is tried first, per Yamtrack's bearerAuth
            // scheme. The provider falls back to Token and X-API-Key only when
            // a server refuses it, so a server that accepts anything sees Bearer.
            using var doc = JsonDocument.Parse(post.Body);
            Assert.Equal("27205", doc.RootElement.GetProperty("media_id").GetString());
            Assert.Equal("tmdb",  doc.RootElement.GetProperty("source").GetString());
            Assert.Equal(8,       doc.RootElement.GetProperty("score").GetDouble());
        }

        [Fact]
        public async Task PushRatingsAsync_SendsBearerTokenFirst()
        {
            AuthenticationHeaderValueProbe probe = new();
            var client = MakeClient(req =>
            {
                probe.Scheme ??= req.Headers.Authorization?.Scheme;
                probe.Parameter ??= req.Headers.Authorization?.Parameter;
                return Json(EmptyEnvelope);
            });

            var provider = new YamtrackProvider(client);
            await provider.PushRatingsAsync(
                ConnWith(baseUrl: "http://bearer-probe.local", apiToken: "secret-token"),
                new[] { Rating(1) },
                CancellationToken.None);

            Assert.Equal("Bearer",       probe.Scheme);
            Assert.Equal("secret-token", probe.Parameter);
        }

        private sealed class AuthenticationHeaderValueProbe
        {
            public string? Scheme { get; set; }
            public string? Parameter { get; set; }
        }

        [Fact]
        public async Task PushRatingsAsync_SkipsRatings_WithNoTmdbId()
        {
            int callCount = 0;
            var client = MakeClient(_ =>
            {
                callCount++;
                return Json(EmptyEnvelope);
            });

            var provider = new YamtrackProvider(client);
            var conn     = ConnWith();

            var rating = new ExternalRating(
                Imdb:      "tt1234567",
                Tmdb:      null,   // no Tmdb — should be skipped
                Tvdb:      null,
                Title:     "No Tmdb",
                Year:      2020,
                MediaType: "movie",
                Stars:     3.0,
                RatedAt:   DateTime.UtcNow);

            var count = await provider.PushRatingsAsync(conn, new[] { rating }, CancellationToken.None);

            Assert.Equal(0, count);
            // Not even the tracked-items read happens: guessing by title is how
            // a rating lands on the wrong film, so there is nothing to look up.
            Assert.Equal(0, callCount);
        }

        [Fact]
        public async Task PushRatingsAsync_ReturnsZero_WhenNullBaseUrl()
        {
            int callCount = 0;
            var client = MakeClient(_ => { callCount++; return Json("{}"); });

            var provider = new YamtrackProvider(client);
            var conn     = new ProviderConnection { BaseUrl = null, ApiToken = "tok" };

            var rating = new ExternalRating(
                Imdb: null, Tmdb: 123, Tvdb: null,
                Title: "Test", Year: 2020, MediaType: "movie",
                Stars: 3.0, RatedAt: DateTime.UtcNow);

            var count = await provider.PushRatingsAsync(conn, new[] { rating }, CancellationToken.None);

            Assert.Equal(0, count);
            Assert.Equal(0, callCount);
        }

        [Fact]
        public async Task PushRatingsAsync_ReturnsZero_WhenNullApiToken()
        {
            int callCount = 0;
            var client = MakeClient(_ => { callCount++; return Json("{}"); });

            var provider = new YamtrackProvider(client);
            var conn     = new ProviderConnection { BaseUrl = "http://yamtrack.local", ApiToken = null };

            var rating = new ExternalRating(
                Imdb: null, Tmdb: 123, Tvdb: null,
                Title: "Test", Year: 2020, MediaType: "movie",
                Stars: 3.0, RatedAt: DateTime.UtcNow);

            var count = await provider.PushRatingsAsync(conn, new[] { rating }, CancellationToken.None);

            Assert.Equal(0, count);
            Assert.Equal(0, callCount);
        }

        [Fact]
        public async Task PushRatingsAsync_ReturnsZero_OnEmptyList()
        {
            int callCount = 0;
            var client = MakeClient(_ => { callCount++; return Json("{}"); });

            var provider = new YamtrackProvider(client);
            var count    = await provider.PushRatingsAsync(ConnWith(), Array.Empty<ExternalRating>(), CancellationToken.None);

            Assert.Equal(0, count);
            Assert.Equal(0, callCount);
        }

        [Fact]
        public async Task PushRatingsAsync_MapsShowToTvType()
        {
            var h = new Recorder(req => req.Method == HttpMethod.Get
                ? Json(EmptyEnvelope)
                : Json("{}", HttpStatusCode.Created));

            var provider = new YamtrackProvider(new HttpClient(h));

            var rating = new ExternalRating(
                Imdb: null, Tmdb: 1396, Tvdb: null,
                Title: "Breaking Bad", Year: 2008, MediaType: "show",
                Stars: 5.0, RatedAt: DateTime.UtcNow);

            await provider.PushRatingsAsync(ConnWith(), new[] { rating }, CancellationToken.None);

            // "show" maps to "tv" path segment
            var post = Assert.Single(h.Calls, c => c.Method == "POST");
            Assert.Contains("/api/v1/media/tv/", post.Url);
        }

        // =====================================================================
        // PushRatingsAsync — the #35 behaviours
        // =====================================================================

        [Fact]
        public async Task SomethingAlreadyTrackedIsUpdatedNeverTrackedAgain()
        {
            var h = new Recorder(req => req.Method == HttpMethod.Get ? Json(Envelope) : Json("{}"));
            var p = new YamtrackProvider(new HttpClient(h));

            // 550 is in the envelope above, so it is already tracked.
            var pushed = await p.PushRatingsAsync(ConnWith(), new[] { Rating(550) }, CancellationToken.None);

            Assert.Equal(1, pushed);
            Assert.DoesNotContain(h.Calls, c => c.Method == "POST");
            var patch = Assert.Single(h.Calls, c => c.Method == "PATCH");
            Assert.Contains("/api/v1/media/movie/tmdb/550/", patch.Url);
        }

        [Fact]
        public async Task SomethingNotTrackedIsCreatedOnceWithAScoreAndCompletedStatus()
        {
            var h = new Recorder(req => req.Method == HttpMethod.Get ? Json(EmptyEnvelope) : Json("{}", HttpStatusCode.Created));
            var p = new YamtrackProvider(new HttpClient(h));

            var pushed = await p.PushRatingsAsync(ConnWith(), new[] { Rating(99, 3.5) }, CancellationToken.None);

            Assert.Equal(1, pushed);
            var post = Assert.Single(h.Calls, c => c.Method == "POST");
            Assert.Contains("\"media_id\":\"99\"", post.Body);   // a string, per the schema
            Assert.Contains("\"source\":\"tmdb\"", post.Body);
            Assert.Contains("\"score\":7", post.Body);           // 3.5 stars, not rounded away
            Assert.Contains("\"status\":3", post.Body);          // Completed, not Planning
        }

        [Fact]
        public async Task TwoFilmsAreReadOncePerTypeNotOncePerFilm()
        {
            // The read is what makes the push safe, so it must not cost a
            // request per rating on a large library.
            var h = new Recorder(req => req.Method == HttpMethod.Get ? Json(EmptyEnvelope) : Json("{}", HttpStatusCode.Created));
            var p = new YamtrackProvider(new HttpClient(h));

            await p.PushRatingsAsync(ConnWith(), new[] { Rating(1), Rating(2), Rating(3) }, CancellationToken.None);

            Assert.Equal(1, h.Calls.Count(c => c.Method == "GET"));
            Assert.Equal(3, h.Calls.Count(c => c.Method == "POST"));
        }

        [Fact]
        public async Task A409MeansItWasAlreadyThereSoItIsUpdatedNotLost()
        {
            var h = new Recorder(req => req.Method == HttpMethod.Get  ? Json(EmptyEnvelope)
                                      : req.Method == HttpMethod.Post ? Json("{\"detail\":\"Conflict.\"}", HttpStatusCode.Conflict)
                                      : Json("{}"));
            var p = new YamtrackProvider(new HttpClient(h));

            var pushed = await p.PushRatingsAsync(ConnWith(), new[] { Rating(42) }, CancellationToken.None);

            Assert.Equal(1, pushed);
            Assert.Single(h.Calls, c => c.Method == "POST");
            Assert.Single(h.Calls, c => c.Method == "PATCH");
        }

        [Fact]
        public void HalfStarsSurviveTheRoundTrip()
        {
            Assert.Equal(7, YamtrackProvider.ToScore(3.5));
            Assert.Equal(3.5, YamtrackProvider.FromScore(7));
            Assert.Equal(10, YamtrackProvider.ToScore(5));
            Assert.Equal(5, YamtrackProvider.FromScore(10));
        }

        // =====================================================================
        // PullRatingsAsync
        // =====================================================================

        [Fact]
        public async Task TheEnvelopeIsReadRatherThanTreatedAsUnparseable()
        {
            var h = new Recorder(_ => Json(Envelope));
            var p = new YamtrackProvider(new HttpClient(h));

            var pulled = await p.PullRatingsAsync(ConnWith(), CancellationToken.None);

            // Two media types are read, each returning the one row.
            Assert.Equal(2, pulled.Count);
            var first = pulled[0];
            Assert.Equal(550, first.Tmdb);            // item.media_id, a string in the schema
            Assert.Equal("Fight Club", first.Title);  // item.title, not media.title
            Assert.Equal(4.0, first.Stars);           // score 8 -> 4 stars
        }

        [Fact]
        public async Task AnUnreadableResponseThrowsInsteadOfReportingAnEmptyLibrary()
        {
            // THE bug: returning an empty list here is what told the caller to
            // create everything, over and over.
            var h = new Recorder(_ => Json("<html>gateway error</html>"));
            var p = new YamtrackProvider(new HttpClient(h));

            await Assert.ThrowsAsync<InvalidOperationException>(
                () => p.PullRatingsAsync(ConnWith(), CancellationToken.None));
        }

        // --------------------------------------------------------------------
        // What the user is actually told.
        //
        // The sync status line shows provider.error verbatim, so the exception
        // message IS the user interface here. A real Yamtrack was stood up to
        // find out what the common failure looks like, and it turned out to be
        // a 404 on every /api/ route: the published build ships no REST API at
        // all. "404 (Not Found)" sends somebody hunting for a typo in a URL
        // that is perfectly correct.
        // --------------------------------------------------------------------

        [Fact]
        public async Task A404SaysTheBuildHasNoApiRatherThanJustNotFound()
        {
            var h = new Recorder(_ => Json("<html>not found</html>", HttpStatusCode.NotFound));
            var p = new YamtrackProvider(new HttpClient(h));

            var ex = await Assert.ThrowsAsync<InvalidOperationException>(
                () => p.PullRatingsAsync(ConnWith(), CancellationToken.None));

            Assert.Contains("no Yamtrack API", ex.Message, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("not part of a released Yamtrack", ex.Message, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("http://yamtrack.local", ex.Message, StringComparison.Ordinal);
        }

        [Fact]
        public async Task ARejectedTokenSaysSoInsteadOfNamingTheApi()
        {
            var h = new Recorder(_ => Json("{\"detail\":\"nope\"}", HttpStatusCode.Unauthorized));
            var p = new YamtrackProvider(new HttpClient(h));

            var ex = await Assert.ThrowsAsync<InvalidOperationException>(
                () => p.PullRatingsAsync(ConnWith(), CancellationToken.None));

            Assert.Contains("refused the API token", ex.Message, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("no Yamtrack API", ex.Message, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task A404OnTheReadMeansNothingIsWritten()
        {
            // The whole point of failing loud: #35's damage was done by WRITES
            // that followed a read the provider had quietly given up on.
            var h = new Recorder(_ => Json("<html>not found</html>", HttpStatusCode.NotFound));
            var p = new YamtrackProvider(new HttpClient(h));

            await Assert.ThrowsAsync<InvalidOperationException>(
                () => p.PushRatingsAsync(ConnWith(), new[] { Rating(550) }, CancellationToken.None));

            Assert.DoesNotContain(h.Calls, c => c.Method == HttpMethod.Post.Method || c.Method == "PATCH");
        }

        [Fact]
        public async Task PullRatingsAsync_ParsesMoviesAndShows()
        {
            var movieJson = EnvelopeOf("""
            {"id":1,"score":8,"status":3,
             "item":{"media_id":"27205","source":"tmdb","media_type":"movie","title":"Inception"}}
            """);

            var tvJson = EnvelopeOf("""
            {"id":2,"score":6,"status":3,
             "item":{"media_id":"1396","source":"tmdb","media_type":"tv","title":"Breaking Bad"}}
            """);

            var client = MakeClient(req =>
            {
                if (req.RequestUri!.PathAndQuery.Contains("/media/movie/"))
                    return Json(movieJson);
                if (req.RequestUri.PathAndQuery.Contains("/media/tv/"))
                    return Json(tvJson);
                return Json(EmptyEnvelope);
            });

            var provider = new YamtrackProvider(client);
            var ratings  = await provider.PullRatingsAsync(ConnWith(), CancellationToken.None);

            Assert.Equal(2, ratings.Count);

            var movie = ratings[0];
            Assert.Equal("movie",     movie.MediaType);
            Assert.Equal(27205,       movie.Tmdb);
            Assert.Equal(4.0,         movie.Stars);   // score 8 → 4.0
            Assert.Equal("Inception", movie.Title);
            // Yamtrack's item schema has no year, so there is nothing to map.
            // Matching falls back to the Tmdb id, which is why it is required.
            Assert.Null(movie.Year);

            var show = ratings[1];
            Assert.Equal("show",         show.MediaType);
            Assert.Equal(1396,           show.Tmdb);
            Assert.Equal(3.0,            show.Stars);    // score 6 → 3.0
            Assert.Equal("Breaking Bad", show.Title);
        }

        [Fact]
        public async Task PullRatingsAsync_SkipsNullScoreItems()
        {
            var movieJson = EnvelopeOf("""
            {"id":1,"score":null,"status":0,
             "item":{"media_id":"27205","source":"tmdb","media_type":"movie","title":"Not Yet Rated"}},
            {"id":2,"score":9,"status":3,
             "item":{"media_id":"550","source":"tmdb","media_type":"movie","title":"Fight Club"}}
            """);

            var client = MakeClient(req =>
            {
                if (req.RequestUri!.PathAndQuery.Contains("/media/movie/"))
                    return Json(movieJson);
                return Json(EmptyEnvelope);
            });

            var provider = new YamtrackProvider(client);
            var ratings  = await provider.PullRatingsAsync(ConnWith(), CancellationToken.None);

            // Only the rated item is returned
            Assert.Single(ratings);
            Assert.Equal("Fight Club", ratings[0].Title);
            Assert.Equal(4.5, ratings[0].Stars);  // score 9 → 4.5
        }

        [Fact]
        public async Task PullRatingsAsync_ReturnsEmpty_WhenNullBaseUrl()
        {
            int callCount = 0;
            var client   = MakeClient(_ => { callCount++; return Json(EmptyEnvelope); });
            var provider = new YamtrackProvider(client);
            var conn     = new ProviderConnection { BaseUrl = null, ApiToken = "tok" };

            var ratings = await provider.PullRatingsAsync(conn, CancellationToken.None);

            Assert.Empty(ratings);
            Assert.Equal(0, callCount);
        }

        [Fact]
        public async Task PullRatingsAsync_ReturnsEmpty_WhenNullApiToken()
        {
            int callCount = 0;
            var client   = MakeClient(_ => { callCount++; return Json(EmptyEnvelope); });
            var provider = new YamtrackProvider(client);
            var conn     = new ProviderConnection { BaseUrl = "http://yamtrack.local", ApiToken = null };

            var ratings = await provider.PullRatingsAsync(conn, CancellationToken.None);

            Assert.Empty(ratings);
            Assert.Equal(0, callCount);
        }

        [Fact]
        public async Task PullRatingsAsync_NullTmdb_WhenSourceIsNotTmdb()
        {
            // Items tracked from a source other than tmdb have no Tmdb id to
            // match on, so it stays null rather than borrowing the other id.
            var movieJson = EnvelopeOf("""
            {"id":1,"score":7,"status":3,
             "item":{"media_id":"12345","source":"mal","media_type":"movie","title":"Some Movie"}}
            """);

            var client = MakeClient(req =>
            {
                if (req.RequestUri!.PathAndQuery.Contains("/media/movie/"))
                    return Json(movieJson);
                return Json(EmptyEnvelope);
            });

            var provider = new YamtrackProvider(client);
            var ratings  = await provider.PullRatingsAsync(ConnWith(), CancellationToken.None);

            Assert.Single(ratings);
            Assert.Null(ratings[0].Tmdb);
        }
    }
}
