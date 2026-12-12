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

        // ---- plain text, for services that show tags literally (Serializd) ----

        [Fact]
        public void PlainTextDropsTheFormattingButKeepsTheWords()
        {
            Assert.Equal("Bold and italic.\n\nQuoted line.",
                LetterboxdReviewHtml.ToPlainText("<b>Bold</b> and <i>italic</i>.\n\n<blockquote>Quoted line.</blockquote>"));
        }

        [Fact]
        public void PlainTextKeepsALinksAddress()
        {
            Assert.Equal("see this (https://example.com/a) or https://example.com/b",
                LetterboxdReviewHtml.ToPlainText("see <a href=\"https://example.com/a\">this</a> or <a href=\"https://example.com/b\">https://example.com/b</a>"));
        }

        [Fact]
        public void PlainTextLeavesAPlainReviewAlone()
        {
            Assert.Equal("I <3 this & that", LetterboxdReviewHtml.ToPlainText("I <3 this & that"));
            Assert.Equal(string.Empty, LetterboxdReviewHtml.ToPlainText(null));
        }

        // ---- review pages (the one-off backfill of older reviews) ----

        // Trimmed from a real review page: the spoiler panel, the hidden
        // wrapper that holds the review, and the review body itself.
        private static string ReviewPage(bool spoilers, string body) =>
            "<html><head><meta name=\"description\" content=\"This review may contain spoilers.\"></head><body>" +
            "<div class=\"review\">" +
            (spoilers
                ? "<div class=\"js-spoiler-container\" data-js-hide-on-trigger=\"spoiler.reveal\"><section class=\"alert-panel\">" +
                  "<div class=\"body-text -small -reset\"> <p>This review may contain spoilers. <a href=\"#\" class=\"trigger\" data-js-trigger=\"spoiler.reveal\">I can handle the truth.</a></p> </div></section></div>" +
                  "<div class=\"body-text -prose -reset -hero\"\n\t\thidden\n\t\tdata-js-reveal-on-trigger=\"spoiler.reveal\"\n>\n\t\t\t<p><em>This review may contain spoilers.</em></p>"
                : "<div class=\"body-text -prose -reset -hero\">") +
            "<div class=\"\"><h3 class=\"hidden\">ZL154\u2019s review published on Letterboxd:</h3>" +
            "<div class=\"js-review-body\"\n\t\tlang=\"en\"\n\t\tdata-is-translatable=\"true\"\n\t>\n" + body + "\n</div></div></div></div>" +
            "<section><textarea name=\"review\"></textarea><input type=\"checkbox\" name=\"containsSpoilers\" /> Contains spoilers</section>" +
            "</body></html>";

        [Fact]
        public void AReviewPageGivesTheReviewAndItsSpoilerFlag()
        {
            var (text, spoilers) = LetterboxdReviewHtml.FromReviewPage(ReviewPage(true, HolyMountain));

            Assert.True(spoilers);
            Assert.StartsWith("<i><b>Enlightenment was never a place to reach.", text);
            Assert.DoesNotContain("may contain spoilers", text);
            Assert.DoesNotContain("published on Letterboxd", text);
        }

        [Fact]
        public void AReviewPageWithoutTheWarningIsNotFlagged()
        {
            // The page's edit form always says "Contains spoilers" and the meta
            // description can too; neither is the member's choice.
            var (text, spoilers) = LetterboxdReviewHtml.FromReviewPage(ReviewPage(false, "<p>Plain words.</p>"));

            Assert.False(spoilers);
            Assert.Equal("Plain words.", text);
        }

        [Fact]
        public void APageWithNoReviewGivesNothing()
        {
            Assert.Equal((string.Empty, false), LetterboxdReviewHtml.FromReviewPage("<html><body>Just a Moment...</body></html>"));
            Assert.Equal((string.Empty, false), LetterboxdReviewHtml.FromReviewPage(null));
        }
    }
}
