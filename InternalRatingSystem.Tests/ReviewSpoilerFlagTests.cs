using System;
using System.Linq;
using System.Threading.Tasks;
using Jellyfin.Plugin.InternalRating.Data;
using Jellyfin.Plugin.InternalRating.Models;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>
    /// A review's "contains spoilers" flag, which Letterboxd keeps as one flag
    /// per review. It has to survive every path a review takes, or a spoiler
    /// review quietly becomes readable to everyone on the server.
    ///
    /// The trap: many writers re-save a rating while KEEPING its review (the
    /// CSV import, the RSS sync, the pending queue). If a save without a flag
    /// meant "not a spoiler", each of them would silently clear it. So a save
    /// that does not say keeps the stored flag while the review is unchanged.
    /// </summary>
    public sealed class ReviewSpoilerFlagTests : IDisposable
    {
        private const string User = "0123456789abcdef0123456789abcdef";
        private const string Item = "fedcba9876543210fedcba9876543210";

        private readonly TestPaths _paths = new();
        private readonly RatingRepository _ratings;

        public ReviewSpoilerFlagTests() => _ratings = new RatingRepository(_paths);

        public void Dispose() => _paths.Dispose();

        private async Task<UserRatingDto> Mine()
            => (await _ratings.GetRatingsAsync(Item)).UserRatings.Single(r => r.UserId == User);

        [Fact]
        public async Task TheFlagIsStoredAndEveryReaderSeesIt()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 5.0, "The ending!", null, containsSpoilers: true);

            Assert.True((await Mine()).ContainsSpoilers);
            Assert.True((await _ratings.GetUserRatingsAsync(User)).Single().ContainsSpoilers);
            Assert.True((await _ratings.GetRecentAsync()).Single().ContainsSpoilers);
        }

        [Fact]
        public async Task ResavingTheSameReviewWithoutSayingKeepsTheFlag()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 4.0, "The ending!", null, containsSpoilers: true);

            await _ratings.SaveRatingAsync(Item, User, "Zack", 4.5, "The ending!", null);   // an import keeping the review

            Assert.True((await Mine()).ContainsSpoilers);
        }

        [Fact]
        public async Task ADifferentReviewDoesNotInheritTheFlag()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 4.0, "The ending!", null, containsSpoilers: true);

            await _ratings.SaveRatingAsync(Item, User, "Zack", 4.0, "Nothing to hide here.", null);

            Assert.False((await Mine()).ContainsSpoilers);
        }

        [Fact]
        public async Task SayingFalseClearsIt()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 4.0, "The ending!", null, containsSpoilers: true);

            await _ratings.SaveRatingAsync(Item, User, "Zack", 4.0, "The ending!", null, containsSpoilers: false);

            Assert.False((await Mine()).ContainsSpoilers);
        }

        [Fact]
        public async Task NoReviewMeansNoSpoilers()
        {
            await _ratings.SaveRatingAsync(Item, User, "Zack", 4.0, null, null, containsSpoilers: true);

            Assert.False((await Mine()).ContainsSpoilers);
        }

        [Fact]
        public async Task TheDiaryCopyOfTheReviewCarriesTheFlag()
        {
            var diary = new DiaryRepository(_paths);
            _ratings.RatingSaved += (u, i, st, rv, sp) => diary.ApplyRatingAsync(u, i, st, rv, sp);
            await diary.AddEntryAsync(User, new DiaryEntry { ItemId = Item, WatchedAt = DateTime.UtcNow, Stars = null });

            await _ratings.SaveRatingAsync(Item, User, "Zack", 5.0, "The ending!", null, containsSpoilers: true);

            var row = Assert.Single(await diary.GetEntriesAsync(User));
            Assert.Equal("The ending!", row.Review);
            Assert.True(row.ContainsSpoilers);
        }
    }
}
