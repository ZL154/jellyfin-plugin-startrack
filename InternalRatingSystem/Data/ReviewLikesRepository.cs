using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using MediaBrowser.Common.Configuration;

namespace Jellyfin.Plugin.InternalRating.Data
{
    /// <summary>
    /// Likes on reviews, as on Letterboxd: one heart per member per review.
    /// A review is identified by the film and its author (a member has one
    /// review per film), so the key is "itemId|authorId" and the value is the
    /// members who liked it. Ids are stored as lower-case "N" guids so a dashed
    /// and an undashed id are the same person.
    /// </summary>
    public sealed class ReviewLikesRepository : IDisposable
    {
        private readonly string _filePath;
        private readonly SemaphoreSlim _lock = new(1, 1);
        private ReviewLikesStore _store = new();

        private static readonly JsonSerializerOptions _jsonOptions = new()
        {
            WriteIndented = true,
            PropertyNameCaseInsensitive = true
        };

        public ReviewLikesRepository(IApplicationPaths applicationPaths)
        {
            var dir = Path.Combine(applicationPaths.DataPath, "InternalRating");
            Directory.CreateDirectory(dir);
            _filePath = Path.Combine(dir, "reviewlikes.json");
            Load();
        }

        /// <summary>Normalises a user or item id: a guid in "N" form, else the trimmed lower-case text.</summary>
        public static string Norm(string? id)
        {
            if (string.IsNullOrWhiteSpace(id)) return string.Empty;
            return Guid.TryParse(id, out var g) ? g.ToString("N") : id.Trim().ToLowerInvariant();
        }

        private static string Key(string itemId, string authorId) => Norm(itemId) + "|" + Norm(authorId);

        /// <summary>Likers per author for one film: authorId → members who liked that author's review.</summary>
        public async Task<Dictionary<string, List<string>>> GetForItemAsync(string itemId)
        {
            var prefix = Norm(itemId) + "|";
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                var result = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
                foreach (var kv in _store.Likes)
                {
                    if (!kv.Key.StartsWith(prefix, StringComparison.Ordinal)) continue;
                    result[kv.Key.Substring(prefix.Length)] = new List<string>(kv.Value);
                }
                return result;
            }
            finally { _lock.Release(); }
        }

        /// <summary>Like counts on every review one member wrote: itemId → likes.</summary>
        public async Task<Dictionary<string, int>> GetCountsForAuthorAsync(string authorId)
        {
            var suffix = "|" + Norm(authorId);
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
                foreach (var kv in _store.Likes)
                {
                    if (kv.Value.Count == 0 || !kv.Key.EndsWith(suffix, StringComparison.Ordinal)) continue;
                    result[kv.Key.Substring(0, kv.Key.Length - suffix.Length)] = kv.Value.Count;
                }
                return result;
            }
            finally { _lock.Release(); }
        }

        /// <summary>Adds or removes <paramref name="likerId"/>'s like. Members cannot like their own review.
        /// Returns the like count afterwards and whether the liker now likes it.</summary>
        public async Task<(int Count, bool Liked)> SetLikeAsync(string itemId, string authorId, string likerId, bool like)
        {
            var author = Norm(authorId);
            var liker = Norm(likerId);
            var key = Key(itemId, authorId);
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                _store.Likes.TryGetValue(key, out var list);
                if (author.Length == 0 || liker.Length == 0 || author == liker)
                    return (list?.Count ?? 0, false);

                list ??= new List<string>();
                var has = list.Contains(liker, StringComparer.OrdinalIgnoreCase);
                var changed = false;
                if (like && !has) { list.Add(liker); changed = true; }
                else if (!like && has) { list.RemoveAll(x => string.Equals(x, liker, StringComparison.OrdinalIgnoreCase)); changed = true; }

                if (list.Count == 0) _store.Likes.Remove(key);
                else _store.Likes[key] = list;

                if (changed) await SaveAsync().ConfigureAwait(false);
                return (list.Count, like);
            }
            finally { _lock.Release(); }
        }

        /// <summary>Drops every like on one review (the author removed their rating).</summary>
        public async Task RemoveReviewAsync(string itemId, string authorId)
        {
            var key = Key(itemId, authorId);
            await _lock.WaitAsync().ConfigureAwait(false);
            try
            {
                if (_store.Likes.Remove(key)) await SaveAsync().ConfigureAwait(false);
            }
            finally { _lock.Release(); }
        }

        private void Load()
        {
            if (!File.Exists(_filePath)) return;
            try
            {
                var json = File.ReadAllText(_filePath);
                _store = JsonSerializer.Deserialize<ReviewLikesStore>(json, _jsonOptions) ?? new ReviewLikesStore();
            }
            catch { _store = new ReviewLikesStore(); }
        }

        private async Task SaveAsync()
        {
            var json = JsonSerializer.Serialize(_store, _jsonOptions);
            var tmp = _filePath + ".tmp";
            await File.WriteAllTextAsync(tmp, json).ConfigureAwait(false);
            File.Move(tmp, _filePath, overwrite: true);
        }

        public void Dispose() => _lock.Dispose();
    }

    public sealed class ReviewLikesStore
    {
        [JsonPropertyName("likes")]
        public Dictionary<string, List<string>> Likes { get; set; } = new(StringComparer.Ordinal);
    }
}
