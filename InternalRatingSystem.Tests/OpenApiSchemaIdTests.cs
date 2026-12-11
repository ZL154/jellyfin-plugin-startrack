using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using MediaBrowser.Model.Dto;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>
    /// Swashbuckle keys every OpenAPI schema by a type's BARE name, in one
    /// namespace shared by the whole server and every plugin on it. Two types
    /// with the same short name anywhere in that set make schema generation
    /// throw, and GET /api-docs/openapi.json then returns 500 for the ENTIRE
    /// server — Swagger dead, and any tool that reads the document with it.
    ///
    /// StarTrack shipped exactly that from v1.2.0: a nested RecommendationDto
    /// that collided with Jellyfin's own MediaBrowser.Model.Dto.RecommendationDto.
    /// Nothing in the plugin misbehaved, which is why it went unnoticed — the
    /// breakage was in the host's API docs. Found by testing openapi.json on a
    /// 10.11.10 lab.
    ///
    /// This fails the build rather than letting the next DTO do it again.
    /// </summary>
    public class OpenApiSchemaIdTests
    {
        /// <summary>Every type StarTrack can put into an OpenAPI document.</summary>
        private static IEnumerable<Type> StarTrackApiTypes()
        {
            var asm = typeof(WidgetAsset).Assembly;
            foreach (var t in asm.GetTypes())
            {
                if (!t.IsPublic && !t.IsNestedPublic) continue;
                if (t.IsEnum || t.IsInterface) continue;
                // Controllers themselves are never schemas.
                if (t.Name.EndsWith("Controller", StringComparison.Ordinal)) continue;
                yield return t;
            }
        }

        [Fact]
        public void NoStarTrackTypeSharesAShortNameWithAJellyfinType()
        {
            // The assemblies whose public types share Swashbuckle's namespace
            // with ours on any server StarTrack runs on.
            var jellyfin = new[]
                {
                    typeof(BaseItemDto).Assembly,                               // MediaBrowser.Model
                    typeof(MediaBrowser.Controller.Entities.BaseItem).Assembly, // MediaBrowser.Controller
                }
                .SelectMany(SafeTypes)
                .Where(t => t.IsPublic)
                .Select(t => t.Name)
                .ToHashSet(StringComparer.Ordinal);

            var clashes = StarTrackApiTypes()
                .Select(t => t.Name)
                .Distinct(StringComparer.Ordinal)
                .Where(jellyfin.Contains)
                .OrderBy(n => n, StringComparer.Ordinal)
                .ToList();

            Assert.True(clashes.Count == 0,
                "These StarTrack types share a bare name with a Jellyfin type, which 500s " +
                "/api-docs/openapi.json for the whole server. Rename them (a StarTrack prefix " +
                "is the convention; JsonPropertyName keeps the wire format unchanged): " +
                string.Join(", ", clashes));
        }

        [Fact]
        public void NoTwoStarTrackTypesShareAShortNameWithEachOther()
        {
            // Two plugin DTOs of the same short name in different controllers
            // collide with each other just as readily.
            var dupes = StarTrackApiTypes()
                .GroupBy(t => t.Name, StringComparer.Ordinal)
                .Where(g => g.Select(t => t.FullName).Distinct(StringComparer.Ordinal).Count() > 1)
                .Select(g => g.Key)
                .OrderBy(n => n, StringComparer.Ordinal)
                .ToList();

            Assert.True(dupes.Count == 0,
                "Duplicate bare type names inside StarTrack: " + string.Join(", ", dupes));
        }

        [Fact]
        public void TheRecommendationDtoRenameIsStillInPlace()
        {
            // The specific regression, named, so the reason survives even if
            // someone loosens the sweep above.
            var names = StarTrackApiTypes().Select(t => t.Name).ToHashSet(StringComparer.Ordinal);
            Assert.DoesNotContain("RecommendationDto", names);
            Assert.Contains("StarTrackRecommendationDto", names);
        }

        private static IEnumerable<Type> SafeTypes(Assembly asm)
        {
            try { return asm.GetTypes(); }
            catch (ReflectionTypeLoadException ex) { return ex.Types.Where(t => t != null)!; }
        }
    }
}
