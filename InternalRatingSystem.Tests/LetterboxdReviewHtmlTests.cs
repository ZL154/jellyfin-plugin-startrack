using Jellyfin.Plugin.InternalRating.Letterboxd;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>
    /// Turning the HTML Letterboxd PUBLISHES (feed descriptions, review pages)
    /// back into the text a member TYPES into Letterboxd's review box, which is
    /// what StarTrack stores: plain text with line breaks and Letterboxd's own
    /// small tag set (b, strong, i, em, blockquote, a href). Storing the typed
    /// form means a plain-text review written before formatting existed is
    /// already valid, and a review pushed back to Letterboxd arrives unchanged.
    ///
    /// The fixtures are real markup from a member's feed (trimmed).
    /// </summary>
    public sealed class LetterboxdReviewHtmlTests
    {
        private const string Poster =
            "<p><img src=\"https://a.ltrbxd.com/resized/film-poster/4/7/8/0/5/47805-the-holy-mountain-0-600-0-900-crop.jpg?v=d7002e900e\"/></p> ";

        private const string SpoilerLine = "<p><em>This review may contain spoilers.</em></p> ";

        private const string HolyMountain =
            "<p><i><b>Enlightenment was never a place to reach. It was living fully the good and the bad.</b></i></p>" +
            "<p>The thief and the planets spend the entire film seeking it.</p>" +
            "<p><br />The planets are like a cult with the Alchemist- the &quot;enlightenment grandmaster&quot; at the top, the Thief&#039;s desire.</p>";

        [Fact]
        public void ARealSpoilerReviewKeepsItsFormattingAndRaisesTheFlag()
        {
            var (text, spoilers) = LetterboxdReviewHtml.FromLetterboxdHtml(Poster + SpoilerLine + HolyMountain);

            Assert.True(spoilers);
            Assert.Equal(
                "<i><b>Enlightenment was never a place to reach. It was living fully the good and the bad.</b></i>\n\n" +
                "The thief and the planets spend the entire film seeking it.\n\n" +
                "The planets are like a cult with the Alchemist- the \"enlightenment grandmaster\" at the top, the Thief's desire.",
                text);
        }

        [Fact]
        public void TheSpoilerWarningIsAFlagNotPartOfTheReview()
        {
            var (text, _) = LetterboxdReviewHtml.FromLetterboxdHtml(Poster + SpoilerLine + "<p>Short.</p>");

            Assert.Equal("Short.", text);
        }

        [Fact]
        public void AReviewWithoutTheWarningIsNotASpoiler()
        {
            var (text, spoilers) = LetterboxdReviewHtml.FromLetterboxdHtml(Poster + "<p>Loved it.</p>");

            Assert.False(spoilers);
            Assert.Equal("Loved it.", text);
        }

        [Fact]
        public void APlainWatchIsNotAReview()
        {
            // 49 of the 51 entries in the real feed look like this.
            var (text, spoilers) = LetterboxdReviewHtml.FromLetterboxdHtml(Poster + "<p>Watched on Sunday December 6, 2026.</p> ");

            Assert.Equal(string.Empty, text);
            Assert.False(spoilers);
        }

        [Fact]
        public void QuotesAndLinksSurviveButOnlyWebLinks()
        {
            var html =
                "<p>Before.</p><blockquote><p>I can handle the truth.</p></blockquote><p>See " +
                "<a href=\"https://letterboxd.com/film/the-holy-mountain/\" rel=\"nofollow\">this</a> and " +
                "<a href=\"javascript:alert(1)\">that</a>.</p>";

            var (text, _) = LetterboxdReviewHtml.FromLetterboxdHtml(html);

            Assert.Equal(
                "Before.\n\n<blockquote>I can handle the truth.</blockquote>\n\n" +
                "See <a href=\"https://letterboxd.com/film/the-holy-mountain/\">this</a> and that.",
                text);
        }

        [Fact]
        public void AnythingOutsideLetterboxdsTagSetIsDroppedButItsTextKept()
        {
            var (text, _) = LetterboxdReviewHtml.FromLetterboxdHtml(
                "<p><span class=\"x\">Kept</span> <script>bad()</script><u>under</u></p>");

            Assert.Equal("Kept bad()under", text);
        }

        [Fact]
        public void NothingInGivesNothingOut()
        {
            Assert.Equal((string.Empty, false), LetterboxdReviewHtml.FromLetterboxdHtml(null));
            Assert.Equal((string.Empty, false), LetterboxdReviewHtml.FromLetterboxdHtml("   "));
        }
    }
}
