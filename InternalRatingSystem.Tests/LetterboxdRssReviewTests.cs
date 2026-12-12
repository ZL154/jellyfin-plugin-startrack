using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Jellyfin.Plugin.InternalRating.Data;
using Jellyfin.Plugin.InternalRating.Letterboxd;
using Jellyfin.Plugin.InternalRating.Models;
using MediaBrowser.Controller.Entities.Movies;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>
    /// Reviews written on Letterboxd reaching StarTrack through the member's RSS
    /// feed.
    ///
    /// Reported on a real server: a review written on Letterboxd never showed up.
    /// The feed carried it (the item's description holds the whole review, with
    /// its formatting and the spoiler warning) but the parser never read the
    /// description, the diary copy was written with Review = null, and a film
    /// not yet in the library was queued with its stars only. The rule for a
    /// clash, chosen by the user: the review already in StarTrack wins, and
    /// Letterboxd only fills a review that is missing.
    /// </summary>
    public sealed class LetterboxdRssReviewTests : IDisposable
    {
        private const string User = "0123456789abcdef0123456789abcdef";
        private static readonly DateTime RatedInStarTrack = new(2026, 12, 1, 20, 0, 0, DateTimeKind.Utc);

        private readonly TestPaths _paths = new();
        private readonly RatingRepository _ratings;
        private readonly DiaryRepository _diary;
        private readonly LetterboxdPendingStore _pending;
        private readonly LetterboxdSyncService _sync;
        private readonly Movie _holyMountain = new()
        {
            Id = Guid.Parse("fedcba98-7654-3210-fedc-ba9876543210"),
            Name = "The Holy Mountain", ProductionYear = 1973, Path = "/library/The Holy Mountain (1973).mkv"
        };
        private string Item => _holyMountain.Id.ToString("N");

        // Trimmed from a real feed: one review (with Letterboxd's spoiler line
        // and nested formatting) and one plain diary watch.
        private const string Feed = """
            <?xml version='1.0' encoding='utf-8'?>
            <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:letterboxd="https://letterboxd.com" xmlns:tmdb="https://themoviedb.org">
            <channel>
            <item> <title>The Holy Mountain, 1973 - ★★★★★ (contains spoilers)</title> <guid isPermaLink="false">letterboxd-review-1617364507</guid> <letterboxd:watchedDate>2026-12-06</letterboxd:watchedDate> <letterboxd:rewatch>No</letterboxd:rewatch> <letterboxd:filmTitle>The Holy Mountain</letterboxd:filmTitle> <letterboxd:filmYear>1973</letterboxd:filmYear> <letterboxd:memberRating>5.0</letterboxd:memberRating> <letterboxd:memberLike>Yes</letterboxd:memberLike> <description><![CDATA[ <p><img src="https://a.ltrbxd.com/poster.jpg"/></p> <p><em>This review may contain spoilers.</em></p> <p><i><b>Enlightenment was never a place to reach.</b></i></p><p>The thief&#039;s &quot;journey&quot;.</p> ]]></description> </item>
            <item> <title>Altered States, 1980 - ★★★★½</title> <guid isPermaLink="false">letterboxd-watch-1619004388</guid> <letterboxd:watchedDate>2026-12-06</letterboxd:watchedDate> <letterboxd:rewatch>No</letterboxd:rewatch> <letterboxd:filmTitle>Altered States</letterboxd:filmTitle> <letterboxd:filmYear>1980</letterboxd:filmYear> <letterboxd:memberRating>4.5</letterboxd:memberRating> <description><![CDATA[ <p><img src="https://a.ltrbxd.com/poster2.jpg"/></p> <p>Watched on Sunday December 6, 2026.</p> ]]></description> </item>
            <item> <title>Stalker, 1979</title> <guid isPermaLink="false">letterboxd-review-42</guid> <letterboxd:watchedDate>2026-12-05</letterboxd:watchedDate> <letterboxd:filmTitle>Stalker</letterboxd:filmTitle> <letterboxd:filmYear>1979</letterboxd:filmYear> <description><![CDATA[ <p><img src="https://a.ltrbxd.com/poster3.jpg"/></p> <p>No stars, just words.</p> ]]></description> </item>
            </channel>
            </rss>
            """;

        public LetterboxdRssReviewTests()
        {
            _ratings = new RatingRepository(_paths);
            _diary   = new DiaryRepository(_paths);
            _pending = new LetterboxdPendingStore(Path.Combine(_paths.DataPath, "letterboxd-pending.json"));
            _sync = new LetterboxdSyncService(
                _ratings,
                new LetterboxdSettingsRepository(_paths),
                new UserInteractionsRepository(_paths),
                _diary,
                libraryManager: null!,          // every lookup here is passed in
                NullLogger<LetterboxdSyncService>.Instance,
                _pending);
        }

        public void Dispose() => _paths.Dispose();

        private async Task<UserRatingDto> Mine()
            => (await _ratings.GetRatingsAsync(Item)).UserRatings!.Single(r => r.UserId == User);

        // ---- reading the feed ----

        [Fact]
        public void AReviewItemCarriesItsFormattedTextAndTheSpoilerFlag()
        {
            var e = LetterboxdSyncService.ParseRss(Feed).Single(x => x.FilmTitle == "The Holy Mountain");

            Assert.Equal("<i><b>Enlightenment was never a place to reach.</b></i>\n\nThe thief's \"journey\".", e.Review);
            Assert.True(e.ContainsSpoilers);
        }

        [Fact]
        public void APlainWatchHasNoReview()
        {
            var e = LetterboxdSyncService.ParseRss(Feed).Single(x => x.FilmTitle == "Altered States");

            Assert.Null(e.Review);
            Assert.False(e.ContainsSpoilers);
        }

        [Fact]
        public void AnUnratedReviewIsStillImportedButAnUnratedWatchIsNot()
        {
            var entries = LetterboxdSyncService.ParseRss(Feed);
            var stalker = entries.Single(x => x.FilmTitle == "Stalker");

            Assert.Null(stalker.Rating);
            Assert.Equal("No stars, just words.", stalker.Review);
            Assert.True(LetterboxdSyncService.IsWorthImporting(stalker));
            Assert.False(LetterboxdSyncService.IsWorthImporting(new LetterboxdSyncService.LetterboxdRssEntry { FilmTitle = "x" }));
        }

        // ---- writing the rating ----

        [Fact]
        public async Task ANewFilmIsImportedWithItsReviewAndSpoilerFlag()
        {
            var outcome = await _sync.ApplyRssRatingAsync(Item, User, "Zack", 5.0, "Words", true);

            var mine = await Mine();
            Assert.Equal(LetterboxdSyncService.RssRatingOutcome.Imported, outcome);
            Assert.Equal("Words", mine.Review);
            Assert.True(mine.ContainsSpoilers);
        }

        [Fact]
        public async Task AReviewAlreadyInStarTrackIsNotReplacedByLetterboxds()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 5.0, "Written in StarTrack", RatedInStarTrack);

            var outcome = await _sync.ApplyRssRatingAsync(Item, User, "Zack", 5.0, "Written on Letterboxd", true);

            var mine = await Mine();
            Assert.Equal(LetterboxdSyncService.RssRatingOutcome.Skipped, outcome);
            Assert.Equal("Written in StarTrack", mine.Review);
            Assert.False(mine.ContainsSpoilers);
        }

        [Fact]
        public async Task AMissingReviewIsFilledEvenWhenTheStarsAreUnchanged()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 5.0, null, RatedInStarTrack);

            var outcome = await _sync.ApplyRssRatingAsync(Item, User, "Zack", 5.0, "Written on Letterboxd", true);

            var mine = await Mine();
            Assert.Equal(LetterboxdSyncService.RssRatingOutcome.Updated, outcome);
            Assert.Equal("Written on Letterboxd", mine.Review);
            Assert.True(mine.ContainsSpoilers);
            Assert.Equal(RatedInStarTrack, mine.RatedAt);   // filling a review is not a new rating
        }

        // ---- the "not in the library yet" queue ----

        [Fact]
        public async Task AQueuedRatingBringsItsReviewWhenTheFilmArrives()
        {
            await _pending.MergeAsync(User, new[]
            {
                (LetterboxdSyncService.NormalizeTitle("The Holy Mountain"), new LetterboxdPendingRow
                {
                    Kind = LetterboxdPendingKind.Rating, Name = "The Holy Mountain", Year = 1973,
                    Rating = 5.0, Date = new DateTime(2026, 12, 6, 0, 0, 0, DateTimeKind.Utc),
                    Review = "Words", ContainsSpoilers = true
                })
            });

            var applied = await _sync.RetryPendingAsync(User, "Zack",
                new LetterboxdSyncService.MovieLookup(new[] { _holyMountain }, NullLogger.Instance));

            var mine = await Mine();
            Assert.Equal(1, applied);
            Assert.Equal("Words", mine.Review);
            Assert.True(mine.ContainsSpoilers);
        }

        [Fact]
        public async Task AQueuedReviewFillsARatingMadeHereInTheMeantime()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 4.0, null, RatedInStarTrack);
            await _pending.MergeAsync(User, new[]
            {
                (LetterboxdSyncService.NormalizeTitle("The Holy Mountain"), new LetterboxdPendingRow
                {
                    Kind = LetterboxdPendingKind.Rating, Name = "The Holy Mountain", Year = 1973,
                    Rating = 5.0, Review = "Words", ContainsSpoilers = true
                })
            });

            await _sync.RetryPendingAsync(User, "Zack",
                new LetterboxdSyncService.MovieLookup(new[] { _holyMountain }, NullLogger.Instance));

            var mine = await Mine();
            Assert.Equal(4.0, mine.Stars);                  // the rating made here still wins
            Assert.Equal("Words", mine.Review);
            Assert.True(mine.ContainsSpoilers);
        }

        // ---- the one-off backfill from review pages (full sync) ----

        private readonly Movie _stalker = new()
        {
            Id = Guid.Parse("11111111-2222-3333-4444-555555555555"),
            Name = "Stalker", ProductionYear = 1979, Path = "/library/Stalker (1979).mkv"
        };

        private LetterboxdSyncService.MovieLookup Library()
            => new(new[] { _holyMountain, _stalker }, NullLogger.Instance);

        private static LetterboxdDiaryPageRow Row(string title, int year, string slug, double? stars = 5.0, bool hasReview = true)
            => new(title, year, slug, new DateTime(2026, 12, 6, 0, 0, 0, DateTimeKind.Utc), stars, false, false, hasReview);

        private const string SpoilerPage =
            "<div data-js-reveal-on-trigger=\"spoiler.reveal\"><p><em>This review may contain spoilers.</em></p>" +
            "<div class=\"js-review-body\" lang=\"en\"><p><b>From the page.</b></p></div></div>";

        private Task<int> Backfill(Func<string, Task<string?>> fetch, int max = 100, params LetterboxdDiaryPageRow[] rows)
            => _sync.BackfillReviewsAsync(User, "Zack", rows, Library(), fetch, default, max, TimeSpan.Zero);

        [Fact]
        public async Task TheBackfillFillsARatingThatHasNoReview()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 5.0, null, RatedInStarTrack);
            var asked = new System.Collections.Generic.List<string>();

            var filled = await Backfill(s => { asked.Add(s); return Task.FromResult<string?>(SpoilerPage); },
                100, Row("The Holy Mountain", 1973, "the-holy-mountain"));

            var mine = await Mine();
            Assert.Equal(1, filled);
            Assert.Equal(new[] { "the-holy-mountain" }, asked);
            Assert.Equal("<b>From the page.</b>", mine.Review);
            Assert.True(mine.ContainsSpoilers);
            Assert.Equal(5.0, mine.Stars);
            Assert.Equal(RatedInStarTrack, mine.RatedAt);
        }

        [Fact]
        public async Task TheBackfillNeverFetchesForAFilmThatAlreadyHasAReview()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 5.0, "Written in StarTrack", RatedInStarTrack);
            var asked = 0;

            var filled = await Backfill(_ => { asked++; return Task.FromResult<string?>(SpoilerPage); },
                100, Row("The Holy Mountain", 1973, "the-holy-mountain"));

            Assert.Equal(0, filled);
            Assert.Equal(0, asked);
            Assert.Equal("Written in StarTrack", (await Mine()).Review);
        }

        [Fact]
        public async Task TheBackfillSkipsFilmsNotInTheLibraryAndRowsWithoutAReview()
        {
            var asked = 0;

            await Backfill(_ => { asked++; return Task.FromResult<string?>(SpoilerPage); }, 100,
                Row("Dune", 2021, "dune-2021"),
                Row("The Holy Mountain", 1973, "the-holy-mountain", hasReview: false));

            Assert.Equal(0, asked);
        }

        [Fact]
        public async Task AnUnratedFilmGetsItsReviewInTheDiary()
        {
            var filled = await Backfill(_ => Task.FromResult<string?>(SpoilerPage), 100,
                Row("Stalker", 1979, "stalker", stars: null));

            var entry = Assert.Single(await _diary.GetEntriesAsync(User));
            Assert.Equal(1, filled);
            Assert.Equal(_stalker.Id.ToString("N"), entry.ItemId);
            Assert.Equal("<b>From the page.</b>", entry.Review);
            Assert.True(entry.ContainsSpoilers);
        }

        [Fact]
        public async Task TheBackfillStopsAtItsCapAndTheNextRunPicksUpTheRest()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 5.0, null, RatedInStarTrack);
            var rows = new[] { Row("The Holy Mountain", 1973, "the-holy-mountain"), Row("Stalker", 1979, "stalker", stars: null) };
            var asked = new System.Collections.Generic.List<string>();
            Func<string, Task<string?>> fetch = s => { asked.Add(s); return Task.FromResult<string?>(SpoilerPage); };

            Assert.Equal(1, await Backfill(fetch, 1, rows));
            Assert.Equal(1, await Backfill(fetch, 1, rows));
            Assert.Equal(0, await Backfill(fetch, 1, rows));

            Assert.Equal(2, asked.Count);
            Assert.Equal(2, asked.Distinct().Count());   // nothing fetched twice
        }

        [Fact]
        public async Task TheBackfillGivesUpAfterThreeFailedFetchesInARow()
        {
            var rows = Enumerable.Range(1, 6)
                .Select(i => Row("Stalker", 1979, "stalker-" + i, stars: null))
                .ToArray();
            var asked = 0;

            await Backfill(_ => { asked++; return Task.FromResult<string?>(null); }, 100, rows);

            Assert.Equal(3, asked);
        }

        // ---- the diary copy ----

        [Fact]
        public async Task AnImportedDiaryEntryFillsTheReviewOfOneAlreadyLoggedThatDay()
        {
            var day = new DateTime(2026, 12, 6, 12, 0, 0, DateTimeKind.Utc);
            await _diary.ImportEntriesAsync(User, new[] { new DiaryEntry { ItemId = Item, WatchedAt = day, Stars = 5.0 } });

            var changed = await _diary.ImportEntriesAsync(User, new[]
            {
                new DiaryEntry { ItemId = Item, WatchedAt = day, Stars = 5.0, Review = "Words", ContainsSpoilers = true }
            });

            var entry = Assert.Single(await _diary.GetEntriesAsync(User));
            Assert.Equal(1, changed);
            Assert.Equal("Words", entry.Review);
            Assert.True(entry.ContainsSpoilers);
        }

        [Fact]
        public async Task AnImportedDiaryEntryLeavesAReviewAlreadyLoggedThatDayAlone()
        {
            var day = new DateTime(2026, 12, 6, 12, 0, 0, DateTimeKind.Utc);
            await _diary.ImportEntriesAsync(User, new[] { new DiaryEntry { ItemId = Item, WatchedAt = day, Stars = 5.0, Review = "Mine" } });

            var changed = await _diary.ImportEntriesAsync(User, new[]
            {
                new DiaryEntry { ItemId = Item, WatchedAt = day, Stars = 5.0, Review = "Words", ContainsSpoilers = true }
            });

            var entry = Assert.Single(await _diary.GetEntriesAsync(User));
            Assert.Equal(0, changed);
            Assert.Equal("Mine", entry.Review);
            Assert.False(entry.ContainsSpoilers);
        }
    }
}
