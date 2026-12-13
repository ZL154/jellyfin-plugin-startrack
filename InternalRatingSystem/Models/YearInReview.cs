using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Jellyfin.Plugin.InternalRating.Models
{
    /// <summary>What the Year in Review builder needs to know about one library item.</summary>
    public sealed class YirItemInfo
    {
        public string Name { get; set; } = string.Empty;
        /// <summary>"movie", "series" or "other".</summary>
        public string Kind { get; set; } = "other";
        public long RunTimeTicks { get; set; }
        public int? ProductionYear { get; set; }
        public IReadOnlyList<string> Genres { get; set; } = Array.Empty<string>();
        /// <summary>(name, personId) pairs.</summary>
        public IReadOnlyList<(string Name, string Id)> Directors { get; set; } = Array.Empty<(string, string)>();
        public IReadOnlyList<(string Name, string Id)> Actors { get; set; } = Array.Empty<(string, string)>();
    }

    public sealed class YirFilmDto
    {
        [JsonPropertyName("itemId")] public string ItemId { get; set; } = string.Empty;
        [JsonPropertyName("name")] public string Name { get; set; } = string.Empty;
        [JsonPropertyName("productionYear")] public int? ProductionYear { get; set; }
        [JsonPropertyName("stars")] public double? Stars { get; set; }
        [JsonPropertyName("date")] public DateTime? Date { get; set; }
    }

    public sealed class YirCountDto
    {
        [JsonPropertyName("name")] public string Name { get; set; } = string.Empty;
        [JsonPropertyName("count")] public int Count { get; set; }
        [JsonPropertyName("personId")] public string? PersonId { get; set; }
    }

    public sealed class YirReviewDto
    {
        [JsonPropertyName("itemId")] public string ItemId { get; set; } = string.Empty;
        [JsonPropertyName("name")] public string Name { get; set; } = string.Empty;
        [JsonPropertyName("words")] public int Words { get; set; }
        [JsonPropertyName("likes")] public int Likes { get; set; }
        [JsonPropertyName("stars")] public double? Stars { get; set; }
        [JsonPropertyName("containsSpoilers")] public bool ContainsSpoilers { get; set; }
        /// <summary>Plain-text opening of the review. Null when it is hidden (spoilers, someone else's).</summary>
        [JsonPropertyName("excerpt")] public string? Excerpt { get; set; }
    }

    /// <summary>A member's year on StarTrack, Letterboxd "Year in Review" style.</summary>
    public sealed class YearInReviewDto
    {
        [JsonPropertyName("year")] public int Year { get; set; }
        [JsonPropertyName("userName")] public string UserName { get; set; } = string.Empty;
        [JsonPropertyName("isSelf")] public bool IsSelf { get; set; }
        /// <summary>False when the member hides their stats from others.</summary>
        [JsonPropertyName("visible")] public bool Visible { get; set; } = true;
        [JsonPropertyName("availableYears")] public List<int> AvailableYears { get; set; } = new();

        [JsonPropertyName("films")] public int Films { get; set; }
        [JsonPropertyName("movies")] public int Movies { get; set; }
        [JsonPropertyName("shows")] public int Shows { get; set; }
        [JsonPropertyName("diaryLogs")] public int DiaryLogs { get; set; }
        [JsonPropertyName("rewatches")] public int Rewatches { get; set; }
        [JsonPropertyName("hours")] public double Hours { get; set; }
        [JsonPropertyName("daysActive")] public int DaysActive { get; set; }

        [JsonPropertyName("ratingsCount")] public int RatingsCount { get; set; }
        [JsonPropertyName("avgRating")] public double? AvgRating { get; set; }
        /// <summary>10 half-star buckets: index 0 = ½★ … index 9 = 5★.</summary>
        [JsonPropertyName("histogram")] public int[] Histogram { get; set; } = new int[10];

        /// <summary>Watches per month, index 0 = January.</summary>
        [JsonPropertyName("months")] public int[] Months { get; set; } = new int[12];
        /// <summary>Watches per weekday, index 0 = Sunday (DayOfWeek order).</summary>
        [JsonPropertyName("weekdays")] public int[] Weekdays { get; set; } = new int[7];
        [JsonPropertyName("busiestMonth")] public int? BusiestMonth { get; set; }
        [JsonPropertyName("busiestWeekday")] public int? BusiestWeekday { get; set; }

        [JsonPropertyName("topRated")] public List<YirFilmDto> TopRated { get; set; } = new();
        [JsonPropertyName("firstFilm")] public YirFilmDto? FirstFilm { get; set; }
        [JsonPropertyName("lastFilm")] public YirFilmDto? LastFilm { get; set; }
        [JsonPropertyName("oldestFilm")] public YirFilmDto? OldestFilm { get; set; }
        [JsonPropertyName("longestFilm")] public YirFilmDto? LongestFilm { get; set; }
        [JsonPropertyName("longestFilmMinutes")] public int LongestFilmMinutes { get; set; }

        [JsonPropertyName("topGenres")] public List<YirCountDto> TopGenres { get; set; } = new();
        [JsonPropertyName("topDirectors")] public List<YirCountDto> TopDirectors { get; set; } = new();
        [JsonPropertyName("topActors")] public List<YirCountDto> TopActors { get; set; } = new();
        [JsonPropertyName("topDecade")] public string? TopDecade { get; set; }

        [JsonPropertyName("reviews")] public int Reviews { get; set; }
        [JsonPropertyName("reviewWords")] public int ReviewWords { get; set; }
        [JsonPropertyName("likesReceived")] public int LikesReceived { get; set; }
        [JsonPropertyName("longestReview")] public YirReviewDto? LongestReview { get; set; }
        [JsonPropertyName("mostLikedReview")] public YirReviewDto? MostLikedReview { get; set; }
    }

    /// <summary>
    /// Builds a <see cref="YearInReviewDto"/> from a member's ratings and diary.
    /// Pure: the library lookup and the likes come in as arguments, so it is unit tested without Jellyfin.
    /// A "watch" is a diary entry dated in the year, or a rating made in the year for a film with no diary entry that year.
    /// </summary>
    public static class YearInReviewBuilder
    {
        private const int PeopleCap = 300;
        private static readonly Regex Tags = new("<[^>]*>", RegexOptions.Compiled);
        private static readonly Regex Spaces = new(@"\s+", RegexOptions.Compiled);

        public static string PlainText(string? review)
        {
            if (string.IsNullOrWhiteSpace(review)) return string.Empty;
            var s = Tags.Replace(review, " ");
            s = s.Replace("&nbsp;", " ").Replace("&amp;", "&").Replace("&lt;", "<").Replace("&gt;", ">").Replace("&quot;", "\"").Replace("&#39;", "'");
            return Spaces.Replace(s, " ").Trim();
        }

        public static int WordCount(string? review)
        {
            var t = PlainText(review);
            return t.Length == 0 ? 0 : t.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length;
        }

        private static string Excerpt(string? review, int max = 280)
        {
            var t = PlainText(review);
            if (t.Length <= max) return t;
            var cut = t.LastIndexOf(' ', max);
            if (cut < max / 2) cut = max;
            return t.Substring(0, cut).TrimEnd() + "…";
        }

        private static string N(string id) => Guid.TryParse(id, out var g) ? g.ToString("N") : (id ?? string.Empty).Trim().ToLowerInvariant();

        /// <param name="likesByItem">Likes on this member's review, keyed by item id ("N" form).</param>
        /// <param name="resolve">Library lookup; null when the item no longer exists.</param>
        public static YearInReviewDto Build(
            int year,
            IReadOnlyList<UserRatingEntry> ratings,
            IReadOnlyList<DiaryEntry> diary,
            IReadOnlyDictionary<string, int> likesByItem,
            Func<string, YirItemInfo?> resolve,
            bool isSelf)
        {
            var dto = new YearInReviewDto { Year = year, IsSelf = isSelf };

            var years = new SortedSet<int>();
            foreach (var r in ratings) if (r.RatedAt.Year > 1900) years.Add(r.RatedAt.Year);
            foreach (var d in diary) if (d.WatchedAt.Year > 1900) years.Add(d.WatchedAt.Year);
            dto.AvailableYears = years.Reverse().ToList();

            var infoCache = new Dictionary<string, YirItemInfo?>(StringComparer.OrdinalIgnoreCase);
            YirItemInfo? Info(string id)
            {
                var k = N(id);
                if (!infoCache.TryGetValue(k, out var v)) { try { v = resolve(id); } catch { v = null; } infoCache[k] = v; }
                return v;
            }
            string NameOf(string id) => Info(id)?.Name ?? string.Empty;

            var yDiary = diary.Where(d => d.WatchedAt.Year == year).OrderBy(d => d.WatchedAt).ToList();
            var yRatings = ratings.Where(r => r.RatedAt.Year == year).ToList();
            var diaryItems = new HashSet<string>(yDiary.Select(d => N(d.ItemId)), StringComparer.OrdinalIgnoreCase);

            // Watch events: every diary log, plus ratings for films never logged this year.
            var events = new List<(string Item, DateTime At)>();
            foreach (var d in yDiary) events.Add((d.ItemId, d.WatchedAt));
            foreach (var r in yRatings) if (!diaryItems.Contains(N(r.ItemId))) events.Add((r.ItemId, r.RatedAt));
            events.Sort((a, b) => a.At.CompareTo(b.At));

            dto.DiaryLogs = yDiary.Count;
            dto.Rewatches = yDiary.Count(d => d.Rewatch);

            var films = new List<string>();
            var filmSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var e in events) if (filmSet.Add(N(e.Item))) films.Add(e.Item);
            dto.Films = films.Count;

            var days = new HashSet<DateTime>();
            long ticks = 0;
            foreach (var e in events)
            {
                dto.Months[e.At.Month - 1]++;
                dto.Weekdays[(int)e.At.DayOfWeek]++;
                days.Add(e.At.Date);
                ticks += Info(e.Item)?.RunTimeTicks ?? 0;
            }
            dto.DaysActive = days.Count;
            dto.Hours = Math.Round(TimeSpan.FromTicks(ticks).TotalHours, 1);
            if (events.Count > 0)
            {
                dto.BusiestMonth = Array.IndexOf(dto.Months, dto.Months.Max());
                dto.BusiestWeekday = Array.IndexOf(dto.Weekdays, dto.Weekdays.Max());
                var f = events[0]; var l = events[^1];
                dto.FirstFilm = new YirFilmDto { ItemId = N(f.Item), Name = NameOf(f.Item), ProductionYear = Info(f.Item)?.ProductionYear, Date = f.At };
                dto.LastFilm = new YirFilmDto { ItemId = N(l.Item), Name = NameOf(l.Item), ProductionYear = Info(l.Item)?.ProductionYear, Date = l.At };
            }

            // The year's verdict per film: the rating made this year, else the last starred diary log.
            var starsBy = new Dictionary<string, (double Stars, DateTime At)>(StringComparer.OrdinalIgnoreCase);
            foreach (var d in yDiary) if (d.Stars is > 0) starsBy[N(d.ItemId)] = (d.Stars.Value, d.WatchedAt);
            foreach (var r in yRatings) if (r.Stars > 0) starsBy[N(r.ItemId)] = (r.Stars, r.RatedAt);
            dto.RatingsCount = starsBy.Count;
            if (starsBy.Count > 0)
            {
                dto.AvgRating = Math.Round(starsBy.Values.Average(v => v.Stars), 2);
                foreach (var v in starsBy.Values)
                {
                    var b = (int)Math.Round(v.Stars * 2, MidpointRounding.AwayFromZero) - 1;
                    dto.Histogram[Math.Clamp(b, 0, 9)]++;
                }
                dto.TopRated = starsBy
                    .OrderByDescending(kv => kv.Value.Stars).ThenByDescending(kv => kv.Value.At)
                    .Select(kv => new YirFilmDto { ItemId = kv.Key, Name = NameOf(kv.Key), Stars = kv.Value.Stars, ProductionYear = Info(kv.Key)?.ProductionYear, Date = kv.Value.At })
                    .Where(f => f.Name.Length > 0)
                    .Take(5).ToList();
            }

            // Taste: genres, people, decades over the distinct films.
            var genre = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var dir = new Dictionary<string, (int C, string Id)>(StringComparer.OrdinalIgnoreCase);
            var act = new Dictionary<string, (int C, string Id)>(StringComparer.OrdinalIgnoreCase);
            var decade = new Dictionary<int, int>();
            YirItemInfo? oldest = null; string? oldestId = null;
            YirItemInfo? longest = null; string? longestId = null;
            var walked = 0;
            foreach (var id in films)
            {
                var info = Info(id);
                if (info == null) continue;
                if (info.Kind == "movie") dto.Movies++;
                else if (info.Kind == "series") dto.Shows++;
                foreach (var g in info.Genres) if (!string.IsNullOrWhiteSpace(g)) { genre.TryGetValue(g, out var c); genre[g] = c + 1; }
                if (walked++ < PeopleCap)
                {
                    foreach (var p in info.Directors.DistinctBy(p => p.Name)) { dir.TryGetValue(p.Name, out var c); dir[p.Name] = (c.C + 1, string.IsNullOrEmpty(c.Id) ? p.Id : c.Id); }
                    foreach (var p in info.Actors.DistinctBy(p => p.Name)) { act.TryGetValue(p.Name, out var c); act[p.Name] = (c.C + 1, string.IsNullOrEmpty(c.Id) ? p.Id : c.Id); }
                }
                if (info.ProductionYear is int py && py > 1800)
                {
                    var dec = py / 10 * 10; decade.TryGetValue(dec, out var c); decade[dec] = c + 1;
                    if (info.Kind == "movie" && (oldest == null || py < oldest.ProductionYear)) { oldest = info; oldestId = id; }
                }
                if (info.Kind == "movie" && info.RunTimeTicks > (longest?.RunTimeTicks ?? 0)) { longest = info; longestId = id; }
            }
            dto.TopGenres = genre.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase).Take(5)
                .Select(kv => new YirCountDto { Name = kv.Key, Count = kv.Value }).ToList();
            dto.TopDirectors = TopPeople(dir);
            dto.TopActors = TopPeople(act);
            if (decade.Count > 0) dto.TopDecade = decade.OrderByDescending(kv => kv.Value).ThenByDescending(kv => kv.Key).First().Key.ToString(CultureInfo.InvariantCulture) + "s";
            if (oldest != null) dto.OldestFilm = new YirFilmDto { ItemId = N(oldestId!), Name = oldest.Name, ProductionYear = oldest.ProductionYear };
            if (longest != null && TimeSpan.FromTicks(longest.RunTimeTicks).TotalMinutes >= 1)
            {
                dto.LongestFilm = new YirFilmDto { ItemId = N(longestId!), Name = longest.Name, ProductionYear = longest.ProductionYear };
                dto.LongestFilmMinutes = (int)Math.Round(TimeSpan.FromTicks(longest.RunTimeTicks).TotalMinutes);
            }

            // Reviews written this year: one per film (the rating's review wins over diary notes).
            var reviews = new Dictionary<string, (string Text, bool Spoilers, double? Stars, bool FromRating)>(StringComparer.OrdinalIgnoreCase);
            foreach (var d in yDiary) if (WordCount(d.Review) > 0) reviews[N(d.ItemId)] = (d.Review!, d.ContainsSpoilers, d.Stars, false);
            foreach (var r in yRatings) if (WordCount(r.Review) > 0) reviews[N(r.ItemId)] = (r.Review!, r.ContainsSpoilers, r.Stars, true);
            dto.Reviews = reviews.Count;
            YirReviewDto ToDto(string id, (string Text, bool Spoilers, double? Stars, bool FromRating) v, int likes) => new()
            {
                ItemId = id,
                Name = NameOf(id),
                Words = WordCount(v.Text),
                Likes = likes,
                Stars = v.Stars,
                ContainsSpoilers = v.Spoilers,
                Excerpt = v.Spoilers && !isSelf ? null : Excerpt(v.Text)
            };
            int LikesOf(string id, bool fromRating) => fromRating && likesByItem.TryGetValue(id, out var n) ? n : 0;
            foreach (var kv in reviews)
            {
                dto.ReviewWords += WordCount(kv.Value.Text);
                dto.LikesReceived += LikesOf(kv.Key, kv.Value.FromRating);
            }
            if (reviews.Count > 0)
            {
                var longestRev = reviews.OrderByDescending(kv => WordCount(kv.Value.Text)).First();
                dto.LongestReview = ToDto(longestRev.Key, longestRev.Value, LikesOf(longestRev.Key, longestRev.Value.FromRating));
                var liked = reviews.Select(kv => (kv, likes: LikesOf(kv.Key, kv.Value.FromRating)))
                    .Where(x => x.likes > 0).OrderByDescending(x => x.likes).ThenByDescending(x => WordCount(x.kv.Value.Text)).FirstOrDefault();
                if (liked.likes > 0) dto.MostLikedReview = ToDto(liked.kv.Key, liked.kv.Value, liked.likes);
            }
            return dto;
        }

        private static List<YirCountDto> TopPeople(Dictionary<string, (int C, string Id)> d) =>
            d.Where(kv => kv.Value.C > 1)
             .OrderByDescending(kv => kv.Value.C).ThenBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase).Take(5)
             .Select(kv => new YirCountDto { Name = kv.Key, Count = kv.Value.C, PersonId = string.IsNullOrEmpty(kv.Value.Id) ? null : kv.Value.Id })
             .ToList();
    }
}
