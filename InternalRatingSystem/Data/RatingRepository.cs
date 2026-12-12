using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using Jellyfin.Plugin.InternalRating.Models;
using MediaBrowser.Common.Configuration;

namespace Jellyfin.Plugin.InternalRating.Data
{
    /// <summary>
    /// Read-only contract for retrieving a user's star-rating rows.
    /// Abstracted so that <c>RatingGatherer</c> (and tests) can swap in a fake
    /// without needing a real file system.
    /// </summary>
    public interface IRatingReader
    {
        /// <summary>Returns all ratings submitted by a specific user, newest first.</summary>
        Task<List<UserRatingEntry>> GetUserRatingsAsync(string userId, int limit = 10000);
    }

    /// <summary>
    /// Write contract for persisting ratings and reading the current star value
    /// for a single user+item pair. Used by <c>SyncOrchestrator</c> so that the
    /// orchestrator can be tested against a fake sink without a real file system.
    /// </summary>
    public interface IRatingSink
    {
        /// <summary>Inserts or replaces a user's rating for an item.</summary>
        /// <remarks>
        /// <paramref name="containsSpoilers"/> left null keeps the stored flag while
        /// the review text is unchanged, so a writer that re-saves a rating and
        /// keeps its review (every import does) cannot silently un-spoiler it.
        /// </remarks>
        Task SaveRatingAsync(string itemId, string userId, string userName, double stars, string? review, DateTime? ratedAt, bool? containsSpoilers = null);

        /// <summary>
        /// Returns the current star value for the given user+item, or <c>null</c>
        /// if the user has not yet rated that item.
        /// </summary>
        Task<double?> GetUserStarsAsync(string userId, string itemId);
    }

    /// <summary>
    /// Stores ratings as a JSON file in Jellyfin's data directory.
    /// No external dependencies required — uses only System.Text.Json (built into .NET 8).
    /// File location: &lt;jellyfin-data&gt;/data/InternalRating/ratings.json
    /// </summary>
    public sealed class RatingRepository : IDisposable, IRatingReader, IRatingSink
    {
        private readonly string _filePath;
        private readonly SemaphoreSlim _lock = new SemaphoreSlim(1, 1);
        private RatingsStore _store = new();

        private static readonly JsonSerializerOptions _jsonOptions = new()
        {
            WriteIndented             = true,
            PropertyNameCaseInsensitive = true,
            DefaultIgnoreCondition    = JsonIgnoreCondition.WhenWritingNull
        };

        public RatingRepository(IApplicationPaths applicationPaths)
        {
            var dir = Path.Combine(applicationPaths.DataPath, "InternalRating");
            Directory.CreateDirectory(dir);
            _filePath = Path.Combine(dir, "ratings.json");
            Load();
        }

        // ------------------------------------------------------------------ //
        // Public API
        // ------------------------------------------------------------------ //

        /// <summary>Returns the average rating and all individual scores for an item.</summary>
        public async Task<RatingsResponse> GetRatingsAsync(string itemId)
        {
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                var ratings = GetItemRatings(itemId);
                return BuildResponse(itemId, ratings);
            }
            finally { _lock.Release(); }
        }

        /// <summary>Returns all ratings submitted by a specific user, newest first.</summary>
        public async Task<List<UserRatingEntry>> GetUserRatingsAsync(string userId, int limit = 10000)
        {
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                return _store.Ratings
                    .SelectMany(kv => kv.Value
                        .Where(r => r.UserId == userId)
                        .Select(r => new UserRatingEntry
                        {
                            ItemId  = kv.Key,
                            Stars   = r.Stars,
                            Review  = r.Review,
                            ContainsSpoilers = r.ContainsSpoilers,
                            RatedAt = r.RatedAt
                        }))
                    .OrderByDescending(x => x.RatedAt)
                    .Take(limit)
                    .ToList();
            }
            finally { _lock.Release(); }
        }

        /// <summary>
        /// Returns the current star value that <paramref name="userId"/> gave to
        /// <paramref name="itemId"/>, or <c>null</c> if the user has not rated that item.
        /// </summary>
        public async Task<double?> GetUserStarsAsync(string userId, string itemId)
        {
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                var ratings = GetItemRatings(itemId);
                var entry   = ratings.FirstOrDefault(r => r.UserId == userId);
                return entry?.Stars;
            }
            finally { _lock.Release(); }
        }

        /// <summary>Returns the most-recently submitted ratings across all items.</summary>
        public async Task<List<RecentRatingDto>> GetRecentAsync(int limit = 20)
        {
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                return _store.Ratings
                    .SelectMany(kv => kv.Value.Select(r => new RecentRatingDto
                    {
                        ItemId   = kv.Key,
                        UserId   = r.UserId,
                        UserName = r.UserName,
                        Stars    = r.Stars,
                        Review   = r.Review,
                        ContainsSpoilers = r.ContainsSpoilers,
                        RatedAt  = r.RatedAt
                    }))
                    .OrderByDescending(x => x.RatedAt)
                    .Take(limit)
                    .ToList();
            }
            finally { _lock.Release(); }
        }

        /// <summary>
        /// Raised after a rating is stored, from every writer: the rating panel,
        /// Trakt/Simkl/Yamtrack pulls, Letterboxd and Serializd imports, the
        /// IMDb/CSV importers. Fired outside the lock.
        ///
        /// WHY: the diary keeps a row per viewing, and playback writes that row
        /// before the user has rated. Whoever then writes the rating — and there
        /// are seven such places — must put it on that row, or the diary shows
        /// "unrated" for a film the user demonstrably rated. Doing that in each
        /// writer was how it came to be done in one, behind an unrelated
        /// setting. One hook at the one choke point instead.
        /// </summary>
        public event Func<string, string, double, string?, bool, Task>? RatingSaved;

        /// <summary>Inserts or replaces a user's rating for an item.</summary>
        public Task SaveRatingAsync(string itemId, string userId, string userName, double stars, string? review = null)
        {
            return SaveRatingAsync(itemId, userId, userName, stars, review, null);
        }

        /// <summary>
        /// Overload that lets the caller specify the RatedAt timestamp
        /// directly. Used by the Letterboxd CSV importer so imported
        /// ratings keep their original Letterboxd date and sort correctly,
        /// instead of all clustering at "now".
        /// </summary>
        public async Task SaveRatingAsync(string itemId, string userId, string userName, double stars, string? review, DateTime? ratedAt, bool? containsSpoilers = null)
        {
            var text = string.IsNullOrWhiteSpace(review) ? null : review.Trim();
            bool spoilers;
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                var ratings = GetItemRatings(itemId);
                var existing = ratings.FirstOrDefault(r => r.UserId == userId);
                if (existing != null) ratings.Remove(existing);

                // No review, no spoilers. Not told: keep the flag while the text is the same.
                spoilers = text != null && (containsSpoilers
                    ?? (existing != null && existing.ContainsSpoilers && string.Equals(existing.Review, text, StringComparison.Ordinal)));

                ratings.Add(new StoredRating
                {
                    UserId   = userId,
                    UserName = userName,
                    Stars    = stars,
                    Review   = text,
                    ContainsSpoilers = spoilers,
                    RatedAt  = ratedAt ?? DateTime.UtcNow
                });

                _store.Ratings[itemId] = ratings;
                await SaveAsync().ConfigureAwait(false);
            }
            finally { _lock.Release(); }

            var handler = RatingSaved;
            if (handler != null)
            {
                try { await handler(userId, itemId, stars, review, spoilers).ConfigureAwait(false); }
                catch { /* a diary write must never fail the rating itself */ }
            }
        }

        /// <summary>Removes a user's rating for an item.</summary>
        public async Task DeleteRatingAsync(string itemId, string userId)
        {
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                var ratings = GetItemRatings(itemId);
                ratings.RemoveAll(r => r.UserId == userId);

                if (ratings.Count == 0)
                    _store.Ratings.Remove(itemId);
                else
                    _store.Ratings[itemId] = ratings;

                await SaveAsync().ConfigureAwait(false);
            }
            finally { _lock.Release(); }
        }

        /// <summary>Returns distinct user IDs that have at least one rating stored.</summary>
        public async Task<IReadOnlyCollection<string>> GetUserIdsWithRatingsAsync()
        {
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                return _store.Ratings.Values
                    .SelectMany(list => list.Select(r => r.UserId))
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
            }
            finally { _lock.Release(); }
        }

        /// <summary>Server-wide statistics.</summary>
        public (int TotalItems, int TotalRatings) GetStats()
        {
            _lock.Wait();
            try
            {
                var totalItems   = _store.Ratings.Count;
                var totalRatings = _store.Ratings.Values.Sum(v => v.Count);
                return (totalItems, totalRatings);
            }
            finally { _lock.Release(); }
        }

        /// <summary>Every item id with at least one rating.</summary>
        public async Task<IReadOnlyCollection<string>> GetAllItemIdsAsync()
        {
            await _lock.WaitAsync().ConfigureAwait(false);
            try { return _store.Ratings.Keys.ToList(); }
            finally { _lock.Release(); }
        }

        /// <summary>
        /// Moves every rating on <paramref name="oldId"/> to <paramref name="newId"/>:
        /// the file was replaced and Jellyfin gave the same title a new id. A user
        /// who has rated both keeps the later rating. Returns the number moved.
        /// </summary>
        public async Task<int> RenameItemAsync(string oldId, string newId)
        {
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                if (!_store.Ratings.Remove(oldId, out var old) || old.Count == 0) return 0;
                var target = GetItemRatings(newId);
                var moved = 0;
                foreach (var r in old)
                {
                    var dup = target.FirstOrDefault(t => t.UserId == r.UserId);
                    if (dup != null)
                    {
                        if (dup.RatedAt >= r.RatedAt) continue;
                        target.Remove(dup);
                    }
                    target.Add(r);
                    moved++;
                }
                _store.Ratings[newId] = target;
                await SaveAsync().ConfigureAwait(false);
                return moved;
            }
            finally { _lock.Release(); }
        }

        // ------------------------------------------------------------------ //
        // Private helpers
        // ------------------------------------------------------------------ //

        private List<StoredRating> GetItemRatings(string itemId)
        {
            return _store.Ratings.TryGetValue(itemId, out var list)
                ? list
                : new List<StoredRating>();
        }

        private static RatingsResponse BuildResponse(string itemId, List<StoredRating> ratings)
        {
            var avg = ratings.Count > 0
                ? Math.Round(ratings.Average(r => r.Stars), 1)
                : 0.0;

            return new RatingsResponse
            {
                ItemId        = itemId,
                AverageRating = avg,
                TotalRatings  = ratings.Count,
                UserRatings   = ratings
                    .OrderByDescending(r => r.RatedAt)
                    .Select(r => new UserRatingDto
                    {
                        UserId   = r.UserId,
                        UserName = r.UserName,
                        Stars    = r.Stars,
                        Review   = r.Review,
                        ContainsSpoilers = r.ContainsSpoilers,
                        RatedAt  = r.RatedAt
                    })
                    .ToList()
            };
        }

        private void Load()
        {
            if (!File.Exists(_filePath)) return;
            try
            {
                var json = File.ReadAllText(_filePath);
                _store = JsonSerializer.Deserialize<RatingsStore>(json, _jsonOptions)
                         ?? new RatingsStore();
            }
            catch
            {
                _store = new RatingsStore();
            }
        }

        private async Task SaveAsync()
        {
            var json = JsonSerializer.Serialize(_store, _jsonOptions);
            // Atomic write: write to .tmp then rename. Prevents the whole
            // ratings store being corrupted by a crash or power loss mid-write.
            var tmp = _filePath + ".tmp";
            await File.WriteAllTextAsync(tmp, json).ConfigureAwait(false);
            File.Move(tmp, _filePath, overwrite: true);
        }

        public void Dispose() => _lock.Dispose();

        // ------------------------------------------------------------------ //
        // Internal storage models (not exposed via API)
        // ------------------------------------------------------------------ //

        private sealed class RatingsStore
        {
            [JsonPropertyName("ratings")]
            public Dictionary<string, List<StoredRating>> Ratings { get; set; } = new();
        }

        private sealed class StoredRating
        {
            [JsonPropertyName("userId")]   public string   UserId   { get; set; } = string.Empty;
            [JsonPropertyName("userName")] public string   UserName { get; set; } = string.Empty;
            [JsonPropertyName("stars")]    public double   Stars    { get; set; }
            [JsonPropertyName("review")]   public string?  Review   { get; set; }
            [JsonPropertyName("containsSpoilers")] public bool ContainsSpoilers { get; set; }
            [JsonPropertyName("ratedAt")]  public DateTime RatedAt  { get; set; }
        }
    }
}
