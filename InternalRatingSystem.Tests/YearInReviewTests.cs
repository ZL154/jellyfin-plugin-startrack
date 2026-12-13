using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Jellyfin.Plugin.InternalRating.Data;
using Jellyfin.Plugin.InternalRating.Models;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>Year in Review: what counts as a watch, the year's ratings, taste, and reviews.</summary>
    public class YearInReviewTests
    {
        private const string A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        private const string B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        private const string C = "cccccccccccccccccccccccccccccccc";
        private const string Show = "dddddddddddddddddddddddddddddddd";

        private static readonly Dictionary<string, YirItemInfo> Lib = new()
        {
            [A] = new YirItemInfo { Name = "Alpha", Kind = "movie", RunTimeTicks = TimeSpan.FromMinutes(120).Ticks, ProductionYear = 1972, Genres = new[] { "Drama", "Crime" },
                Directors = new[] { ("Dee Rector", "p1") }, Actors = new[] { ("Ann Actor", "p2"), ("Bo Actor", "p3") } },
            [B] = new YirItemInfo { Name = "Beta", Kind = "movie", RunTimeTicks = TimeSpan.FromMinutes(90).Ticks, ProductionYear = 1975, Genres = new[] { "Drama" },
                Directors = new[] { ("Dee Rector", "p1") }, Actors = new[] { ("Ann Actor", "p2") } },
            [C] = new YirItemInfo { Name = "Gamma", Kind = "movie", RunTimeTicks = TimeSpan.FromMinutes(200).Ticks, ProductionYear = 2001, Genres = new[] { "Comedy" } },
            [Show] = new YirItemInfo { Name = "Showy", Kind = "series", RunTimeTicks = 0, ProductionYear = 2019, Genres = new[] { "Drama" } },
        };

        private static YirItemInfo? Resolve(string id) => Lib.TryGetValue(id, out var v) ? v : null;
        private static readonly Dictionary<string, int> NoLikes = new();

        private static UserRatingEntry R(string id, double stars, string when, string? review = null, bool spoil = false) =>
            new() { ItemId = id, Stars = stars, RatedAt = DateTime.Parse(when + "T20:00:00Z").ToUniversalTime(), Review = review, ContainsSpoilers = spoil };

        private static DiaryEntry D(string id, string when, double? stars = null, bool rewatch = false, string? review = null) =>
            new() { ItemId = id, WatchedAt = DateTime.Parse(when + "T20:00:00Z").ToUniversalTime(), Stars = stars, Rewatch = rewatch, Review = review };

        [Fact]
        public void WatchesAreDiaryLogsPlusRatingsWithoutALog()
        {
            var ratings = new List<UserRatingEntry> { R(A, 4, "2026-03-02"), R(C, 3, "2026-07-10"), R(B, 5, "2025-01-01") };
            var diary = new List<DiaryEntry> { D(A, "2026-03-01"), D(A, "2026-05-01", rewatch: true), D(Show, "2026-05-03") };

            var y = YearInReviewBuilder.Build(2026, ratings, diary, NoLikes, Resolve, isSelf: true);

            Assert.Equal(3, y.Films);              // A, Show, C (B was rated last year)
            Assert.Equal(2, y.Movies);
            Assert.Equal(1, y.Shows);
            Assert.Equal(3, y.DiaryLogs);
            Assert.Equal(1, y.Rewatches);
            Assert.Equal(1, y.Months[2]);           // A logged in March; its March rating is not a second watch
            Assert.Equal(2, y.Months[4]);
            Assert.Equal(1, y.Months[6]);           // C rated in July with no log
            Assert.Equal(4, y.Months[0] + y.Months[2] + y.Months[4] + y.Months[6]);
            Assert.Equal(4, y.BusiestMonth);
            Assert.Equal((120 + 120 + 0 + 200) / 60.0, y.Hours, 1);
            Assert.Equal(new List<int> { 2026, 2025 }, y.AvailableYears);
            Assert.Equal("Alpha", y.FirstFilm!.Name);
            Assert.Equal("Gamma", y.LastFilm!.Name);
        }

        [Fact]
        public void RatingsHistogramAndTopRatedUseTheYearsVerdict()
        {
            var ratings = new List<UserRatingEntry> { R(A, 4.5, "2026-02-01"), R(B, 2, "2026-02-02") };
            var diary = new List<DiaryEntry> { D(A, "2026-01-05", stars: 3), D(C, "2026-04-01", stars: 5) };

            var y = YearInReviewBuilder.Build(2026, ratings, diary, NoLikes, Resolve, true);

            Assert.Equal(3, y.RatingsCount);
            Assert.Equal(1, y.Histogram[8]);       // 4.5 (the rating beats the earlier diary 3)
            Assert.Equal(1, y.Histogram[3]);       // 2
            Assert.Equal(1, y.Histogram[9]);       // 5
            Assert.Equal(0, y.Histogram[5]);
            Assert.Equal(new[] { "Gamma", "Alpha", "Beta" }, y.TopRated.ConvertAll(f => f.Name));
            Assert.Equal(3.83, y.AvgRating!.Value, 2);
        }

        [Fact]
        public void TasteCountsDistinctFilmsAndNeedsTwoForPeople()
        {
            var ratings = new List<UserRatingEntry> { R(A, 4, "2026-01-01"), R(B, 4, "2026-01-02"), R(C, 4, "2026-01-03") };
            var y = YearInReviewBuilder.Build(2026, ratings, new List<DiaryEntry> { D(A, "2026-06-01", rewatch: true) }, NoLikes, Resolve, true);

            Assert.Equal("Drama", y.TopGenres[0].Name);
            Assert.Equal(2, y.TopGenres[0].Count);
            Assert.Single(y.TopDirectors);
            Assert.Equal("Dee Rector", y.TopDirectors[0].Name);
            Assert.Equal("p1", y.TopDirectors[0].PersonId);
            Assert.Single(y.TopActors);            // Bo appears once, so is left out
            Assert.Equal("1970s", y.TopDecade);
            Assert.Equal("Alpha", y.OldestFilm!.Name);
            Assert.Equal("Gamma", y.LongestFilm!.Name);
            Assert.Equal(200, y.LongestFilmMinutes);
        }

        [Fact]
        public void ReviewsCountWordsLikesAndHideOthersSpoilers()
        {
            var ratings = new List<UserRatingEntry>
            {
                R(A, 4, "2026-01-01", "Short <b>and</b> sweet."),
                R(B, 3, "2026-01-02", "The ending: he walks away and nobody follows him home tonight", spoil: true),
            };
            var diary = new List<DiaryEntry> { D(C, "2026-03-01", review: "Diary note here") };
            var likes = new Dictionary<string, int> { [B] = 4, [A] = 1 };

            var mine = YearInReviewBuilder.Build(2026, ratings, diary, likes, Resolve, isSelf: true);
            Assert.Equal(3, mine.Reviews);
            Assert.Equal(3 + 11 + 3, mine.ReviewWords);
            Assert.Equal(5, mine.LikesReceived);
            Assert.Equal("Beta", mine.LongestReview!.Name);
            Assert.Equal(11, mine.LongestReview.Words);
            Assert.Equal("Beta", mine.MostLikedReview!.Name);
            Assert.Equal(4, mine.MostLikedReview.Likes);
            Assert.NotNull(mine.MostLikedReview.Excerpt);

            var theirs = YearInReviewBuilder.Build(2026, ratings, diary, likes, Resolve, isSelf: false);
            Assert.True(theirs.MostLikedReview!.ContainsSpoilers);
            Assert.Null(theirs.MostLikedReview.Excerpt);
            Assert.Equal("Short and sweet.", YearInReviewBuilder.PlainText(ratings[0].Review));
        }

        [Fact]
        public void EmptyYearIsAllZeros()
        {
            var y = YearInReviewBuilder.Build(2024, new List<UserRatingEntry> { R(A, 4, "2026-01-01") }, new List<DiaryEntry>(), NoLikes, Resolve, true);
            Assert.Equal(0, y.Films);
            Assert.Null(y.AvgRating);
            Assert.Null(y.BusiestMonth);
            Assert.Null(y.FirstFilm);
            Assert.Null(y.MostLikedReview);
            Assert.Equal(new List<int> { 2026 }, y.AvailableYears);
        }

        [Fact]
        public async Task LikeCountsForAuthorAreKeyedByItem()
        {
            using var paths = new TestPaths();
            var repo = new ReviewLikesRepository(paths);
            await repo.SetLikeAsync(A, "11111111111111111111111111111111", "22222222222222222222222222222222", true);
            await repo.SetLikeAsync(A, "11111111111111111111111111111111", "33333333333333333333333333333333", true);
            await repo.SetLikeAsync(B, "44444444444444444444444444444444", "22222222222222222222222222222222", true);
            var counts = await repo.GetCountsForAuthorAsync("11111111-1111-1111-1111-111111111111");
            Assert.Single(counts);
            Assert.Equal(2, counts[A]);
        }
    }
}
