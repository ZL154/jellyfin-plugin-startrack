using System;
using System.Net;
using System.Text.RegularExpressions;

namespace Jellyfin.Plugin.InternalRating.Letterboxd
{
    /// <summary>
    /// Converts the HTML Letterboxd publishes for a review back into the text a
    /// member types into Letterboxd's review box, which is how StarTrack stores
    /// a review.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Letterboxd's review box takes plain text with line breaks plus a small set
    /// of tags: <c>b</c>, <c>strong</c>, <c>i</c>, <c>em</c>, <c>blockquote</c>
    /// and <c>a href</c>. Its feed and review pages publish that as HTML, with
    /// paragraphs as <c>&lt;p&gt;</c>, a poster image in front, and, for a review
    /// marked as containing spoilers, a "This review may contain spoilers." line.
    /// Spoilers are one flag per review; Letterboxd has no inline spoiler markup.
    /// </para>
    /// <para>
    /// Storing the typed form rather than the published HTML means every
    /// plain-text review written before formatting existed is already valid,
    /// and a review pushed back to Letterboxd arrives exactly as it left.
    /// Rendering is where safety lives: the widget escapes everything and
    /// re-allows only these exact tags, so nothing here needs to be trusted.
    /// </para>
    /// </remarks>
    public static class LetterboxdReviewHtml
    {
        private static readonly RegexOptions Opts = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

        private static readonly Regex PosterParagraph = new(@"<p>\s*<img\b[^>]*>\s*</p>", Opts);
        private static readonly Regex SpoilerLine     = new(@"<p>\s*<em>\s*This review may contain spoilers\.?\s*</em>\s*</p>", Opts);
        private static readonly Regex WatchedOnly     = new(@"^\s*<p>\s*Watched on [^<]*</p>\s*$", Opts);
        private static readonly Regex LineBreak       = new(@"<br\s*/?>", Opts);
        private static readonly Regex BlockBoundary   = new(@"</p>\s*<p\b[^>]*>|</p>\s*(?=<blockquote)|(?<=</blockquote>)\s*<p\b[^>]*>", Opts);
        private static readonly Regex Paragraph       = new(@"</?p\b[^>]*>", Opts);
        private static readonly Regex AnyTag          = new(@"<(/?)([a-z][a-z0-9]*)\b([^>]*)>", Opts);
        private static readonly Regex Href            = new(@"\bhref\s*=\s*(""([^""]*)""|'([^']*)')", Opts);

        private static readonly Regex ReviewBody   = new(@"<div\b[^>]*\bclass=""js-review-body""[^>]*>(.*?)</div>", Opts | RegexOptions.Singleline);
        private static readonly Regex SpoilerGuard = new(@"\bdata-js-reveal-on-trigger=""spoiler\.reveal""", Opts);

        /// <summary>
        /// A member's review page (<c>/{user}/film/{slug}/</c>) in; the review
        /// and its spoiler flag out, as <see cref="FromLetterboxdHtml"/> gives.
        /// </summary>
        /// <remarks>
        /// The review is the one <c>js-review-body</c> div; Letterboxd's review
        /// tags include no div, so the first closing div ends it. A spoiler
        /// review sits inside a wrapper that stays hidden until "I can handle the
        /// truth" is clicked, and that wrapper is the signal. The page's own edit
        /// form and meta description mention spoilers on every page, so plain
        /// text matches would flag them all.
        /// </remarks>
        public static (string Text, bool Spoilers) FromReviewPage(string? html)
        {
            if (string.IsNullOrWhiteSpace(html)) return (string.Empty, false);
            var m = ReviewBody.Match(html);
            if (!m.Success) return (string.Empty, false);

            var (text, _) = FromLetterboxdHtml(m.Groups[1].Value);
            if (text.Length == 0) return (string.Empty, false);
            var guard = SpoilerGuard.Match(html);
            return (text, guard.Success && guard.Index < m.Index);
        }

        private static readonly Regex LinkTag = new(@"<a\b[^>]*\bhref\s*=\s*""([^""]*)""[^>]*>(.*?)</a>", Opts | RegexOptions.Singleline);

        /// <summary>
        /// A stored review as plain text, for services that show tags literally
        /// (Serializd). Formatting is dropped; a link keeps its address in
        /// brackets unless its text already is the address.
        /// </summary>
        public static string ToPlainText(string? review)
        {
            if (string.IsNullOrWhiteSpace(review)) return string.Empty;
            var s = LinkTag.Replace(review, m =>
            {
                var url  = m.Groups[1].Value.Trim();
                var text = AnyTag.Replace(m.Groups[2].Value, string.Empty).Trim();
                if (text.Length == 0) return url;
                return string.Equals(text, url, StringComparison.OrdinalIgnoreCase) ? text : text + " (" + url + ")";
            });
            s = AnyTag.Replace(s, string.Empty);
            return s.Trim();
        }

        /// <summary>Letterboxd HTML in; the review as typed, and whether it is marked as a spoiler, out.</summary>
        /// <returns>An empty string when there is no review (a plain watch, or nothing at all).</returns>
        public static (string Text, bool Spoilers) FromLetterboxdHtml(string? html)
        {
            if (string.IsNullOrWhiteSpace(html)) return (string.Empty, false);

            var s = PosterParagraph.Replace(html, string.Empty);

            var spoilers = SpoilerLine.IsMatch(s);
            s = SpoilerLine.Replace(s, string.Empty);

            // A diary entry with no review is published as "Watched on <date>."
            if (WatchedOnly.IsMatch(s)) return (string.Empty, false);

            s = LineBreak.Replace(s, "\n");
            s = BlockBoundary.Replace(s, "\n\n");
            s = Paragraph.Replace(s, string.Empty);
            // A link whose opening tag is refused takes its closing tag with it.
            var openLinks = 0;
            s = AnyTag.Replace(s, m => KeepLetterboxdTag(m, ref openLinks));

            s = WebUtility.HtmlDecode(s);

            s = Regex.Replace(s, @"[ \t]*\n[ \t]*", "\n");
            s = Regex.Replace(s, @"\n{3,}", "\n\n");
            s = s.Trim();

            return (s, s.Length > 0 && spoilers);
        }

        private static string KeepLetterboxdTag(Match m, ref int openLinks)
        {
            var closing = m.Groups[1].Value.Length > 0;
            var name    = m.Groups[2].Value.ToLowerInvariant();

            switch (name)
            {
                case "b": case "strong": case "i": case "em": case "blockquote":
                    return closing ? "</" + name + ">" : "<" + name + ">";

                case "a":
                    if (closing)
                    {
                        if (openLinks == 0) return string.Empty;
                        openLinks--;
                        return "</a>";
                    }
                    var h = Href.Match(m.Groups[3].Value);
                    if (!h.Success) return string.Empty;
                    var url = WebUtility.HtmlDecode(h.Groups[2].Success ? h.Groups[2].Value : h.Groups[3].Value).Trim();
                    if (!IsWebUrl(url)) return string.Empty;
                    openLinks++;
                    return "<a href=\"" + url + "\">";

                default:
                    return string.Empty;   // drop the tag, keep its text
            }
        }

        private static bool IsWebUrl(string url) =>
            Uri.TryCreate(url, UriKind.Absolute, out var u)
            && (u.Scheme == Uri.UriSchemeHttp || u.Scheme == Uri.UriSchemeHttps)
            && url.IndexOfAny(new[] { '"', '<', '>', ' ', '\n' }) < 0;
    }
}
