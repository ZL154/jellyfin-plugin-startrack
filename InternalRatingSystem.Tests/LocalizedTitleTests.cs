using System;
using System.Collections.Generic;
using Jellyfin.Plugin.InternalRating.ExternalSync;
using Jellyfin.Plugin.InternalRating.Letterboxd;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.Movies;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>
    /// [#36, freakens] A library whose metadata language is not English could
    /// not sync with Letterboxd. Jellyfin's Name is the LOCALIZED title, so on
    /// a Spanish library The Shawshank Redemption is "Cadena perpetua", which
    /// matches nothing Letterboxd knows — while films that happen to keep their
    /// English title synced fine, which made the failure look arbitrary.
    ///
    /// OriginalTitle is the film's own-language title and is what these
    /// services index under, so it leads now and Name is the fallback. The
    /// TMDb id still comes first everywhere it is available — it is the only
    /// field that identifies a film unambiguously, and a title is a guess.
    /// </summary>
    public class LocalizedTitleTests
    {
        private static Movie M(string name, string? original = null, int? year = null) =>
            new Movie { Name = name, OriginalTitle = original, ProductionYear = year, Id = Guid.NewGuid() };

        private static LetterboxdSyncService.MovieLookup Lookup(params BaseItem[] items)
            => new LetterboxdSyncService.MovieLookup(new List<BaseItem>(items), NullLogger.Instance);

        // ------------------------------------------------------------------ //
        // Outbound: what StarTrack tells the remote the film is called
        // ------------------------------------------------------------------ //

        [Fact]
        public void TheOriginalTitleIsWhatGoesOut()
        {
            var item = M("Cadena perpetua", "The Shawshank Redemption", 1994);
            Assert.Equal("The Shawshank Redemption", ExternalIdResolver.PreferredTitle(item));
        }

        [Fact]
        public void TheLocalizedNameIsUsedWhenThereIsNoOriginalTitle()
        {
            // Most libraries have no OriginalTitle at all; those must behave
            // exactly as they did before.
            Assert.Equal("Inception", ExternalIdResolver.PreferredTitle(M("Inception", null, 2010)));
            Assert.Equal("Inception", ExternalIdResolver.PreferredTitle(M("Inception", "", 2010)));
            Assert.Equal("Inception", ExternalIdResolver.PreferredTitle(M("Inception", "   ", 2010)));
        }

        [Fact]
        public void AnItemWithNoTitleAtAllYieldsEmptyRatherThanNull()
        {
            // The CSV exporter and the providers both test the title for
            // emptiness; a null here would be a NullReferenceException on a
            // library item with broken metadata.
            Assert.Equal(string.Empty, ExternalIdResolver.PreferredTitle(new Movie { Id = Guid.NewGuid() }));
        }

        // ------------------------------------------------------------------ //
        // Inbound: finding the library's copy of a film the remote named
        // ------------------------------------------------------------------ //

        [Fact]
        public void EitherTitleFindsTheItem()
        {
            var item = M("Cadena perpetua", "The Shawshank Redemption", 1994);

            Assert.True(ExternalIdResolver.TitleMatches(
                item, ExternalIdResolver.NormalizeTitle("The Shawshank Redemption")));
            Assert.True(ExternalIdResolver.TitleMatches(
                item, ExternalIdResolver.NormalizeTitle("Cadena perpetua")));
        }

        [Fact]
        public void AnUnrelatedTitleStillDoesNotMatch()
        {
            var item = M("Cadena perpetua", "The Shawshank Redemption", 1994);
            Assert.False(ExternalIdResolver.TitleMatches(
                item, ExternalIdResolver.NormalizeTitle("The Green Mile")));
        }

        [Fact]
        public void AnEmptyTargetMatchesNothing()
        {
            // Otherwise an item with no title would match every unidentifiable
            // remote row, which is how a rating lands on the wrong film.
            var item = M("Cadena perpetua", "The Shawshank Redemption", 1994);
            Assert.False(ExternalIdResolver.TitleMatches(item, string.Empty));
        }

        // ------------------------------------------------------------------ //
        // The Letterboxd import lookup
        // ------------------------------------------------------------------ //

        [Fact]
        public void TheImportLookupFindsATranslatedFilmByItsOriginalTitle()
        {
            // This is freakens' case exactly: Letterboxd reports the English
            // title, the library holds the Spanish one.
            var lookup = Lookup(M("Cadena perpetua", "The Shawshank Redemption", 1994));

            var hit = lookup.Find("The Shawshank Redemption", 1994, out var ambiguous);

            Assert.NotNull(hit);
            Assert.Equal("Cadena perpetua", hit!.Name);
            Assert.False(ambiguous);
        }

        [Fact]
        public void TheImportLookupStillFindsItByTheLocalizedTitle()
        {
            // Whatever else changes, a user who renamed nothing keeps working.
            var lookup = Lookup(M("Cadena perpetua", "The Shawshank Redemption", 1994));
            Assert.NotNull(lookup.Find("Cadena perpetua", 1994, out _));
        }

        [Fact]
        public void TheYearIsStillAConstraintOnTheOriginalTitleToo()
        {
            // MovieLookupTests pins this for Name after a real corruption: a
            // sixteen-year gap once wrote a 1-star rating of the 2022 "Fall"
            // over a 4-star rating of the 2006 "The Fall". The new key must not
            // be a way around that.
            var lookup = Lookup(M("Caída", "The Fall", 2006));
            Assert.Null(lookup.Find("Fall", 2022, out _));
        }

        [Fact]
        public void AFilmWhoseTitlesAgreeIsNotIndexedTwice()
        {
            // English libraries set OriginalTitle equal to Name. Filing it
            // under the same key twice would make one copy of a film look like
            // two and report a phantom duplicate.
            var lookup = Lookup(M("Inception", "Inception", 2010));

            Assert.Equal(1, lookup.TotalMovies);
            Assert.Equal(1, lookup.UniqueNormalizedTitles);
            Assert.Empty(lookup.SameFilm(lookup.Find("Inception", 2010, out _)!));
        }

        [Fact]
        public void TwoFilmsSharingAnOriginalTitleAreBothFound()
        {
            // Remakes: the library may hold both, each localized differently.
            // The year decides, as it does for Name.
            var lookup = Lookup(
                M("Psicosis", "Psycho", 1960),
                M("Psicosis", "Psycho", 1998));

            Assert.Equal(1960, lookup.Find("Psycho", 1960, out _)!.ProductionYear);
            Assert.Equal(1998, lookup.Find("Psycho", 1998, out _)!.ProductionYear);
        }
    }
}
