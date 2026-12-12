using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Xml.Linq;
using Jellyfin.Data.Enums;
using Jellyfin.Plugin.InternalRating.Data;
using Jellyfin.Plugin.InternalRating.Models;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.InternalRating.Letterboxd
{
    /// <summary>
    /// Core Letterboxd sync logic: parses CSV exports and RSS feeds, matches
    /// films against the Jellyfin library by (title, year), and writes the
    /// resulting ratings through the existing RatingRepository.
    /// </summary>
    public sealed class LetterboxdSyncService
    {
        // Letterboxd's anti-bot returns 403 to the default System.Net.Http
        // User-Agent on the watchlist RSS and likes endpoints (the favourites
        // page is more lenient). Set a real browser UA so we get HTML/RSS
        // back instead of a 403. Also send a sane Accept header so the
        // RSS endpoint returns XML instead of redirecting to HTML.
        private static readonly HttpClient _http = CreateHttp();
        private static HttpClient CreateHttp()
        {
            var http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
            http.DefaultRequestHeaders.UserAgent.ParseAdd(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36");
            http.DefaultRequestHeaders.Accept.ParseAdd("application/rss+xml,application/xml,text/html;q=0.9,*/*;q=0.8");
            http.DefaultRequestHeaders.AcceptLanguage.ParseAdd("en-US,en;q=0.9");
            return http;
        }

        private readonly RatingRepository _ratingRepo;
        private readonly LetterboxdSettingsRepository _settingsRepo;
        private readonly FlareSolverrClient _solver;
        private readonly UserInteractionsRepository _interactions;
        private readonly DiaryRepository _diaryRepo;
        private readonly ILibraryManager _libraryManager;
        private readonly ILogger<LetterboxdSyncService> _logger;
        private readonly LetterboxdPendingStore? _pending;

        public LetterboxdSyncService(
            RatingRepository ratingRepo,
            LetterboxdSettingsRepository settingsRepo,
            UserInteractionsRepository interactions,
            DiaryRepository diaryRepo,
            ILibraryManager libraryManager,
            ILogger<LetterboxdSyncService> logger,
            LetterboxdPendingStore? pending = null)
        {
            _ratingRepo     = ratingRepo;
            _settingsRepo   = settingsRepo;
            _solver         = new FlareSolverrClient(logger);
            _interactions   = interactions;
            _diaryRepo      = diaryRepo;
            _libraryManager = libraryManager;
            _logger         = logger;
            _pending        = pending;
        }

        /// <summary>
        /// Whether unmatched rows should be queued for a later retry (issue #25).
        /// Server-wide and admin-controlled, so it is read fresh on every import
        /// rather than cached — an admin toggling it takes effect on the next
        /// import without a restart.
        ///
        /// Null-safe on both sides: Plugin.Instance is null in unit tests, and
        /// the store is an optional dependency for the same reason.
        /// </summary>
        private bool RetainUnmatched =>
            _pending != null && (Plugin.Instance?.Configuration?.RetainUnmatchedLetterboxdRows ?? false);

        /// <summary>
        /// Parks a batch of unmatched rows for a later retry. One write per CSV,
        /// not per row — an import against a small library can leave thousands of
        /// rows unmatched, and a file write each would dominate the import.
        ///
        /// Never throws: a failure to queue is strictly worse than the old
        /// behaviour only in that the rows stay lost, so it is logged and
        /// swallowed rather than failing an import that otherwise succeeded.
        /// </summary>
        private async Task<int> QueueUnmatchedAsync(
            string userId, List<(string Normalized, LetterboxdPendingRow Row)> rows)
        {
            if (!RetainUnmatched || rows.Count == 0) return 0;
            try
            {
                var queued = await _pending!.MergeAsync(userId, rows).ConfigureAwait(false);
                if (queued > 0)
                    _logger.LogInformation("[StarTrack] Queued {N} unmatched Letterboxd rows for future retry", queued);
                return queued;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "[StarTrack] Could not queue unmatched Letterboxd rows — continuing");
                return 0;
            }
        }

        // ============================================================= //
        // CSV IMPORT
        // ============================================================= //

        /// <summary>
        /// Imports ratings from a Letterboxd ratings.csv file.
        /// Expected columns: Date, Name, Year, Letterboxd URI, Rating.
        /// </summary>
        public Task<LetterboxdImportResult> ImportCsvAsync(
            string userId, string userName, Stream csvStream)
        {
            return ImportCsvAsync(userId, userName, csvStream, null);
        }

        /// <summary>
        /// Overload that accepts a pre-built MovieLookup so the ZIP
        /// importer can reuse the same library index across ratings,
        /// watchlist, and likes in a single request.
        /// </summary>
        internal async Task<LetterboxdImportResult> ImportCsvAsync(
            string userId, string userName, Stream csvStream, MovieLookup? prebuiltLookup)
        {
            var result = new LetterboxdImportResult();
            List<Dictionary<string, string>> rows;

            try
            {
                using var reader = new StreamReader(csvStream, Encoding.UTF8);
                var content = await reader.ReadToEndAsync().ConfigureAwait(false);
                rows = ParseCsv(content);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[StarTrack] Failed to read Letterboxd CSV");
                result.Error = "Could not read CSV file: " + ex.Message;
                return result;
            }

            _logger.LogInformation("[StarTrack] Letterboxd CSV import: {N} rows", rows.Count);

            // Build the in-memory movie lookup ONCE per import instead of
            // running a separate library query per row. Much faster, and
            // avoids any quirks with InternalItemsQuery.Years filtering.
            // If the ZIP importer already built a lookup for this request,
            // reuse it so we don't hit the library multiple times.
            var lookup = prebuiltLookup ?? BuildMovieLookup();
            result.LibraryMovieCount = lookup.TotalMovies;
            _logger.LogInformation("[StarTrack] Letterboxd import: library has {N} movies indexed for matching", lookup.TotalMovies);

            // Rows that match nothing are collected here and queued in one write
            // at the end, rather than a file write per unmatched row.
            var unmatchedRows = new List<(string, LetterboxdPendingRow)>();

            foreach (var row in rows)
            {
                var name   = GetCol(row, "Name", "Title", "Film");
                var yearS  = GetCol(row, "Year");
                var rating = GetCol(row, "Rating");
                var dateS  = GetCol(row, "Date");

                if (string.IsNullOrWhiteSpace(name))
                {
                    result.Skipped++;
                    continue;
                }

                if (string.IsNullOrWhiteSpace(rating) || !double.TryParse(rating, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var stars))
                {
                    result.Skipped++;
                    continue;
                }

                // Clamp to StarTrack's 0.5..5 scale
                if (stars < 0.5) stars = 0.5;
                if (stars > 5)   stars = 5;

                int? year = null;
                if (int.TryParse(yearS, out var y)) year = y;

                // Use the Letterboxd Date column as the RatedAt timestamp so
                // imported ratings keep their original chronology and sort
                // correctly. Without this, every imported rating clusters at
                // DateTime.UtcNow and the Newest-rated sort returns junk.
                //
                // Parsed before the library match, not after, because an
                // unmatched row carries this timestamp into the pending queue —
                // a rating that lands months from now still has to sort by when
                // it was actually made on Letterboxd.
                DateTime? ratedAt = null;
                if (!string.IsNullOrWhiteSpace(dateS) &&
                    DateTime.TryParse(dateS, System.Globalization.CultureInfo.InvariantCulture,
                                      System.Globalization.DateTimeStyles.AssumeUniversal, out var parsedDate))
                {
                    ratedAt = parsedDate.ToUniversalTime();
                }

                var matched = lookup.Find(name, year, out var ambiguous);
                if (matched == null)
                {
                    if (ambiguous) result.Ambiguous++;
                    else           result.Unmatched++;
                    if (result.UnmatchedTitles.Count < 100)
                        result.UnmatchedTitles.Add($"{name}{(year.HasValue ? $" ({year})" : "")}");
                    _logger.LogDebug("[StarTrack] Letterboxd unmatched: '{Name}' ({Year}) -> normalized '{Norm}'",
                        name, year, NormalizeTitle(name));

                    if (RetainUnmatched)
                    {
                        unmatchedRows.Add((NormalizeTitle(name), new LetterboxdPendingRow
                        {
                            Kind   = LetterboxdPendingKind.Rating,
                            Name   = name,
                            Year   = year,
                            Rating = stars,
                            Date   = ratedAt
                        }));
                    }
                    continue;
                }

                // Check if already rated by this user — counts as Update vs Imported.
                // With duplicate copies in the library, the one the user already
                // rated is the one this rating belongs to.
                var existing = await _ratingRepo.GetRatingsAsync(matched.Id.ToString("N")).ConfigureAwait(false);
                var mine     = existing.UserRatings?.FirstOrDefault(r => r.UserId == userId);
                if (mine == null)
                {
                    foreach (var twin in lookup.SameFilm(matched))
                    {
                        var twinRatings = await _ratingRepo.GetRatingsAsync(twin.Id.ToString("N")).ConfigureAwait(false);
                        var twinMine = twinRatings.UserRatings?.FirstOrDefault(r => r.UserId == userId);
                        if (twinMine != null) { matched = twin; existing = twinRatings; mine = twinMine; break; }
                    }
                }
                var userHad  = mine != null;

                // An import carries a score and maybe a date. It must not wipe
                // what it does not carry: the review the user wrote here, and the
                // timestamp of when they actually rated it. Saving a fresh record
                // used to do both — on a real server, an import that "updated"
                // 54 ratings stamped every one of them with today's date and
                // dropped their reviews, and the media page, sorted by when you
                // rated, went alphabetical.
                // A date the full sync only ESTIMATED from the list order (see
                // RenderRatingsCsv) is good enough to place a new rating in time,
                // not good enough to move one the user already has.
                var estimated = string.Equals(GetCol(row, "Date Source"), "estimate", StringComparison.OrdinalIgnoreCase);
                if (userHad && estimated) ratedAt = null;
                if (userHad && Math.Abs(mine!.Stars - stars) < 0.01 && (ratedAt == null || mine.RatedAt.Date == ratedAt.Value.Date))
                {
                    result.Skipped++;          // already exactly this; nothing to write
                    continue;
                }
                var keepReview  = userHad ? mine!.Review : null;
                var keepRatedAt = ratedAt ?? (userHad ? mine!.RatedAt : (DateTime?)null);
                await _ratingRepo.SaveRatingAsync(matched.Id.ToString("N"), userId, userName, stars, keepReview, keepRatedAt).ConfigureAwait(false);

                if (userHad) result.Updated++;
                else         result.Imported++;
            }

            result.PendingQueued += await QueueUnmatchedAsync(userId, unmatchedRows).ConfigureAwait(false);

            _logger.LogInformation("[StarTrack] Letterboxd CSV import done: library={L}, rows={R}, imported={I}, updated={U}, unmatched={N}, ambiguous={A}, queued={Q}",
                result.LibraryMovieCount, rows.Count, result.Imported, result.Updated, result.Unmatched, result.Ambiguous, result.PendingQueued);

            await _settingsRepo.SetSyncStateAsync(userId, null, DateTime.UtcNow, result.Imported + result.Updated, result.Unmatched).ConfigureAwait(false);
            return result;
        }

        /// <summary>
        /// Imports a Letterboxd watchlist.csv (columns: Date, Name, Year,
        /// Letterboxd URI) into the user's StarTrack watchlist. Same
        /// title+year matching as the ratings importer — films not in the
        /// library are skipped silently and counted.
        /// </summary>
        internal async Task<(int added, int skipped)> ImportWatchlistCsvAsync(
            string userId, Stream csvStream, MovieLookup lookup)
        {
            int added = 0, alreadyOn = 0, notInLib = 0;
            List<Dictionary<string, string>> rows;
            try
            {
                using var reader = new StreamReader(csvStream, Encoding.UTF8);
                var content = await reader.ReadToEndAsync().ConfigureAwait(false);
                rows = ParseCsv(content);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[StarTrack] Letterboxd watchlist CSV read failed");
                return (0, 0);
            }

            var unmatchedRows = new List<(string, LetterboxdPendingRow)>();
            foreach (var row in rows)
            {
                var name  = GetCol(row, "Name", "Title", "Film");
                var yearS = GetCol(row, "Year");
                if (string.IsNullOrWhiteSpace(name)) { notInLib++; continue; }
                int? year = int.TryParse(yearS, out var y) ? y : null;

                var matched = lookup.Find(name, year, out _);
                if (matched == null)
                {
                    notInLib++;
                    if (RetainUnmatched)
                    {
                        unmatchedRows.Add((NormalizeTitle(name), new LetterboxdPendingRow
                        {
                            Kind = LetterboxdPendingKind.Watchlist,
                            Name = name,
                            Year = year
                        }));
                    }
                    continue;
                }

                var itemIdStr = matched.Id.ToString("N");
                if (await _interactions.AddToWatchlistAsync(userId, itemIdStr).ConfigureAwait(false))
                    added++;
                else
                    alreadyOn++;
            }

            await QueueUnmatchedAsync(userId, unmatchedRows).ConfigureAwait(false);

            _logger.LogInformation("[StarTrack] Letterboxd watchlist import: rows={R}, added={A}, alreadyOnWatchlist={O}, notInLibrary={N}",
                rows.Count, added, alreadyOn, notInLib);
            return (added, alreadyOn + notInLib);
        }

        /// <summary>
        /// Imports a Letterboxd likes.csv (columns: Date, Name, Year,
        /// Letterboxd URI) into the user's StarTrack liked-films list.
        /// </summary>
        internal async Task<(int added, int skipped)> ImportLikesCsvAsync(
            string userId, Stream csvStream, MovieLookup lookup)
        {
            int added = 0, alreadyOn = 0, notInLib = 0;
            List<Dictionary<string, string>> rows;
            try
            {
                using var reader = new StreamReader(csvStream, Encoding.UTF8);
                var content = await reader.ReadToEndAsync().ConfigureAwait(false);
                rows = ParseCsv(content);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[StarTrack] Letterboxd likes CSV read failed");
                return (0, 0);
            }

            var unmatchedRows = new List<(string, LetterboxdPendingRow)>();
            foreach (var row in rows)
            {
                var name  = GetCol(row, "Name", "Title", "Film");
                var yearS = GetCol(row, "Year");
                if (string.IsNullOrWhiteSpace(name)) { notInLib++; continue; }
                int? year = int.TryParse(yearS, out var y) ? y : null;
                // likes/films.csv carries the day the like was made.
                DateTime? likedAt = DateTime.TryParse(GetCol(row, "Date"), System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal, out var ld) ? ld : null;

                var matched = lookup.Find(name, year, out _);
                if (matched == null)
                {
                    notInLib++;
                    if (RetainUnmatched)
                    {
                        unmatchedRows.Add((NormalizeTitle(name), new LetterboxdPendingRow
                        {
                            Kind = LetterboxdPendingKind.Like,
                            Name = name,
                            Year = year
                        }));
                    }
                    continue;
                }

                var itemIdStr = matched.Id.ToString("N");
                if (await _interactions.AddLikeAsync(userId, itemIdStr, likedAt).ConfigureAwait(false))
                    added++;
                else
                    alreadyOn++;
            }

            await QueueUnmatchedAsync(userId, unmatchedRows).ConfigureAwait(false);

            _logger.LogInformation("[StarTrack] Letterboxd likes import: rows={R}, added={A}, alreadyLiked={O}, notInLibrary={N}",
                rows.Count, added, alreadyOn, notInLib);
            return (added, alreadyOn + notInLib);
        }

        /// <summary>
        /// Imports Letterboxd diary.csv — the chronological journal with
        /// one row per watch (including rewatches). Columns of interest:
        /// Date, Name, Year, Letterboxd URI, Rating, Rewatch, Tags, Watched Date.
        /// The Watched Date column is what we use for the diary entry
        /// timestamp since Date is just when the row was entered on
        /// Letterboxd.
        /// </summary>
        internal async Task<int> ImportDiaryCsvAsync(
            string userId, Stream csvStream, MovieLookup lookup)
        {
            List<Dictionary<string, string>> rows;
            try
            {
                using var reader = new StreamReader(csvStream, Encoding.UTF8);
                var content = await reader.ReadToEndAsync().ConfigureAwait(false);
                rows = ParseCsv(content);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[StarTrack] Letterboxd diary CSV read failed");
                return 0;
            }

            var entries = new List<Models.DiaryEntry>();
            var unmatchedRows = new List<(string, LetterboxdPendingRow)>();
            foreach (var row in rows)
            {
                var name    = GetCol(row, "Name", "Title", "Film");
                var yearS   = GetCol(row, "Year");
                var ratingS = GetCol(row, "Rating");
                var rewatchS = GetCol(row, "Rewatch");
                var watchedS = GetCol(row, "Watched Date", "WatchedDate", "Date");
                var review  = GetCol(row, "Review");

                if (string.IsNullOrWhiteSpace(name)) continue;
                int? year = int.TryParse(yearS, out var y) ? y : null;

                // Rating, watched date and rewatch flag are all parsed before the
                // library match: an unmatched diary row carries every one of them
                // into the pending queue, and the watched date is part of its
                // identity there (rewatches are separate entries).
                double? stars = null;
                if (!string.IsNullOrWhiteSpace(ratingS) &&
                    double.TryParse(ratingS, System.Globalization.NumberStyles.Float,
                                    System.Globalization.CultureInfo.InvariantCulture, out var st))
                {
                    stars = Math.Clamp(st, 0.5, 5.0);
                }

                DateTime watched;
                if (!DateTime.TryParse(watchedS, System.Globalization.CultureInfo.InvariantCulture,
                                       System.Globalization.DateTimeStyles.AssumeUniversal, out watched))
                {
                    watched = DateTime.UtcNow;
                }
                watched = watched.ToUniversalTime();

                var isRewatch = string.Equals(rewatchS, "Yes", StringComparison.OrdinalIgnoreCase) ||
                                string.Equals(rewatchS, "true", StringComparison.OrdinalIgnoreCase);
                var reviewText = string.IsNullOrWhiteSpace(review) ? null : review.Trim();

                var matched = lookup.Find(name, year, out _);
                if (matched == null)
                {
                    if (RetainUnmatched)
                    {
                        unmatchedRows.Add((NormalizeTitle(name), new LetterboxdPendingRow
                        {
                            Kind    = LetterboxdPendingKind.Diary,
                            Name    = name,
                            Year    = year,
                            Rating  = stars,
                            Date    = watched,
                            Rewatch = isRewatch,
                            Review  = reviewText
                        }));
                    }
                    continue;
                }

                entries.Add(new Models.DiaryEntry
                {
                    ItemId    = matched.Id.ToString("N"),
                    WatchedAt = watched,
                    Stars     = stars,
                    Review    = reviewText,
                    Rewatch   = isRewatch
                });
            }

            await QueueUnmatchedAsync(userId, unmatchedRows).ConfigureAwait(false);

            var added = await _diaryRepo.ImportEntriesAsync(userId, entries).ConfigureAwait(false);
            _logger.LogInformation("[StarTrack] Letterboxd diary import: added {N} entries (of {T} rows)", added, entries.Count);
            return added;
        }

        /// <summary>
        /// GET a Letterboxd page that Cloudflare may challenge.
        ///
        /// Order of attempts, cheapest first:
        ///   1. If the server already holds a clearance (UA + cookies that a
        ///      real browser earned), present it. Cloudflare binds cf_clearance
        ///      to (IP, UA), and we are the same IP, so this usually just works
        ///      and costs one plain request.
        ///   2. Otherwise a plain request. Some pages are not challenged at all.
        ///   3. On a challenge, if FlareSolverr is configured, have it solve the
        ///      page in a real browser. Keep the clearance it earned for next
        ///      time, and use the page body it returned now.
        ///   4. With no solver (or a solver that failed), close the gate: stop
        ///      asking for six hours and say so once — not per user per tick,
        ///      which is what produced 1,600 identical log lines in three days.
        ///
        /// Returns the body, or null when skipped, challenged-and-unsolvable, or
        /// failed for an ordinary reason.
        /// </summary>
        private async Task<string?> FetchGatedAsync(string url, string what, string letterboxdUsername, bool force = false)
        {
            var solverConfigured = FlareSolverrClient.IsConfigured;

            // Two different pauses, two different meanings:
            //   - the six-hour gate: Cloudflare challenged and there is no solver.
            //     Nothing will change in the next ten minutes; don't ask.
            //   - the five-minute solver pause: the solver itself failed (timed
            //     out, busy). Transient. Don't hammer it, but don't write the
            //     day off either.
            // Either yields to `force`: a person pressing a button is explicit
            // intent and gets a real attempt, whatever the scheduler concluded.
            if (!force && (LetterboxdFeedGate.IsClosed || (solverConfigured && LetterboxdFeedGate.SolverPaused)))
                return null;

            try
            {
                // ---- 1 & 2: plain request, with the clearance if we have one ----
                var clearance = LetterboxdClearance.Current;
                using (var req = new HttpRequestMessage(HttpMethod.Get, url))
                {
                    if (clearance != null)
                    {
                        req.Headers.TryAddWithoutValidation("User-Agent", clearance.Value.UserAgent);
                        req.Headers.TryAddWithoutValidation("Cookie", clearance.Value.CookieHeader);
                    }

                    using var resp = await _http.SendAsync(req).ConfigureAwait(false);

                    if (!LetterboxdFeedGate.IsChallenge(resp))
                    {
                        if (!resp.IsSuccessStatusCode)
                        {
                            _logger.LogWarning("[StarTrack] {What} fetch failed for {User}: HTTP {Code}", what, letterboxdUsername, (int)resp.StatusCode);
                            return null;
                        }
                        var body = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                        if (LetterboxdFeedGate.ChallengeCount > 0)
                        {
                            LetterboxdFeedGate.NoteSuccess();
                            _logger.LogInformation("[StarTrack] Letterboxd watchlist/likes feeds are reachable again; resuming.");
                        }
                        return body;
                    }

                    // Challenged. If we were presenting a clearance, it has expired.
                    if (clearance != null) LetterboxdClearance.Drop();
                }

                // ---- 3: solve it ----
                if (solverConfigured)
                {
                    var solved = await _solver.GetAsync(url).ConfigureAwait(false);
                    if (solved != null && solved.Status is >= 200 and < 300)
                    {
                        LetterboxdClearance.Set(solved);
                        LetterboxdFeedGate.NoteSolverSuccess();
                        if (LetterboxdFeedGate.ChallengeCount > 0) LetterboxdFeedGate.NoteSuccess();
                        _logger.LogInformation("[StarTrack] Cloudflare challenge on {Url} solved via FlareSolverr; clearance cached for later requests.", url);
                        return solved.Body;
                    }

                    // The solver failed — a transient condition, not Cloudflare's
                    // verdict. Five minutes, not six hours, and NOT the shared gate.
                    var why = _solver.LastError ?? (solved != null ? "HTTP " + solved.Status : "no response");
                    LetterboxdFeedGate.NoteSolverFailure(why);
                    _logger.LogWarning("[StarTrack] FlareSolverr could not get {Url} ({Why}); pausing solver-backed feeds for {Min} minutes.",
                        url, why, (int)LetterboxdFeedGate.SolverBackoffPeriod.TotalMinutes);
                    return null;
                }

                // ---- 4: no solver — back off for real ----
                if (LetterboxdFeedGate.NoteChallenge())
                {
                    _logger.LogInformation(
                        "[StarTrack] Letterboxd is challenging automated requests for watchlist and likes feeds " +
                        "(Cloudflare JS challenge on {Url}). These cannot be read by a server; pausing them for {Hours}h and re-probing after. " +
                        "Diary sync is unaffected. Configure a FlareSolverr URL in the StarTrack settings to get through.",
                        url, (int)LetterboxdFeedGate.BackoffPeriod.TotalHours);
                }
                return null;
            }
            catch (Exception ex)
            {
                _logger.LogWarning("[StarTrack] {What} fetch failed for {User}: {Msg}", what, letterboxdUsername, ex.Message);
                return null;
            }
        }

        // ------------------------------------------------------------------ //
        // Letterboxd poster lists (watchlist, likes)
        // ------------------------------------------------------------------ //

        /// <summary>One film from a Letterboxd poster grid.</summary>
        internal readonly record struct LetterboxdListItem(string Title, int? Year, string Slug);

        // Letterboxd's 2025 poster markup. Every poster is a React island:
        //   <div class="react-component" data-component-class="LazyPoster"
        //        data-item-name="Spider-Man: Beyond the Spider-Verse (2027)"
        //        data-item-slug="spider-man-beyond-the-spider-verse" ...>
        // The name carries the year in parentheses; the slug is Letterboxd's
        // stable film key. Attribute order is not guaranteed, so each is
        // captured independently from the tag.
        private static readonly System.Text.RegularExpressions.Regex PosterTag = new(
            "<div\\b[^>]*\\bdata-item-slug=\"[^\"]+\"[^>]*>",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.Compiled);
        private static readonly System.Text.RegularExpressions.Regex AttrSlug = new(
            "\\bdata-item-slug=\"([^\"]+)\"", System.Text.RegularExpressions.RegexOptions.Compiled);
        private static readonly System.Text.RegularExpressions.Regex AttrName = new(
            "\\bdata-item-name=\"([^\"]*)\"", System.Text.RegularExpressions.RegexOptions.Compiled);
        private static readonly System.Text.RegularExpressions.Regex TrailingYear = new(
            "^(.*?)\\s*\\((\\d{4})\\)\\s*$", System.Text.RegularExpressions.RegexOptions.Compiled);

        /// <summary>
        /// Parse every film poster on a Letterboxd list page (watchlist, likes,
        /// any poster grid). Replaces two older readers: the watchlist RSS,
        /// which Letterboxd has removed (it now 404s behind the challenge), and
        /// an alt-text scrape of the likes page that predates the React
        /// markup and captured no year. Duplicates are collapsed on slug.
        /// </summary>
        internal static List<LetterboxdListItem> ParsePosterList(string html)
        {
            var items = new List<LetterboxdListItem>();
            if (string.IsNullOrEmpty(html)) return items;
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (System.Text.RegularExpressions.Match tag in PosterTag.Matches(html))
            {
                var slug = AttrSlug.Match(tag.Value).Groups[1].Value;
                if (slug.Length == 0 || !seen.Add(slug)) continue;

                var rawName = System.Net.WebUtility.HtmlDecode(AttrName.Match(tag.Value).Groups[1].Value).Trim();
                if (rawName.Length == 0) continue;

                string title = rawName; int? year = null;
                var ym = TrailingYear.Match(rawName);
                if (ym.Success)
                {
                    title = ym.Groups[1].Value.Trim();
                    if (int.TryParse(ym.Groups[2].Value, out var y)) year = y;
                }
                items.Add(new LetterboxdListItem(title, year, slug));
            }
            return items;
        }

        /// <summary>
        /// Highest page number linked from a list page's pagination, or 1.
        /// Letterboxd links the last page directly, so no need to walk.
        /// </summary>
        internal static int LastPageNumber(string html, string listPath)
            => Pagination(html, listPath).LastPage;

        /// <summary>
        /// The paging of a Letterboxd list page, read from the page itself.
        ///
        /// Letterboxd does not always paginate under the path you asked for:
        /// /{user}/films/ratings/ is served as the films list and pages as
        /// /{user}/films/page/N/, lower-cased. Asking for "ratings/page/N/" found
        /// nothing, so a member's 800 ratings were read as one page of 72.
        /// So: take the page's own paginate links, whatever path they use, and
        /// page with THEIR prefix. Falls back to the requested path.
        /// </summary>
        internal static (int LastPage, string PagePrefix) Pagination(string html, string listPath)
        {
            html ??= string.Empty;
            var block = System.Text.RegularExpressions.Regex.Match(html, "class=\"paginate-pages\"[\\s\\S]*?</ul>", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var scope = block.Success ? block.Value : html;
            var last = 1; string? prefix = null;
            foreach (System.Text.RegularExpressions.Match m in System.Text.RegularExpressions.Regex.Matches(scope, "href=\"([^\"]*?/)page/(\\d+)/\""))
            {
                if (int.TryParse(m.Groups[2].Value, out var n) && n > last) last = n;
                prefix ??= m.Groups[1].Value;
            }
            if (prefix == null)
            {
                // No paginate block: honour links anywhere that use the requested path.
                var rx = new System.Text.RegularExpressions.Regex(System.Text.RegularExpressions.Regex.Escape(listPath) + "page/(\\d+)/", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                foreach (System.Text.RegularExpressions.Match m in rx.Matches(html))
                    if (int.TryParse(m.Groups[1].Value, out var n) && n > last) last = n;
            }
            return (last, prefix ?? listPath);
        }

        /// <summary>
        /// True when the page links an "Older" page after this one. The likes
        /// page has no numbered pagination at all — only Newer/Older — so its
        /// first page names page 2 and nothing else, and a reader that trusts
        /// the highest number it sees stops at 2 with most of the list unread
        /// (a member's 275 likes came back as 144). Walk while there is a next.
        /// </summary>
        internal static bool HasNextPage(string html)
            => !string.IsNullOrEmpty(html) &&
               System.Text.RegularExpressions.Regex.IsMatch(html, "<a\\b[^>]*\\bclass=\"[^\"]*\\bnext\\b[^\"]*\"[^>]*\\bhref=\"[^\"]*?/page/\\d+/\"", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

        // Politeness cap. 28 posters a page, so this is 4,200 films. The first
        // live run hit the previous cap of 25 pages on a real account (exactly
        // 700 read, more existed), so it was too low; a page is one cheap,
        // unchallenged request, so there is no reason to be stingy. Hitting
        // the cap is logged so it can never look like a complete read.
        private const int MaxListPages = 150;

        /// <summary>
        /// Fetch a poster list and all its pages, through the gate. Stops early
        /// on the first page that cannot be read so a mid-list challenge does
        /// not produce a half-empty result that looks complete.
        /// </summary>
        private async Task<List<LetterboxdListItem>> FetchPosterListAsync(string username, string listPath, string what, bool force = false)
        {
            var all = new List<LetterboxdListItem>();
            var basePath = $"/{Uri.EscapeDataString(username)}/{listPath}";
            var first = await FetchGatedAsync(LetterboxdSession.BaseUrl + basePath, what, username, force).ConfigureAwait(false);
            if (first == null) return all;

            all.AddRange(ParsePosterList(first));
            var (reported, prefix) = Pagination(first, basePath);
            var last = Math.Min(reported, MaxListPages);
            if (reported > MaxListPages)
                _logger.LogWarning("[StarTrack] {What} for {User} has {Pages} pages; only the first {Cap} were read.",
                    what, username, reported, MaxListPages);
            if (HasNextPage(first) && last < 2) last = 2;
            for (var page = 2; page <= last; page++)
            {
                var html = await FetchGatedAsync($"{LetterboxdSession.BaseUrl}{prefix}page/{page}/", what, username, force).ConfigureAwait(false);
                if (html == null) break;
                var items = ParsePosterList(html);
                if (items.Count == 0) break;
                all.AddRange(items);
                // Newer/Older-only lists reveal one page at a time.
                if (HasNextPage(html) && last < Math.Min(page + 1, MaxListPages)) last = page + 1;
            }
            return all;
        }

        /// <summary>
        /// Pulls the user's Letterboxd likes into StarTrack likes.
        ///
        /// Letterboxd has no feed for likes, so this reads the /likes/films/
        /// page. That page is Cloudflare-challenged, so without FlareSolverr it
        /// backs off (see FetchGatedAsync). The parser is the same one the
        /// watchlist uses; it replaced an alt-text scrape from before the React
        /// markup, which also never captured the year — so "Heat" matched
        /// whichever Heat the library found first.
        /// </summary>
        /// <param name="likedOn">The likes page has no dates. When the caller
        /// knows when a film was last logged (the full sync has the whole
        /// diary), that date stands in for the like's, keyed by slug, so the
        /// liked page keeps its order instead of a block of "today".</param>
        internal async Task<int> SyncLikesScrapeAsync(string userId, string letterboxdUsername, MovieLookup lookup, bool force = false,
            IReadOnlyDictionary<string, DateTime>? likedOn = null)
        {
            if (string.IsNullOrWhiteSpace(letterboxdUsername)) return 0;

            var items = await FetchPosterListAsync(letterboxdUsername, "likes/films/", "Likes page", force).ConfigureAwait(false);
            if (items.Count == 0) return 0;

            // The page is newest-liked first and carries no dates. Known dates —
            // a like already here, or the diary date the caller passed — anchor
            // the rest, so a new like lands where it belongs instead of "now".
            var have = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
            foreach (var l in await _interactions.GetLikedAsync(userId).ConfigureAwait(false)) have[l.ItemId] = l.LikedAt;
            var matchedIds = new string?[items.Count];
            var known = new DateTime?[items.Count];
            for (var i = 0; i < items.Count; i++)
            {
                var m = lookup.Find(items[i].Title, items[i].Year, out _);
                if (m != null && !have.ContainsKey(m.Id.ToString("N")))
                    m = lookup.SameFilm(m).FirstOrDefault(t => have.ContainsKey(t.Id.ToString("N"))) ?? m;
                matchedIds[i] = m?.Id.ToString("N");
                if (matchedIds[i] != null && have.TryGetValue(matchedIds[i]!, out var mine)) known[i] = mine;
                else if (likedOn != null && likedOn.TryGetValue(items[i].Slug, out var d)) known[i] = d;
            }
            var dates = ListOrderDates.Fill(known, DateTime.UtcNow);

            int added = 0, unmatched = 0;
            for (var i = 0; i < items.Count; i++)
            {
                if (matchedIds[i] == null) { unmatched++; continue; }
                if (await _interactions.AddLikeAsync(userId, matchedIds[i]!, dates[i]).ConfigureAwait(false))
                    added++;
            }
            _logger.LogInformation("[StarTrack] Letterboxd likes sync for {User}: {Total} on Letterboxd, {Added} added, {Unmatched} not in library",
                letterboxdUsername, items.Count, added, unmatched);
            return added;
        }

        /// <summary>
        /// Pulls the user's Letterboxd watchlist into StarTrack's watchlist.
        ///
        /// This used to read /{user}/watchlist/rss/. Letterboxd has removed
        /// that feed — behind the Cloudflare challenge it is a genuine 404 for
        /// every account — which is why watchlist sync "worked before and
        /// stopped". The watchlist PAGE still exists, is public, and (at the
        /// time of writing) is not challenged, so this reads that instead:
        /// every poster on every page, title + year + slug.
        /// </summary>
        internal async Task<int> SyncWatchlistRssAsync(string userId, string letterboxdUsername, MovieLookup lookup, bool force = false)
        {
            if (string.IsNullOrWhiteSpace(letterboxdUsername)) return 0;

            var items = await FetchPosterListAsync(letterboxdUsername, "watchlist/", "Watchlist page", force).ConfigureAwait(false);
            if (items.Count == 0) return 0;

            int added = 0, unmatched = 0;
            foreach (var item in items)
            {
                var matched = lookup.Find(item.Title, item.Year, out _);
                if (matched == null) { unmatched++; continue; }
                if (await _interactions.AddToWatchlistAsync(userId, matched.Id.ToString("N")).ConfigureAwait(false))
                    added++;
            }
            _logger.LogInformation("[StarTrack] Letterboxd watchlist sync for {User}: {Total} on Letterboxd, {Added} added, {Unmatched} not in library",
                letterboxdUsername, items.Count, added, unmatched);
            return added;
        }

        /// <summary>
        /// Reads the user's Letterboxd "favourite films" (their Top 4) from the
        /// profile page and sets them as StarTrack favourites.
        ///
        /// The profile page is Cloudflare-challenged, so this goes through the
        /// gate like the likes page — it was the one Letterboxd read that did
        /// not, and so it failed on every click with a bare "fetch failed". The
        /// favourites are rendered with the same React poster markup as every
        /// other list, so the shared parser reads them, year included; the old
        /// alt-text scrape had no year and matched whichever "Heat" came first.
        /// </summary>
        internal async Task<int> ScrapeLetterboxdFavoritesAsync(string userId, string letterboxdUsername, MovieLookup lookup, bool force = false)
        {
            if (string.IsNullOrWhiteSpace(letterboxdUsername)) return 0;
            var url = $"{LetterboxdSession.BaseUrl}/{Uri.EscapeDataString(letterboxdUsername)}/";
            var html = await FetchGatedAsync(url, "Profile page", letterboxdUsername, force).ConfigureAwait(false);
            if (html == null) return 0;

            // Only the favourites section — the profile also shows recent
            // activity and watchlist teasers in the same poster markup.
            var favIdx = html.IndexOf("id=\"favourites\"", StringComparison.OrdinalIgnoreCase);
            if (favIdx < 0) return 0;
            var favEnd = html.IndexOf("</section>", favIdx, StringComparison.OrdinalIgnoreCase);
            var section = favEnd > favIdx ? html.Substring(favIdx, favEnd - favIdx) : html.Substring(favIdx, Math.Min(12000, html.Length - favIdx));

            var favourites = ParsePosterList(section);
            if (favourites.Count == 0) return 0;

            var ids = new List<string>();
            foreach (var fav in favourites.Take(4))
            {
                var matched = lookup.Find(fav.Title, fav.Year, out _);
                if (matched != null) ids.Add(matched.Id.ToString("N"));
            }

            if (ids.Count == 0)
            {
                _logger.LogInformation("[StarTrack] Letterboxd Top 4 for {User}: {N} on Letterboxd, none in the library", letterboxdUsername, favourites.Count);
                return 0;
            }
            await _interactions.SetFavoritesAsync(userId, ids).ConfigureAwait(false);
            _logger.LogInformation("[StarTrack] Letterboxd Top 4 for {User}: {N} on Letterboxd, {M} set as favourites", letterboxdUsername, favourites.Count, ids.Count);
            return ids.Count;
        }

        // ------------------------------------------------------------------ //
        // Full profile sync — the ZIP, live
        // ------------------------------------------------------------------ //

        /// <summary>
        /// Walk one paged profile list through the gate, reporting progress.
        /// Stops at the first page that cannot be read, so a mid-list
        /// challenge produces "stopped at page N", not a silently short result.
        /// </summary>
        private async Task<List<string>> FetchProfilePagesAsync(
            string username, string listPath, string what, LetterboxdFullSyncProgress progress, CancellationToken ct)
        {
            var pages = new List<string>();
            var basePath = $"/{Uri.EscapeDataString(username)}/{listPath}";
            // A full sync is a button press: always a real attempt, whatever the scheduler concluded.
            var first = await FetchGatedAsync(LetterboxdSession.BaseUrl + basePath, what, username, force: true).ConfigureAwait(false);
            if (first == null) return pages;
            pages.Add(first);
            var (reported, prefix) = Pagination(first, basePath);
            var last = Math.Min(reported, MaxListPages);
            progress.PagesTotal += last;
            progress.PagesDone  += 1;
            for (var page = 2; page <= last && !ct.IsCancellationRequested; page++)
            {
                var url = $"{LetterboxdSession.BaseUrl}{prefix}page/{page}/";
                var html = await FetchGatedAsync(url, what, username, force: true).ConfigureAwait(false);
                if (html == null)
                {
                    // One solver timeout mid-list used to end the read silently, and
                    // 4 of 6 pages were then reported as the whole profile. Try once
                    // more; if the page still will not come, say so.
                    await Task.Delay(TimeSpan.FromSeconds(5), ct).ConfigureAwait(false);
                    html = await FetchGatedAsync(url, what, username, force: true).ConfigureAwait(false);
                }
                if (html == null)
                {
                    var note = $"{what}: only {page - 1} of {last} pages could be read" +
                               (LetterboxdFeedGate.LastSolverError != null ? " (" + LetterboxdFeedGate.LastSolverError + ")" : string.Empty) +
                               ". Run Sync everything again for the rest.";
                    progress.Warning = progress.Warning == null ? note : progress.Warning + " " + note;
                    _logger.LogWarning("[StarTrack] {Note}", note);
                    break;
                }
                pages.Add(html);
                progress.PagesDone++;
            }
            return pages;
        }

        /// <summary>
        /// Import a member's ENTIRE Letterboxd history: every rating (including
        /// films rated but never logged) and every diary entry with its date,
        /// then the watchlist, likes and Top 4 the regular sync already covers.
        ///
        /// WHY: the RSS feed only carries the last ~50 diary entries, so a member
        /// with 800 ratings on Letterboxd showed 369 here, and the only way to
        /// close the gap was to export a ZIP by hand and upload it. This reads
        /// the same data from the public profile pages and feeds it through the
        /// same importers the ZIP uses — so overwrite policy, the pending queue
        /// for films not yet in the library, and the diary merge all apply, and
        /// running it twice changes nothing.
        ///
        /// The diary and ratings pages are Cloudflare-challenged, so this needs
        /// FlareSolverr in practice; without it the gate backs off and the
        /// result says which sources it could not read.
        /// </summary>
        public async Task<LetterboxdImportResult> FullSyncAsync(string userId, string userName, string username, CancellationToken ct = default)
        {
            var progress = LetterboxdFullSyncProgress.ByUser.GetOrAdd(userId, _ => new LetterboxdFullSyncProgress());
            progress.Running = true; progress.Error = null; progress.Result = null; progress.FinishedAt = null;
            progress.PagesDone = 0; progress.PagesTotal = 0; progress.RatingsFound = 0; progress.DiaryFound = 0;
            progress.StartedAt = DateTime.UtcNow;
            var result = new LetterboxdImportResult();
            try
            {
                // ---- ratings (all pages) ----
                progress.Phase = "ratings";
                var ratedFilms = new List<LetterboxdRatedFilm>();
                // /films/ is every film the member has marked watched, with their
                // rating on each rated one; the parser skips the unrated. It is what
                // /films/ratings/ serves anyway, and it pages under its own path.
                // by/rated-date: newest rated first. The order is the only clue
                // to WHEN a never-logged film was rated; RenderRatingsCsv uses it.
                foreach (var html in await FetchProfilePagesAsync(username, "films/by/rated-date/", "Films page", progress, ct).ConfigureAwait(false))
                    ratedFilms.AddRange(LetterboxdProfilePages.ParseRatingsPage(html));
                progress.RatingsFound = ratedFilms.Count;

                // ---- diary (all pages) ----
                progress.Phase = "diary";
                var diaryRows = new List<LetterboxdDiaryPageRow>();
                foreach (var html in await FetchProfilePagesAsync(username, "films/diary/", "Diary page", progress, ct).ConfigureAwait(false))
                    diaryRows.AddRange(LetterboxdProfilePages.ParseDiaryPage(html));
                progress.DiaryFound = diaryRows.Count;

                if (ratedFilms.Count == 0 && diaryRows.Count == 0)
                {
                    result.Error = !FlareSolverrClient.IsConfigured
                        ? "Letterboxd puts a Cloudflare challenge in front of the ratings and diary pages, and no FlareSolverr URL is configured, so they could not be read. Add one in Dashboard → Plugins → StarTrack."
                        : "FlareSolverr could not get past Cloudflare for the ratings and diary pages" +
                          (LetterboxdFeedGate.LastSolverError != null ? " (" + LetterboxdFeedGate.LastSolverError + ")" : string.Empty) +
                          ". It was retried; try again in a few minutes.";
                    return result;
                }

                var lookup = BuildMovieLookup();

                // ---- ratings through the ZIP importer ----
                progress.Phase = "importing ratings";
                if (ratedFilms.Count > 0)
                {
                    var csv = LetterboxdProfilePages.RenderRatingsCsv(ratedFilms, diaryRows, DateTime.UtcNow);
                    using var ms = new MemoryStream(Encoding.UTF8.GetBytes(csv));
                    result = await ImportCsvAsync(userId, userName, ms, lookup).ConfigureAwait(false);
                }

                // ---- diary through the ZIP importer ----
                progress.Phase = "importing diary";
                if (diaryRows.Count > 0)
                {
                    var csv = LetterboxdProfilePages.RenderDiaryCsv(diaryRows);
                    using var ms = new MemoryStream(Encoding.UTF8.GetBytes(csv));
                    await ImportDiaryCsvAsync(userId, ms, lookup).ConfigureAwait(false);
                }

                // ---- the parts the regular sync already handles ----
                progress.Phase = "watchlist";
                result.WatchlistAdded += await SyncWatchlistRssAsync(userId, username, lookup, force: true).ConfigureAwait(false);
                progress.Phase = "likes";
                var lastLogged = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
                foreach (var row in diaryRows)
                    if (!lastLogged.TryGetValue(row.Slug, out var seen) || row.WatchedOn > seen) lastLogged[row.Slug] = row.WatchedOn;
                result.LikesAdded += await SyncLikesScrapeAsync(userId, username, lookup, force: true, likedOn: lastLogged).ConfigureAwait(false);
                progress.Phase = "top 4";
                try { await ScrapeLetterboxdFavoritesAsync(userId, username, lookup, force: true).ConfigureAwait(false); } catch (Exception ex) { _logger.LogWarning(ex, "[StarTrack] Full sync: Top 4 failed — continuing"); }

                progress.Phase = "retrying pending";
                try { result.PendingResolved += await RetryPendingAsync(userId, userName, lookup).ConfigureAwait(false); } catch (Exception ex) { _logger.LogWarning(ex, "[StarTrack] Full sync: pending retry failed — continuing"); }

                progress.Phase = "reviews";
                try
                {
                    result.ReviewsAdded += await BackfillReviewsAsync(
                        userId, userName, diaryRows, lookup,
                        slug => FetchGatedAsync($"{LetterboxdSession.BaseUrl}/{username}/film/{slug}/", "Review page", username, force: true),
                        ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException) { throw; }
                catch (Exception ex) { _logger.LogWarning(ex, "[StarTrack] Full sync: review backfill failed — continuing"); }

                _logger.LogInformation(
                    "[StarTrack] Full Letterboxd sync for {User}: {R} ratings and {D} diary entries on Letterboxd; imported {I}, updated {U}, {N} not in library, watchlist +{W}, likes +{L}",
                    username, ratedFilms.Count, diaryRows.Count, result.Imported, result.Updated, result.Unmatched, result.WatchlistAdded, result.LikesAdded);
                return result;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[StarTrack] Full Letterboxd sync failed for {User}", username);
                result.Error = ex.Message;
                progress.Error = ex.Message;
                return result;
            }
            finally
            {
                progress.Running = false;
                progress.Phase = result.Error != null ? "failed" : "done";
                progress.Result = result;
                progress.FinishedAt = DateTime.UtcNow;
            }
        }

        /// <summary>Review pages one full sync may read. The rest wait for the next run.</summary>
        internal const int MaxReviewBackfillPerRun = 100;

        /// <summary>
        /// Fill in reviews written on Letterboxd before StarTrack could import
        /// them. The diary pages only say a review exists (the review icon), so
        /// each one is read from the member's review page for that film.
        /// </summary>
        /// <remarks>
        /// Only for films in the library whose StarTrack rating (or, for an
        /// unrated film, diary) has no review yet: a review written in StarTrack
        /// always wins, and a film already filled is never fetched again, so a
        /// second run reads only what the first could not reach. That is also
        /// what makes the per-run cap safe: a member with 400 reviews gets them
        /// over a few runs instead of 400 solver round-trips in one. Three
        /// failed fetches in a row end the run early; Letterboxd or the solver is
        /// not answering, and asking harder will not change that.
        /// </remarks>
        internal async Task<int> BackfillReviewsAsync(
            string userId, string userName,
            IEnumerable<LetterboxdDiaryPageRow> diaryRows, MovieLookup lookup,
            Func<string, Task<string?>> fetchReviewPage, CancellationToken ct,
            int maxFetches = MaxReviewBackfillPerRun, TimeSpan? pause = null)
        {
            var delay = pause ?? TimeSpan.FromSeconds(1);

            // StarTrack holds one review per film, and /{user}/film/{slug}/ shows
            // the member's latest review of it, so one fetch per film.
            var candidates = diaryRows
                .Where(r => r.HasReview && !string.IsNullOrEmpty(r.Slug))
                .GroupBy(r => r.Slug, StringComparer.OrdinalIgnoreCase)
                .Select(g => g.OrderByDescending(r => r.WatchedOn).First())
                .OrderByDescending(r => r.WatchedOn)
                .ToList();
            if (candidates.Count == 0) return 0;

            var reviewedInDiary = new HashSet<string>(
                (await _diaryRepo.GetEntriesAsync(userId).ConfigureAwait(false))
                    .Where(e => !string.IsNullOrWhiteSpace(e.Review))
                    .Select(e => e.ItemId),
                StringComparer.OrdinalIgnoreCase);

            int fetched = 0, filled = 0, failedInARow = 0;
            foreach (var row in candidates)
            {
                if (ct.IsCancellationRequested || fetched >= maxFetches || failedInARow >= 3) break;

                var matched = lookup.Find(row.Title, row.Year, out _);
                if (matched == null) continue;
                var itemId = matched.Id.ToString("N");

                var mine = (await _ratingRepo.GetRatingsAsync(itemId).ConfigureAwait(false))
                    .UserRatings?.FirstOrDefault(r => r.UserId == userId);
                if (mine != null ? !string.IsNullOrWhiteSpace(mine.Review) : reviewedInDiary.Contains(itemId))
                    continue;

                if (fetched > 0) await Task.Delay(delay, ct).ConfigureAwait(false);
                fetched++;
                var html = await fetchReviewPage(row.Slug).ConfigureAwait(false);
                if (html == null) { failedInARow++; continue; }
                failedInARow = 0;

                var (text, spoilers) = LetterboxdReviewHtml.FromReviewPage(html);
                if (text.Length == 0) continue;

                if (mine != null)
                {
                    // The rating keeps its stars and date; the diary hook copies
                    // the review onto the matching diary entry.
                    await _ratingRepo.SaveRatingAsync(itemId, userId, userName, mine.Stars, text, mine.RatedAt, spoilers).ConfigureAwait(false);
                }
                else
                {
                    await _diaryRepo.ImportEntriesAsync(userId, new[]
                    {
                        new Models.DiaryEntry
                        {
                            ItemId = itemId, WatchedAt = row.WatchedOn, Stars = row.Stars,
                            Review = text, ContainsSpoilers = spoilers, Rewatch = row.Rewatch
                        }
                    }).ConfigureAwait(false);
                }
                filled++;
            }

            if (filled > 0 || fetched > 0)
            {
                _logger.LogInformation(
                    "[StarTrack] Letterboxd review backfill for {User}: read {F} review page(s), filled {N} review(s)",
                    userName, fetched, filled);
            }
            return filled;
        }

        /// <summary>
        /// Exposed so the controller can build the lookup once and pass it
        /// through to all importers (ratings, watchlist, likes, diary) to
        /// avoid separate library queries for a single ZIP upload.
        /// </summary>
        internal MovieLookup BuildLookupForImport() => BuildMovieLookup();

        // ============================================================= //
        // PENDING RETRY (#25)
        // ============================================================= //

        /// <summary>
        /// Replays rows that matched nothing on an earlier import, applying any
        /// whose film has since been added to the library.
        ///
        /// This is the half of issue #25 that makes the queue worth keeping: a
        /// rating imported when the server had 400 films lands by itself once
        /// film 401 is the one it was waiting for.
        ///
        /// Row outcomes, per the issue:
        ///   - matched and written      -> removed
        ///   - already satisfied        -> removed (the user rated it in the
        ///                                 meantime; the row has nothing to add)
        ///   - still no library match   -> kept, LastTriedAt stamped
        ///   - write threw              -> kept, so a transient failure retries
        ///
        /// Pass a <paramref name="lookup"/> when the caller already built one —
        /// it is a full library scan and there is no reason to pay for it twice
        /// in a single sync.
        /// </summary>
        /// <returns>How many rows were resolved and dropped from the queue.</returns>
        internal async Task<int> RetryPendingAsync(
            string userId, string userName, MovieLookup? lookup = null)
        {
            if (_pending == null) return 0;

            // Deliberately NOT gated on RetainUnmatched. An admin who turns the
            // setting off should stop new rows being queued, but a backlog that
            // is already on disk should still drain — the alternative is rows
            // stranded forever with no way to apply them.
            List<LetterboxdPendingRow> rows;
            try
            {
                rows = await _pending.GetAsync(userId).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "[StarTrack] Could not read the pending Letterboxd queue");
                return 0;
            }
            if (rows.Count == 0) return 0;

            lookup ??= BuildMovieLookup();

            var resolved  = new List<string>();
            var stillOpen = new List<string>();
            var diaryAdds = new List<Models.DiaryEntry>();

            // Diary rows are written in one batch AFTER this loop, so their keys
            // cannot join `resolved` while the loop runs — that would drop them
            // from the queue even when the batch write throws, which is exactly
            // the permanent loss every other branch here is careful to avoid.
            // They are held aside and promoted only once the write returns.
            var diaryKeys = new List<string>();
            var now       = DateTime.UtcNow;

            foreach (var row in rows)
            {
                var norm = NormalizeTitle(row.Name);
                var key  = LetterboxdPendingStore.Key(row.Kind, norm, row.Year, row.Date);

                var matched = lookup.Find(row.Name, row.Year, out _);
                if (matched == null)
                {
                    stillOpen.Add(key);
                    continue;
                }

                var itemId = matched.Id.ToString("N");
                try
                {
                    switch (row.Kind)
                    {
                        case LetterboxdPendingKind.Rating:
                            // An existing rating counts as satisfied rather than
                            // something to overwrite: the user rating it in
                            // StarTrack directly is a newer, deliberate act than
                            // a row imported from an old export.
                            // A queued review still fills a rating that has none,
                            // keeping that rating's stars and date.
                            var existing = await _ratingRepo.GetRatingsAsync(itemId).ConfigureAwait(false);
                            var mine = existing.UserRatings?.FirstOrDefault(r => r.UserId == userId);
                            var queuedReview = string.IsNullOrWhiteSpace(row.Review) ? null : row.Review;
                            if (mine == null)
                            {
                                await _ratingRepo.SaveRatingAsync(
                                    itemId, userId, userName,
                                    Math.Clamp(row.Rating ?? 0.5, 0.5, 5.0),
                                    queuedReview, row.Date, row.ContainsSpoilers).ConfigureAwait(false);
                            }
                            else if (queuedReview != null && string.IsNullOrWhiteSpace(mine.Review))
                            {
                                await _ratingRepo.SaveRatingAsync(
                                    itemId, userId, userName, mine.Stars,
                                    queuedReview, mine.RatedAt, row.ContainsSpoilers).ConfigureAwait(false);
                            }
                            break;

                        case LetterboxdPendingKind.Watchlist:
                            // Add*Async are idempotent and report false when the
                            // entry was already there — either way the row is done.
                            await _interactions.AddToWatchlistAsync(userId, itemId).ConfigureAwait(false);
                            break;

                        case LetterboxdPendingKind.Like:
                            await _interactions.AddLikeAsync(userId, itemId).ConfigureAwait(false);
                            break;

                        case LetterboxdPendingKind.Diary:
                            // Batched below: ImportEntriesAsync dedupes on
                            // (itemId, watched-day) across the whole set.
                            diaryAdds.Add(new Models.DiaryEntry
                            {
                                ItemId    = itemId,
                                WatchedAt = row.Date ?? now,
                                Stars     = row.Rating,
                                Review    = row.Review,
                                ContainsSpoilers = row.ContainsSpoilers && !string.IsNullOrWhiteSpace(row.Review),
                                Rewatch   = row.Rewatch
                            });
                            diaryKeys.Add(key);
                            continue;   // promoted after the batch write below
                    }

                    resolved.Add(key);
                }
                catch (Exception ex)
                {
                    // Keep the row. A failed write here is usually transient
                    // (locked store, disk hiccup) and dropping it would lose the
                    // rating permanently.
                    _logger.LogWarning(ex, "[StarTrack] Pending Letterboxd row '{Name}' failed to apply — keeping it queued", row.Name);
                    stillOpen.Add(key);
                }
            }

            if (diaryAdds.Count > 0)
            {
                try
                {
                    await _diaryRepo.ImportEntriesAsync(userId, diaryAdds).ConfigureAwait(false);
                    resolved.AddRange(diaryKeys);
                }
                catch (Exception ex)
                {
                    // Keep every diary row queued. The batch is all-or-nothing
                    // from here, and a retry re-applies harmlessly because
                    // ImportEntriesAsync dedupes on (itemId, watched-day).
                    _logger.LogWarning(ex, "[StarTrack] Pending diary entries failed to write — keeping {N} row(s) queued", diaryKeys.Count);
                    stillOpen.AddRange(diaryKeys);
                }
            }

            try
            {
                if (resolved.Count > 0)
                    await _pending.RemoveAsync(userId, resolved).ConfigureAwait(false);
                if (stillOpen.Count > 0)
                    await _pending.MarkTriedAsync(userId, stillOpen, now).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                // The writes above already landed; failing to update the queue
                // only risks re-applying idempotent operations on the next run.
                _logger.LogWarning(ex, "[StarTrack] Could not update the pending Letterboxd queue after a retry");
            }

            if (resolved.Count > 0)
            {
                _logger.LogInformation(
                    "[StarTrack] Pending Letterboxd retry for {User}: applied {R}, still waiting {W}",
                    userName, resolved.Count, stillOpen.Count);
            }
            return resolved.Count;
        }

        /// <summary>
        /// Cheap check for whether a retry is worth building a movie lookup for.
        /// The lookup is a full library scan, and the scheduled task ticks every
        /// ten minutes — asking this first keeps an empty queue free.
        /// </summary>
        internal async Task<int> PendingCountAsync(string userId)
        {
            if (_pending == null) return 0;
            try { return await _pending.CountAsync(userId).ConfigureAwait(false); }
            catch { return 0; }
        }

        /// <summary>
        /// Whether anyone on the server has a backlog. Checked before the library
        /// fingerprint, not after: the fingerprint costs two library queries and
        /// this costs a dictionary walk, so asking the cheap question first keeps
        /// the whole retry path free on the servers — the overwhelming majority —
        /// that never enable it.
        /// </summary>
        internal async Task<bool> HasAnyPendingAsync()
        {
            if (_pending == null) return false;
            try { return await _pending.HasAnyAsync().ConfigureAwait(false); }
            catch { return false; }
        }

        /// <summary>
        /// A cheap stand-in for "has the movie library changed since last time" —
        /// the local equivalent of the ETag the RSS poll uses, and used the same
        /// way: unchanged means skip.
        ///
        /// This is not a heuristic. The ONLY thing that can resolve a pending row
        /// is an item appearing that was not there before, so if the fingerprint
        /// has not moved, a retry provably cannot succeed and skipping it loses
        /// nothing. That makes it strictly better than a fixed interval, which
        /// either wastes scans or delays a match that was already possible.
        ///
        /// Movie count plus the newest DateCreated: the count moves on any add or
        /// remove, and the timestamp separates "one in, one out between ticks"
        /// from a genuinely unchanged library. Two indexed queries against
        /// BuildMovieLookup's full materialisation plus a File.Exists per item.
        ///
        /// KNOWN GAP: an in-place metadata edit that fixes a title — the other
        /// way an unmatched row becomes matchable — moves neither part, so it is
        /// not detected until the next add or remove. Deliberate: DateLastSaved
        /// is not among ItemSortBy's members in 10.11, so catching it would mean
        /// materialising the library anyway, which is the cost being avoided.
        /// A manual "Sync now" always forces a retry and covers that case.
        /// </summary>
        /// <returns>An opaque token to compare against the previous call, or null if the library could not be read.</returns>
        internal string? GetLibraryFingerprint()
        {
            try
            {
                var count = _libraryManager.GetCount(new InternalItemsQuery
                {
                    IncludeItemTypes = new[] { BaseItemKind.Movie },
                    Recursive        = true
                });

                var newest = _libraryManager.GetItemList(new InternalItemsQuery
                {
                    IncludeItemTypes = new[] { BaseItemKind.Movie },
                    Recursive        = true,
                    OrderBy          = new[]
                    {
                        (ItemSortBy.DateCreated, Jellyfin.Database.Implementations.Enums.SortOrder.Descending)
                    },
                    Limit = 1
                }).FirstOrDefault();

                var stamp = newest?.DateCreated.Ticks ?? 0L;
                return count.ToString(CultureInfo.InvariantCulture) + ":" +
                       stamp.ToString(CultureInfo.InvariantCulture);
            }
            catch (Exception ex)
            {
                // Null means "unknown", and callers treat unknown as changed —
                // a wasted scan is a far better failure than a rating that never
                // lands because a query quirk made the library look frozen.
                _logger.LogDebug(ex, "[StarTrack] Library fingerprint query failed — assuming the library changed");
                return null;
            }
        }

        // ============================================================= //
        // RSS SYNC
        // ============================================================= //

        /// <summary>
        /// Fetches the user's Letterboxd RSS feed and imports new ratings
        /// (anything newer than the last-synced guid).
        /// </summary>
        public async Task<LetterboxdImportResult> SyncRssAsync(string userId, string userName)
        {
            var result = new LetterboxdImportResult();
            var settings = await _settingsRepo.GetAsync(userId).ConfigureAwait(false);

            if (string.IsNullOrWhiteSpace(settings.Username))
            {
                result.Error = "No Letterboxd username configured";
                return result;
            }

            var url = $"https://letterboxd.com/{Uri.EscapeDataString(settings.Username)}/rss/";
            string xml;
            try
            {
                // Conditional GET: ask Letterboxd to skip the body if neither
                // the ETag nor the Last-Modified timestamp has changed since
                // our last poll. Letterboxd's CDN honors both, so unchanged
                // feeds come back as 304 Not Modified — a sub-1KB response —
                // making it cheap to poll every 10 minutes for near-real-time
                // auto-sync without doing real work each tick.
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                if (!string.IsNullOrWhiteSpace(settings.RssETag))
                    req.Headers.TryAddWithoutValidation("If-None-Match", settings.RssETag);
                if (!string.IsNullOrWhiteSpace(settings.RssLastModified))
                    req.Headers.TryAddWithoutValidation("If-Modified-Since", settings.RssLastModified);

                using var resp = await _http.SendAsync(req).ConfigureAwait(false);
                var newEtag         = resp.Headers.ETag?.Tag;
                var newLastModified = resp.Content.Headers.LastModified?.ToString("R");

                if (resp.StatusCode == System.Net.HttpStatusCode.NotModified)
                {
                    _logger.LogDebug("[StarTrack] Letterboxd RSS unchanged for {User} (304)", settings.Username);
                    await _settingsRepo.SetRssCacheAsync(userId,
                        newEtag ?? settings.RssETag,
                        newLastModified ?? settings.RssLastModified,
                        DateTime.UtcNow).ConfigureAwait(false);
                    result.NotModified = true;
                    return result;
                }

                if (!resp.IsSuccessStatusCode)
                {
                    var msg = $"HTTP {(int)resp.StatusCode}";
                    _logger.LogWarning("[StarTrack] Letterboxd RSS fetch failed for {User}: {Msg}", settings.Username, msg);
                    result.Error = "Could not reach Letterboxd: " + msg;
                    return result;
                }

                xml = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);

                // Stash the new validators so the next poll can short-circuit.
                await _settingsRepo.SetRssCacheAsync(userId, newEtag, newLastModified, DateTime.UtcNow).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.LogWarning("[StarTrack] Letterboxd RSS fetch failed for {User}: {Msg}", settings.Username, ex.Message);
                result.Error = "Could not reach Letterboxd: " + ex.Message;
                return result;
            }

            List<LetterboxdRssEntry> entries;
            try
            {
                entries = ParseRss(xml);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[StarTrack] Failed to parse Letterboxd RSS for {User}", settings.Username);
                result.Error = "Could not parse Letterboxd RSS: " + ex.Message;
                return result;
            }

            // Diff: only import entries newer than lastSyncedGuid.
            // RSS is newest-first. Walk entries and stop when we hit lastSyncedGuid.
            var toImport = new List<LetterboxdRssEntry>();
            foreach (var entry in entries)
            {
                if (!string.IsNullOrEmpty(settings.LastSyncedGuid) && entry.Guid == settings.LastSyncedGuid)
                    break;
                if (IsWorthImporting(entry))
                    toImport.Add(entry);
            }

            var lookup = BuildMovieLookup();
            result.LibraryMovieCount = lookup.TotalMovies;

            // Collect RSS entries that need to become diary entries too
            var diaryAdds = new List<Models.DiaryEntry>();
            var likesFromRss = 0;
            var unmatchedRows = new List<(string, LetterboxdPendingRow)>();

            foreach (var entry in toImport)
            {
                var matched = lookup.Find(entry.FilmTitle, entry.FilmYear, out var ambiguous);
                if (matched == null)
                {
                    if (ambiguous) result.Ambiguous++;
                    else           result.Unmatched++;
                    if (result.UnmatchedTitles.Count < 100)
                        result.UnmatchedTitles.Add($"{entry.FilmTitle}{(entry.FilmYear.HasValue ? $" ({entry.FilmYear})" : "")}");
                    _logger.LogDebug("[StarTrack] Letterboxd RSS unmatched: '{Name}' ({Year}) -> normalized '{Norm}'",
                        entry.FilmTitle, entry.FilmYear, NormalizeTitle(entry.FilmTitle));

                    // Queue the rating the same way a CSV row would be. An RSS
                    // entry is only ever seen once — it scrolls off the feed and
                    // lastSyncedGuid moves past it — so without this a film rated
                    // on Letterboxd before it reaches the library is lost for good.
                    // A review with no stars has no rating to queue, so it waits
                    // as the diary entry it is.
                    if (RetainUnmatched)
                    {
                        unmatchedRows.Add((NormalizeTitle(entry.FilmTitle), new LetterboxdPendingRow
                        {
                            Kind    = entry.Rating.HasValue ? LetterboxdPendingKind.Rating : LetterboxdPendingKind.Diary,
                            Name    = entry.FilmTitle,
                            Year    = entry.FilmYear,
                            Rating  = entry.Rating.HasValue ? Math.Clamp(entry.Rating.Value, 0.5, 5.0) : null,
                            Date    = (entry.WatchedDate ?? DateTime.UtcNow).ToUniversalTime(),
                            Rewatch = entry.Rewatch,
                            Review  = entry.Review,
                            ContainsSpoilers = entry.ContainsSpoilers
                        }));
                    }
                    continue;
                }

                var itemIdStr = matched.Id.ToString("N");

                // Each RSS entry corresponds to a watch on Letterboxd, so it
                // also belongs in the diary store. Without this, "Sync now"
                // updated the films view but never populated the diary, and
                // rewatches via sync would silently miss the diary tab.
                diaryAdds.Add(new Models.DiaryEntry
                {
                    ItemId    = itemIdStr,
                    WatchedAt = (entry.WatchedDate ?? DateTime.UtcNow).ToUniversalTime(),
                    Stars     = entry.Rating,
                    Review    = entry.Review,
                    ContainsSpoilers = entry.ContainsSpoilers,
                    Rewatch   = entry.Rewatch
                });

                if (entry.Rating.HasValue)
                {
                    var stars = Math.Clamp(entry.Rating.Value, 0.5, 5.0);
                    switch (await ApplyRssRatingAsync(itemIdStr, userId, userName, stars, entry.Review, entry.ContainsSpoilers).ConfigureAwait(false))
                    {
                        case RssRatingOutcome.Imported: result.Imported++; break;
                        case RssRatingOutcome.Updated:  result.Updated++;  break;
                        default:                        result.Skipped++;  break;
                    }
                }

                // If the user also liked this film on Letterboxd, mirror
                // the like into StarTrack. AddLikeAsync is idempotent so
                // re-syncing won't create duplicates.
                if (entry.Liked)
                {
                    try
                    {
                        if (await _interactions.AddLikeAsync(userId, itemIdStr, entry.WatchedDate).ConfigureAwait(false))
                            likesFromRss++;
                    }
                    catch (Exception ex)
                    {
                        _logger.LogWarning(ex, "[StarTrack] RSS-sync: liking {Item} failed — continuing", itemIdStr);
                    }
                }
            }

            if (likesFromRss > 0)
            {
                result.LikesAdded += likesFromRss;
                _logger.LogInformation("[StarTrack] RSS sync imported {N} new likes from rated entries", likesFromRss);
            }

            // ---- Likes catch-up ----
            // If a user likes something days/weeks AFTER they rated it on
            // Letterboxd, the main sync loop above will break at the
            // lastSyncedGuid before reaching that entry (rating + diary
            // were already synced; there's nothing "new"). So we do a
            // separate pass across every RSS entry — ignoring lastSyncedGuid
            // — and call AddLikeAsync for any rated+liked entry we haven't
            // already liked. Both AddLikeAsync and the match are cheap so
            // this is safe to run every sync.
            var likesCatchup = 0;
            foreach (var entry in entries)
            {
                if (!entry.Liked) continue;
                if (!entry.Rating.HasValue) continue; // pure unrated likes are handled by the HTML scraper
                var matched = lookup.Find(entry.FilmTitle, entry.FilmYear, out _);
                if (matched == null) continue;
                var itemIdStr = matched.Id.ToString("N");
                try
                {
                    if (await _interactions.AddLikeAsync(userId, itemIdStr, entry.WatchedDate).ConfigureAwait(false))
                        likesCatchup++;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "[StarTrack] Likes-catchup: liking {Item} failed — continuing", itemIdStr);
                }
            }
            if (likesCatchup > 0)
            {
                // likesFromRss and likesCatchup are disjoint sets (both
                // only increment when AddLikeAsync returns true, i.e. a
                // NEW like was written; entries already liked during the
                // main loop will have AddLikeAsync return false the
                // second time). So just add them straight.
                result.LikesAdded += likesCatchup;
                _logger.LogInformation("[StarTrack] RSS likes catch-up added {N} likes on already-synced rated entries", likesCatchup);
            }

            // ---- Diary entries ----
            // Each RSS rating becomes a diary entry too (rewatch-aware).
            // Dedupes on (itemId, watched-day) so re-syncing doesn't spam.
            if (diaryAdds.Count > 0)
            {
                try
                {
                    var diaryNew = await _diaryRepo.ImportEntriesAsync(userId, diaryAdds).ConfigureAwait(false);
                    _logger.LogInformation("[StarTrack] RSS sync added {N} new diary entries", diaryNew);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "[StarTrack] Diary write from RSS threw — continuing");
                }
            }

            // ---- Watchlist RSS ----
            // Same "Sync now" button should pull the user's watchlist too,
            // not just their ratings. Reuse the already-built movie lookup.
            try
            {
                var wlAdded = await SyncWatchlistRssAsync(userId, settings.Username!, lookup).ConfigureAwait(false);
                result.WatchlistAdded += wlAdded;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "[StarTrack] Watchlist RSS sync threw — continuing");
            }

            // ---- Likes scrape ----
            // Letterboxd doesn't expose a public RSS for likes, so we scrape
            // the /username/likes/films/ HTML page (first page only).
            try
            {
                var likesAdded = await SyncLikesScrapeAsync(userId, settings.Username!, lookup).ConfigureAwait(false);
                result.LikesAdded += likesAdded;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "[StarTrack] Likes scrape threw — continuing");
            }

            result.PendingQueued += await QueueUnmatchedAsync(userId, unmatchedRows).ConfigureAwait(false);

            // Mark newest entry as the last-seen guid so the next run diffs correctly
            var newest = entries.FirstOrDefault();
            await _settingsRepo.SetSyncStateAsync(userId, newest?.Guid, DateTime.UtcNow, result.Imported + result.Updated, result.Unmatched).ConfigureAwait(false);

            _logger.LogInformation("[StarTrack] Letterboxd RSS sync for {User} ({Lb}): imported={I}, updated={U}, unmatched={N}, watchlist+{W}, likes+{L}",
                userName, settings.Username, result.Imported, result.Updated, result.Unmatched, result.WatchlistAdded, result.LikesAdded);
            return result;
        }

        // ============================================================= //
        // SHARED: LIBRARY MATCHING
        // ============================================================= //

        /// <summary>
        /// Diagnostic endpoint helper — runs the same library query the
        /// matcher would use and returns a sample of normalized titles so
        /// the user can see exactly what StarTrack sees.
        /// </summary>
        public LetterboxdDiagnoseResult Diagnose()
        {
            var result = new LetterboxdDiagnoseResult();
            try
            {
                var lookup = BuildMovieLookup(out var usedFallback, out var sample, out var zombies);
                result.LibraryMovieCount       = lookup.TotalMovies;
                result.UniqueNormalizedTitles  = lookup.UniqueNormalizedTitles;
                result.UsedFallbackQuery       = usedFallback;
                result.SampleMovies            = sample;
                result.ZombiesFiltered         = zombies;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[StarTrack] Letterboxd Diagnose failed");
                result.Error = ex.Message;
            }
            return result;
        }

        /// <summary>
        /// Cleans up "dead" ratings — entries in ratings.json that point to
        /// library items whose underlying file no longer exists on disk
        /// (typical after a hard drive failure leaves zombie items in the
        /// Jellyfin DB). Returns a count of deleted rating entries and the
        /// number of dead items those entries were attached to.
        /// </summary>
        public async Task<CleanupResult> CleanupDeadRatingsAsync()
        {
            var result = new CleanupResult();
            try
            {
                // Fetch every item that currently has ratings in our store.
                var recent = await _ratingRepo.GetRecentAsync(int.MaxValue).ConfigureAwait(false);
                var seenItems = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var r in recent) seenItems.Add(r.ItemId);
                result.TotalItems = seenItems.Count;

                var deadItemIds = new List<string>();
                foreach (var itemId in seenItems)
                {
                    if (!Guid.TryParse(itemId, out var gid))
                    {
                        deadItemIds.Add(itemId);
                        continue;
                    }
                    BaseItem? item;
                    try { item = _libraryManager.GetItemById(gid); }
                    catch { item = null; }

                    if (item == null)
                    {
                        deadItemIds.Add(itemId);
                        continue;
                    }
                    if (!IsLivingItem(item))
                    {
                        deadItemIds.Add(itemId);
                    }
                }

                _logger.LogInformation("[StarTrack] Cleanup found {D} dead items out of {T}", deadItemIds.Count, seenItems.Count);
                result.DeletedItems = deadItemIds.Count;

                // Count how many individual rating rows those dead items carried,
                // then drop every one of them.
                foreach (var itemId in deadItemIds)
                {
                    var details = await _ratingRepo.GetRatingsAsync(itemId).ConfigureAwait(false);
                    var count = details?.UserRatings?.Count ?? 0;
                    result.DeletedRatings += count;
                    foreach (var ur in details?.UserRatings ?? new List<UserRatingDto>())
                    {
                        await _ratingRepo.DeleteRatingAsync(itemId, ur.UserId).ConfigureAwait(false);
                    }
                }

                _logger.LogInformation("[StarTrack] Cleanup deleted {R} ratings across {I} items", result.DeletedRatings, result.DeletedItems);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[StarTrack] CleanupDeadRatings failed");
                result.Error = ex.Message;
            }
            return result;
        }

        /// <summary>
        /// Detects whether a library item is "alive" — i.e., has a non-empty
        /// Path that actually resolves on disk. Dead items (Jellyfin DB rows
        /// that linger after a drive failure) return false and are filtered
        /// out of the matcher so Letterboxd imports never land on a zombie
        /// the user can't play back or see a thumbnail for.
        /// </summary>
        private static bool IsLivingItem(BaseItem item)
        {
            if (item == null) return false;
            var path = item.Path;
            if (string.IsNullOrWhiteSpace(path)) return false;
            try
            {
                // Non-file protocols (http://, ftp://, etc) — assume alive,
                // no sensible way to File.Exists() them.
                if (!item.IsFileProtocol) return true;
                return File.Exists(path) || Directory.Exists(path);
            }
            catch
            {
                // Network mount down, permission error, etc — be permissive
                // and treat as alive rather than wiping the user's ratings.
                return true;
            }
        }

        private MovieLookup BuildMovieLookup()
        {
            return BuildMovieLookup(out _, out _, out _);
        }

        /// <summary>
        /// Pulls every Movie from the library once and builds an in-memory
        /// lookup keyed by normalized title. Matching against this dictionary
        /// is O(1), handles year drift flexibly, and avoids any quirks with
        /// InternalItemsQuery's Years filter returning 0 results in some
        /// Jellyfin setups.
        ///
        /// Filters out "zombie" items whose Path no longer resolves on disk,
        /// which happens when a hard drive fails — Jellyfin keeps the DB rows
        /// but the actual file is gone. Without this filter, the matcher can
        /// pick a zombie as the winner for a title and leave the user with a
        /// rating that has no thumbnail and can't be played.
        /// </summary>
        private MovieLookup BuildMovieLookup(out bool usedFallback, out List<SampleMovie> sample, out int zombiesFiltered)
        {
            usedFallback = false;
            sample = new List<SampleMovie>();
            zombiesFiltered = 0;
            // No filters beyond IncludeItemTypes so we capture every movie
            // regardless of year metadata quality. Recursive = true walks
            // all library folders.
            var query = new InternalItemsQuery
            {
                IncludeItemTypes = new[] { BaseItemKind.Movie },
                Recursive        = true
            };
            IReadOnlyList<BaseItem> items = _libraryManager.GetItemList(query) ?? (IReadOnlyList<BaseItem>)Array.Empty<BaseItem>();
            _logger.LogInformation("[StarTrack] Movie library query returned {N} items", items.Count);

            // Fallback: if the typed query returned nothing (some Jellyfin
            // setups are fussy about IncludeItemTypes), pull all items and
            // filter in-memory by GetBaseItemKind.
            if (items.Count == 0)
            {
                usedFallback = true;
                var allQuery = new InternalItemsQuery { Recursive = true };
                var allItems = _libraryManager.GetItemList(allQuery) ?? (IReadOnlyList<BaseItem>)Array.Empty<BaseItem>();
                _logger.LogInformation("[StarTrack] Fallback: all-items query returned {N} items", allItems.Count);
                items = allItems
                    .Where(i => i != null && i.GetBaseItemKind() == BaseItemKind.Movie)
                    .ToList();
                _logger.LogInformation("[StarTrack] Fallback: filtered down to {N} movies", items.Count);
            }

            // Filter out zombie items whose path doesn't resolve on disk.
            // This captures items left over after hard-drive failures where
            // Jellyfin keeps the DB row but the underlying file is gone.
            var living = new List<BaseItem>(items.Count);
            foreach (var m in items)
            {
                if (m == null) continue;
                if (IsLivingItem(m)) living.Add(m);
                else                 zombiesFiltered++;
            }
            if (zombiesFiltered > 0)
            {
                _logger.LogInformation("[StarTrack] Filtered out {N} zombie library items (path missing on disk)", zombiesFiltered);
            }
            items = living;

            // Collect a sample of normalized titles so the Diagnose
            // endpoint can show them to the user in the UI.
            for (int i = 0; i < items.Count && sample.Count < 20; i++)
            {
                var m = items[i];
                if (m == null || string.IsNullOrEmpty(m.Name)) continue;
                sample.Add(new SampleMovie
                {
                    OriginalTitle   = m.Name,
                    NormalizedTitle = NormalizeTitle(m.Name),
                    Year            = m.ProductionYear
                });
            }

            return new MovieLookup(items, _logger);
        }

        internal sealed class MovieLookup
        {
            // Dictionary from normalized title → list of movies with that title
            private readonly Dictionary<string, List<BaseItem>> _byTitle =
                new(StringComparer.OrdinalIgnoreCase);

            private readonly ILogger _logger;

            /// <summary>Files a movie under one normalised title.</summary>
            /// <remarks>
            /// Deliberately does NOT de-duplicate by item. BaseItem equality is
            /// by Id, and two distinct library items can both carry Guid.Empty
            /// (nothing has saved them yet), which made a Contains() check here
            /// drop the 2021 Dune because the 1984 one looked like the same
            /// object. The caller already avoids filing an item under the same
            /// key twice, which is the only case that could arise.
            /// </remarks>
            private void Index(string norm, BaseItem m)
            {
                if (!_byTitle.TryGetValue(norm, out var list))
                {
                    list = new List<BaseItem>();
                    _byTitle[norm] = list;
                }
                list.Add(m);
            }

            public int TotalMovies { get; }
            public int UniqueNormalizedTitles => _byTitle.Count;

            public MovieLookup(IReadOnlyList<BaseItem> movies, ILogger logger)
            {
                _logger = logger;
                TotalMovies = movies.Count;
                int sampleCount = 0;
                foreach (var m in movies)
                {
                    if (m == null || string.IsNullOrEmpty(m.Name)) continue;
                    var norm = NormalizeTitle(m.Name);
                    if (string.IsNullOrEmpty(norm)) continue;
                    Index(norm, m);

                    // [#36, freakens] Letterboxd knows a film by its original
                    // title; a library with its metadata language set to, say,
                    // Spanish knows it as "Cadena perpetua". Indexing only the
                    // localized Name meant an import matched nothing that had
                    // been translated, while films that happened to keep their
                    // English title imported fine — so the failure looked
                    // arbitrary. Both titles are keys now.
                    if (!string.IsNullOrWhiteSpace(m.OriginalTitle))
                    {
                        var normOriginal = NormalizeTitle(m.OriginalTitle);
                        if (!string.IsNullOrEmpty(normOriginal) &&
                            !string.Equals(normOriginal, norm, StringComparison.OrdinalIgnoreCase))
                        {
                            Index(normOriginal, m);
                        }
                    }

                    if (sampleCount < 5)
                    {
                        logger.LogDebug("[StarTrack] Library sample {I}: '{Orig}' ({Year}) -> '{Norm}'",
                            sampleCount + 1, m.Name, m.ProductionYear, norm);
                        sampleCount++;
                    }
                }
                // [#36] Count real duplicates — two library items under one
                // key — rather than (movies - keys). A film indexed under both
                // a localized and an original title owns two keys on its own,
                // which made that subtraction report negative duplicates.
                int duplicates = 0;
                foreach (var entry in _byTitle)
                {
                    if (entry.Value.Count > 1) duplicates += entry.Value.Count - 1;
                }
                logger.LogInformation("[StarTrack] Built movie lookup: {N} normalized title keys ({T} total movies, {D} duplicates)",
                    _byTitle.Count, movies.Count, duplicates);
            }

            /// <summary>
            /// Finds the best movie match for a (title, year) from Letterboxd.
            /// NEVER returns ambiguous=true as a terminal state unless there's
            /// literally no title match — when there are multiple candidates,
            /// we always pick a winner:
            ///
            ///   1. Exact year match and exactly one candidate → that one.
            ///   2. Exact year match with multiple candidates → first one (duplicate copies
            ///      of the same film across libraries — it doesn't matter which we pick).
            ///   3. Within ±1 year, closest year wins (ties → first).
            ///   4. No year info → candidate with the oldest ProductionYear
            ///      (usually the canonical/original release).
            ///   5. No ProductionYear metadata at all → first candidate.
            ///
            /// This fixes the v1.1.3-v1.1.4 bug where a user with multiple
            /// copies of the same movie in different libraries would have
            /// 100+ "ambiguous" matches and nothing got imported.
            /// </summary>
            /// <summary>
            /// The other library items that are the same film — same normalised
            /// title and year. A library with two copies of a film has two ids
            /// for it; an import that matched "the first" while the user had
            /// rated "the second" wrote a second rating stamped now, on a real
            /// server, on every sync. Callers prefer the copy the user already
            /// touched.
            /// </summary>
            public IReadOnlyList<BaseItem> SameFilm(BaseItem item)
            {
                var norm = NormalizeTitle(item.Name ?? string.Empty);
                if (string.IsNullOrEmpty(norm) || !_byTitle.TryGetValue(norm, out var candidates)) return Array.Empty<BaseItem>();
                return candidates.Where(c => c.Id != item.Id && c.ProductionYear == item.ProductionYear).ToList();
            }

            public BaseItem? Find(string title, int? year, out bool ambiguous)
            {
                ambiguous = false;
                var norm = NormalizeTitle(title);
                if (string.IsNullOrEmpty(norm)) return null;

                if (!_byTitle.TryGetValue(norm, out var candidates) || candidates.Count == 0)
                    return null;

                // A KNOWN year is a hard constraint, not a tie-breaker.
                //
                // The normaliser strips leading articles, so "Fall" (2022, the
                // one about the radio tower) and "The Fall" (2006, Tarsem) are
                // the same key. The old code returned a lone candidate whatever
                // its year, and took the "closest" year among several with no
                // limit — so a 1-star rating of the 2022 film was written onto
                // the 2006 one, on a real server, over a rating the user had
                // made themselves. Letterboxd and TMDb disagree by a year on
                // festival releases, so ±1 is allowed; sixteen is not. A title
                // with a year that matches nothing in the library is unmatched,
                // and goes to the pending queue like any other.
                if (year.HasValue)
                {
                    var exact = candidates.Where(c => c.ProductionYear == year.Value).ToList();
                    if (exact.Count >= 1)
                    {
                        if (exact.Count > 1)
                            _logger.LogDebug("[StarTrack] Title '{T}' year {Y}: {N} exact duplicates, picking first", title, year, exact.Count);
                        return exact[0];
                    }

                    var near = candidates
                        .Where(c => c.ProductionYear.HasValue && Math.Abs(c.ProductionYear.Value - year.Value) <= 1)
                        .OrderBy(c => Math.Abs(c.ProductionYear!.Value - year.Value))
                        .ThenBy(c => c.ProductionYear!.Value)
                        .FirstOrDefault();
                    if (near != null)
                    {
                        _logger.LogDebug("[StarTrack] Title '{T}' year {Y}: matched {C} ({CY}) within a year", title, year, near.Name, near.ProductionYear);
                        return near;
                    }

                    // Library items with no year at all can still match on title alone —
                    // there is nothing to contradict. Items WITH a different year cannot.
                    var yearless = candidates.Where(c => !c.ProductionYear.HasValue).ToList();
                    if (yearless.Count == 1) return yearless[0];
                    if (yearless.Count > 1) { ambiguous = true; return null; }

                    _logger.LogDebug("[StarTrack] Title '{T}' year {Y}: candidates exist but none within a year — unmatched", title, year);
                    return null;
                }

                if (candidates.Count == 1) return candidates[0];

                // 3. No year given, or library items have no year metadata.
                //    Prefer items that DO have a year (pick oldest as canonical).
                var withYearAny = candidates.Where(c => c.ProductionYear.HasValue)
                                             .OrderBy(c => c.ProductionYear!.Value)
                                             .ToList();
                if (withYearAny.Count > 0)
                {
                    _logger.LogDebug("[StarTrack] Title '{T}': no year hint, picking oldest ({Y})",
                        title, withYearAny[0].ProductionYear);
                    return withYearAny[0];
                }

                // 4. Dead last fallback: just take the first candidate in the list.
                _logger.LogDebug("[StarTrack] Title '{T}': no year metadata anywhere, picking first of {N} candidates",
                    title, candidates.Count);
                return candidates[0];
            }
        }

        /// <summary>
        /// Aggressive title normalization designed to make Letterboxd titles
        /// and Jellyfin titles match as often as possible. Applies:
        ///   1. Unicode NFD decompose + strip combining marks (strips accents
        ///      so "Amélie" matches "Amelie")
        ///   2. "The"/"A"/"An" prefix handling — Letterboxd sometimes writes
        ///      "Matrix, The" and Jellyfin "The Matrix" (or vice versa). We
        ///      strip leading articles from BOTH sides before comparing.
        ///   3. Punctuation-to-space (Unicode dashes, curly quotes, colons,
        ///      ampersands, common stylistic characters)
        ///   4. Lowercase invariant
        ///   5. Whitespace collapse
        /// </summary>
        internal static string NormalizeTitle(string? s)
        {
            if (string.IsNullOrEmpty(s)) return string.Empty;

            // 1. Decompose + strip diacritics
            var normalized = s.Normalize(NormalizationForm.FormKD);
            var sb = new StringBuilder(normalized.Length);
            foreach (var ch in normalized)
            {
                if (CharUnicodeInfo.GetUnicodeCategory(ch) == UnicodeCategory.NonSpacingMark) continue;
                sb.Append(ch);
            }

            // 2. Punctuation -> space. Handle Unicode dashes, curly quotes, etc.
            var chars = new StringBuilder(sb.Length);
            foreach (var ch in sb.ToString())
            {
                if (char.IsLetterOrDigit(ch))
                {
                    chars.Append(char.ToLowerInvariant(ch));
                }
                else if (char.IsWhiteSpace(ch))
                {
                    chars.Append(' ');
                }
                else
                {
                    // Everything else (apostrophes, dashes, colons, quotes,
                    // parens, &, !, ?, periods, commas, ...) becomes a space.
                    chars.Append(' ');
                }
            }

            // 3. Collapse whitespace + trim
            var parts = chars.ToString().Split(' ', StringSplitOptions.RemoveEmptyEntries);

            // 4. Strip leading article ("the", "a", "an") so
            //    "The Matrix" == "Matrix" == "Matrix, The" after a further
            //    transform below.
            if (parts.Length > 1 && (parts[0] == "the" || parts[0] == "a" || parts[0] == "an"))
            {
                parts = parts.Skip(1).ToArray();
            }

            // 5. Strip trailing ", The" / ", A" / ", An" (already lost the
            //    comma during punctuation removal, so now the last token is
            //    the article).
            if (parts.Length > 1)
            {
                var last = parts[parts.Length - 1];
                if (last == "the" || last == "a" || last == "an")
                    parts = parts.Take(parts.Length - 1).ToArray();
            }

            return string.Join(' ', parts);
        }

        // ============================================================= //
        // CSV PARSING
        // ============================================================= //

        private static List<Dictionary<string, string>> ParseCsv(string content)
        {
            var rows = new List<Dictionary<string, string>>();
            var lines = SplitCsvLines(content);
            if (lines.Count == 0) return rows;

            var headers = ParseCsvLine(lines[0]);
            for (int i = 1; i < lines.Count; i++)
            {
                var fields = ParseCsvLine(lines[i]);
                if (fields.Count == 0) continue;
                var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (int c = 0; c < headers.Count && c < fields.Count; c++)
                    dict[headers[c]] = fields[c];
                rows.Add(dict);
            }
            return rows;
        }

        // Split on newline BUT respect quoted fields that span lines
        private static List<string> SplitCsvLines(string content)
        {
            var result = new List<string>();
            var current = new StringBuilder();
            bool inQuotes = false;
            foreach (var ch in content)
            {
                if (ch == '"') inQuotes = !inQuotes;
                if (ch == '\n' && !inQuotes)
                {
                    var line = current.ToString().TrimEnd('\r');
                    if (line.Length > 0) result.Add(line);
                    current.Clear();
                    continue;
                }
                current.Append(ch);
            }
            if (current.Length > 0) result.Add(current.ToString().TrimEnd('\r'));
            return result;
        }

        private static List<string> ParseCsvLine(string line)
        {
            var result = new List<string>();
            var field = new StringBuilder();
            bool inQuotes = false;
            for (int i = 0; i < line.Length; i++)
            {
                var ch = line[i];
                if (inQuotes)
                {
                    if (ch == '"')
                    {
                        if (i + 1 < line.Length && line[i + 1] == '"') { field.Append('"'); i++; }
                        else inQuotes = false;
                    }
                    else field.Append(ch);
                }
                else
                {
                    if (ch == ',') { result.Add(field.ToString()); field.Clear(); }
                    else if (ch == '"') inQuotes = true;
                    else field.Append(ch);
                }
            }
            result.Add(field.ToString());
            return result;
        }

        private static string GetCol(Dictionary<string, string> row, params string[] names)
        {
            foreach (var n in names)
                if (row.TryGetValue(n, out var v) && !string.IsNullOrWhiteSpace(v))
                    return v.Trim();
            return string.Empty;
        }

        // ============================================================= //
        // RSS PARSING
        // ============================================================= //

        /// <summary>What <see cref="ApplyRssRatingAsync"/> did with one feed entry's rating.</summary>
        internal enum RssRatingOutcome { Imported, Updated, Skipped }

        /// <summary>
        /// Writes one RSS feed entry's rating without destroying what the feed
        /// does not carry.
        /// </summary>
        /// <remarks>
        /// A rating record is replaced whole, so the RSS sync used to delete a
        /// review written in StarTrack, and reset the date it was rated to "now",
        /// the moment the same film appeared in the member's Letterboxd feed.
        /// With push and diary logging on, that included entries StarTrack had
        /// just pushed itself. The CSV import was fixed for this long ago; this
        /// is the same rule for the RSS path:
        ///   * not rated here yet: import the stars;
        ///   * same stars: nothing new was rated, so nothing is written;
        ///   * different stars: take them, and keep the review.
        /// A review from the feed only ever fills a gap: one already written in
        /// StarTrack wins (the user's choice), and filling one is not a new
        /// rating, so it keeps the date the film was rated.
        /// </remarks>
        internal async Task<RssRatingOutcome> ApplyRssRatingAsync(
            string itemId, string userId, string userName, double stars,
            string? review = null, bool containsSpoilers = false)
        {
            var existing = await _ratingRepo.GetRatingsAsync(itemId).ConfigureAwait(false);
            var mine     = existing.UserRatings?.FirstOrDefault(r => r.UserId == userId);

            if (mine == null)
            {
                await _ratingRepo.SaveRatingAsync(itemId, userId, userName, stars, review, null, containsSpoilers).ConfigureAwait(false);
                return RssRatingOutcome.Imported;
            }

            var fillReview   = string.IsNullOrWhiteSpace(mine.Review) && !string.IsNullOrWhiteSpace(review);
            var starsChanged = Math.Abs(mine.Stars - stars) >= 0.01;

            if (!starsChanged && !fillReview)
                return RssRatingOutcome.Skipped;

            if (fillReview)
            {
                await _ratingRepo.SaveRatingAsync(
                    itemId, userId, userName, stars, review,
                    starsChanged ? null : mine.RatedAt, containsSpoilers).ConfigureAwait(false);
            }
            else
            {
                await _ratingRepo.SaveRatingAsync(itemId, userId, userName, stars, mine.Review, null).ConfigureAwait(false);
            }
            return RssRatingOutcome.Updated;
        }

        internal sealed class LetterboxdRssEntry
        {
            public string  Guid       { get; set; } = string.Empty;
            public string  FilmTitle  { get; set; } = string.Empty;
            public int?    FilmYear   { get; set; }
            public double? Rating     { get; set; }
            public DateTime? WatchedDate { get; set; }
            public bool    Rewatch    { get; set; }
            public bool    Liked      { get; set; }

            /// <summary>The review as StarTrack stores it (Letterboxd's own tags kept), or null.</summary>
            public string? Review     { get; set; }

            /// <summary>The member ticked "Contains spoilers" on Letterboxd.</summary>
            public bool    ContainsSpoilers { get; set; }
        }

        /// <summary>
        /// A feed entry is worth importing when it carries stars or a review.
        /// A review without stars still belongs in the diary; a bare watch with
        /// neither has nothing StarTrack would keep.
        /// </summary>
        internal static bool IsWorthImporting(LetterboxdRssEntry e)
            => e.Rating.HasValue || !string.IsNullOrEmpty(e.Review);

        internal static List<LetterboxdRssEntry> ParseRss(string xml)
        {
            var doc = XDocument.Parse(xml);
            var result = new List<LetterboxdRssEntry>();

            // Find the letterboxd: namespace dynamically (usually https://letterboxd.com)
            var lbNsUri = doc.Root?.Attributes()
                .FirstOrDefault(a => a.IsNamespaceDeclaration && a.Name.LocalName == "letterboxd")?.Value
                ?? "https://letterboxd.com";
            XNamespace lb = lbNsUri;

            var items = doc.Descendants("item");
            foreach (var item in items)
            {
                var entry = new LetterboxdRssEntry
                {
                    Guid      = item.Element("guid")?.Value ?? string.Empty,
                    FilmTitle = item.Element(lb + "filmTitle")?.Value ?? string.Empty
                };

                var yearStr = item.Element(lb + "filmYear")?.Value;
                if (int.TryParse(yearStr, out var yr)) entry.FilmYear = yr;

                var ratingStr = item.Element(lb + "memberRating")?.Value;
                if (double.TryParse(ratingStr, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var r))
                    entry.Rating = r;

                var watchedStr = item.Element(lb + "watchedDate")?.Value;
                if (DateTime.TryParse(watchedStr, out var wd)) entry.WatchedDate = wd;

                var rewatchStr = item.Element(lb + "rewatch")?.Value;
                entry.Rewatch = string.Equals(rewatchStr, "Yes", StringComparison.OrdinalIgnoreCase) ||
                                string.Equals(rewatchStr, "true", StringComparison.OrdinalIgnoreCase);

                // Letterboxd's RSS puts the like flag in <letterboxd:memberLike>
                // (values "Yes" / "No"). An earlier version of this parser
                // wrongly looked for <letterboxd:liked> which never exists,
                // so entry.Liked was always false and no likes were ever
                // mirrored from RSS. Keeping the legacy name as a fallback
                // in case Letterboxd ever aliases it.
                var likedStr = item.Element(lb + "memberLike")?.Value
                               ?? item.Element(lb + "liked")?.Value;
                entry.Liked = string.Equals(likedStr, "Yes", StringComparison.OrdinalIgnoreCase) ||
                              string.Equals(likedStr, "true", StringComparison.OrdinalIgnoreCase);

                // The review lives in <description>, as HTML, behind the poster
                // and (when ticked) the spoiler line. Only review items carry
                // one: a plain diary watch says "Watched on <date>." and lists
                // are a different kind of item altogether, so the guid decides.
                if (entry.Guid.StartsWith("letterboxd-review-", StringComparison.OrdinalIgnoreCase))
                {
                    var (text, spoilers) = LetterboxdReviewHtml.FromLetterboxdHtml(item.Element("description")?.Value);
                    if (text.Length > 0)
                    {
                        entry.Review           = text;
                        entry.ContainsSpoilers = spoilers;
                    }
                }

                // Fallback: some entries put title in <title> like "Film Name, 2022 - ★★★★½"
                if (string.IsNullOrEmpty(entry.FilmTitle))
                {
                    var titleEl = item.Element("title")?.Value;
                    if (!string.IsNullOrEmpty(titleEl))
                    {
                        var dash = titleEl.LastIndexOf('-');
                        var core = dash > 0 ? titleEl[..dash].Trim() : titleEl.Trim();
                        var comma = core.LastIndexOf(',');
                        if (comma > 0 && int.TryParse(core[(comma + 1)..].Trim(), out var ty))
                        {
                            entry.FilmTitle = core[..comma].Trim();
                            if (!entry.FilmYear.HasValue) entry.FilmYear = ty;
                        }
                        else
                        {
                            entry.FilmTitle = core;
                        }
                    }
                }

                if (!string.IsNullOrEmpty(entry.FilmTitle))
                    result.Add(entry);
            }
            return result;
        }
    }
}
