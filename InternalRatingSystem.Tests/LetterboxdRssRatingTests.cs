using System;
using System.Linq;
using System.Threading.Tasks;
using Jellyfin.Plugin.InternalRating.Data;
using Jellyfin.Plugin.InternalRating.Letterboxd;
using Jellyfin.Plugin.InternalRating.Models;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>
    /// What the Letterboxd RSS sync (the hourly task and "Sync now") does to a
    /// rating the user already has.
    ///
    /// Found on a real server: the RSS path saved a fresh rating record for every
    /// feed entry. A record is replaced whole, so a review written in StarTrack
    /// was deleted and the date it was rated was reset to "now" the moment the
    /// same film turned up in the member's Letterboxd feed. With push and diary
    /// logging switched on, that includes the entry StarTrack had just pushed
    /// itself. The CSV import was fixed for exactly this long ago (an import that
    /// "updated" 54 ratings stamped all of them with today's date and dropped
    /// their reviews); the RSS path never got the same treatment.
    /// </summary>
    public sealed class LetterboxdRssRatingTests : IDisposable
    {
        private const string User = "0123456789abcdef0123456789abcdef";
        private const string Item = "fedcba9876543210fedcba9876543210";
        private static readonly DateTime RatedInStarTrack = new(2026, 12, 1, 20, 0, 0, DateTimeKind.Utc);

        private readonly TestPaths _paths = new();
        private readonly RatingRepository _ratings;
        private readonly LetterboxdSyncService _sync;

        public LetterboxdRssRatingTests()
        {
            _ratings = new RatingRepository(_paths);
            _sync = new LetterboxdSyncService(
                _ratings,
                new LetterboxdSettingsRepository(_paths),
                new UserInteractionsRepository(_paths),
                new DiaryRepository(_paths),
                libraryManager: null!,          // not reached: the item is already resolved
                NullLogger<LetterboxdSyncService>.Instance);
        }

        public void Dispose() => _paths.Dispose();

        private async Task<UserRatingDto> Mine()
            => (await _ratings.GetRatingsAsync(Item)).UserRatings!.Single(r => r.UserId == User);

        [Fact]
        public async Task AReviewWrittenInStarTrackSurvivesANewRatingFromTheFeed()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 3.0, "Written in StarTrack", RatedInStarTrack);

            var outcome = await _sync.ApplyRssRatingAsync(Item, User, "Zack", 5.0);

            var mine = await Mine();
            Assert.Equal(LetterboxdSyncService.RssRatingOutcome.Updated, outcome);
            Assert.Equal(5.0, mine.Stars);
            Assert.Equal("Written in StarTrack", mine.Review);
        }

        [Fact]
        public async Task AnUnchangedRatingIsLeftExactlyAsItWas()
        {
            // Nothing new was rated, so nothing is written: not the review, and
            // not the date, which used to jump to the moment of the sync.
            await _ratings.SaveRatingAsync(Item, User, "Zack", 5.0, "Written in StarTrack", RatedInStarTrack);

            var outcome = await _sync.ApplyRssRatingAsync(Item, User, "Zack", 5.0);

            var mine = await Mine();
            Assert.Equal(LetterboxdSyncService.RssRatingOutcome.Skipped, outcome);
            Assert.Equal(RatedInStarTrack, mine.RatedAt);
            Assert.Equal("Written in StarTrack", mine.Review);
        }

        [Fact]
        public async Task AFilmNotYetRatedHereIsImported()
        {
            var outcome = await _sync.ApplyRssRatingAsync(Item, User, "Zack", 4.5);

            var mine = await Mine();
            Assert.Equal(LetterboxdSyncService.RssRatingOutcome.Imported, outcome);
            Assert.Equal(4.5, mine.Stars);
            Assert.Null(mine.Review);
        }
    }
}
