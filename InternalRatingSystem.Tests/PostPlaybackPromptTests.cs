using System;
using System.IO;
using System.Text.RegularExpressions;
using Jellyfin.Plugin.InternalRating;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>
    /// The post-playback rating prompt lives in widget.js, so these read the
    /// embedded script and pin the decisions it rests on. They cannot execute
    /// it — there is no JS runtime in this suite — so they are deliberately
    /// about the shape of the fix rather than its arithmetic: each one is a
    /// line that, if it went missing, would bring back a bug somebody filed.
    ///
    /// [#34, autolusi] Three rounds of this:
    ///   1. The prompt never appeared on Jellyfin 12, because the detector
    ///      tested whether #videoOsdPage EXISTED and JF12 keeps it in the DOM
    ///      for the whole session. Fixed in 1.8.2 by requiring it on screen.
    ///   2. With that fixed, a binge still produced nothing: episode A is
    ///      replaced by episode B inside the same player, so the player never
    ///      goes inactive and the falling edge the detector waited for never
    ///      arrived.
    ///   3. And because _lastPlayedId had already been overwritten with B,
    ///      leaving the player part-way through B asked about B — the episode
    ///      he had not finished — instead of A.
    /// </summary>
    public class PostPlaybackPromptTests
    {
        private static readonly Lazy<string> _widget = new(() =>
        {
            var asm = typeof(WidgetAsset).Assembly;
            using var stream = asm.GetManifestResourceStream("Jellyfin.Plugin.InternalRating.Web.widget.js");
            Assert.NotNull(stream);
            using var reader = new StreamReader(stream!);
            return reader.ReadToEnd();
        });

        private static string Widget => _widget.Value;

        [Fact]
        public void TheScriptIsActuallyEmbedded()
        {
            // If this fails the rest are vacuous.
            Assert.Contains("startPostPlaybackPopup", Widget, StringComparison.Ordinal);
        }

        [Fact]
        public void AnItemChangeCountsAsTheEndOfTheItem()
        {
            // The fix for the binge case: a new id while the player stays
            // active means the previous one finished. Without this the only
            // trigger is the player closing, which a binge never does.
            Assert.Contains("function _observePlaying(id)", Widget, StringComparison.Ordinal);
            Assert.Matches(
                new Regex(@"_observePlaying\(sid\)", RegexOptions.None),
                Widget);
        }

        [Fact]
        public void TheItemAskedAboutIsTheOneThatFinishedNotTheOneNowPlaying()
        {
            // The whole of complaint (3): capture the outgoing id BEFORE
            // advancing to the new one, and prompt about the capture.
            Assert.Matches(
                new Regex(@"var finished = _lastPlayedId;\s*\r?\n\s*_lastPlayedId = id;", RegexOptions.None),
                Widget);
            Assert.Contains("_maybePromptFor(finished, true)", Widget, StringComparison.Ordinal);
        }

        [Fact]
        public void AnItemChangeHasToBeSeenTwiceBeforeItCounts()
        {
            // The URL and /Sessions disagree for a moment at every transition.
            // Acting on the first disagreement would prompt about whichever
            // source lost the race — the same mistake as #21, where a stale
            // lookup offered the Movies library to rate instead of the film.
            Assert.Matches(new Regex(@"_ppNextSeen < 2", RegexOptions.None), Widget);
        }

        [Fact]
        public void TheUrlIsOnlyABootstrapOnceTheServerHasAnswered()
        {
            // Feeding both the URL id and the /Sessions id into the detector
            // makes it oscillate between them and prompt repeatedly, so the
            // URL is read only while /Sessions has told us nothing yet.
            Assert.Matches(
                new Regex(@"if \(!_lastSessionNowPlaying\) \{\s*\r?\n\s*var id = currentPlayingId\(\);", RegexOptions.None),
                Widget);
        }

        [Fact]
        public void NoItemIsAskedAboutTwice()
        {
            Assert.Contains("_ppPrompted = Object.create(null)", Widget, StringComparison.Ordinal);
            Assert.Contains("if (!itemId || _ppPrompted[itemId]) return;", Widget, StringComparison.Ordinal);
        }

        [Fact]
        public void AnItemThatFinishedWhileAnotherPromptWasUpIsQueuedNotLost()
        {
            // Caught on a 12.4 lab: three episodes autoplayed, and episode 2
            // was never asked about. Its prompt was declined because episode
            // 1's toast was still on screen, and nothing retried. Finished
            // items queue now and the heartbeat drains them in watch order.
            Assert.Contains("_ppPending", Widget, StringComparison.Ordinal);
            Assert.Contains("function _ppDrain()", Widget, StringComparison.Ordinal);
            // Drained from the heartbeat, not only on arrival.
            Assert.Matches(
                new Regex(@"_ppDrain\(\);\s*//[^
]*
\s*var active = isPlayerLikelyActive\(\);", RegexOptions.None),
                Widget);
            // Still queued when it would not render, so the next tick retries.
            Assert.Contains("if (document.getElementById('ir-pp-prompt')) return;   // screen is busy",
                            Widget, StringComparison.Ordinal);
        }

        [Fact]
        public void TheSameItemIsNotQueuedTwice()
        {
            Assert.Contains("already waiting", Widget, StringComparison.Ordinal);
        }

        [Fact]
        public void APromptThatDidNotRenderIsNotCountedAsHavingAsked()
        {
            // showPostPlaybackPrompt bails out when one is already on screen.
            // Marking the item asked-about regardless would silently skip it:
            // it is marked, and removed from the queue, only once a toast is
            // genuinely up.
            Assert.Matches(
                new Regex(@"if \(showPostPlaybackPrompt\(next\.id, label, next\.active\)\) \{\s*\r?\n\s*_ppPrompted\[next\.id\] = true;", RegexOptions.None),
                Widget);
            Assert.Contains("if (document.getElementById('ir-pp-prompt')) return false;", Widget, StringComparison.Ordinal);
        }

        [Fact]
        public void ThePromptNamesTheItemItIsAskingAbout()
        {
            // During a binge the prompt is about the episode that just ended
            // while the next one is already playing, so "rate this?" on its
            // own is ambiguous.
            Assert.Contains("function _ppItemLabel(itemId)", Widget, StringComparison.Ordinal);
            Assert.Contains("esc(label || tr('widget.your_rating_legacy')", Widget, StringComparison.Ordinal);
        }

        [Fact]
        public void TheRemoteIsNotTakenWhileThePlayerIsStillUp()
        {
            // [#8, locksoft] gave the popup the TV focus so a D-pad could
            // reach it. That is right when the player has closed and wrong
            // mid-episode, where it would steal the remote from playback.
            Assert.Matches(
                new Regex(@"_ST_IS_TV && stars\[0\] && !playerStillActive", RegexOptions.None),
                Widget);
        }

        [Fact]
        public void TheJellyfin12FixIsStillThere()
        {
            // Round 1, from 1.8.2: JF12 keeps #videoOsdPage in the DOM all
            // session, so presence is not activity. Every marker has to be
            // on screen. Deleting _onScreen silently disables the prompt on
            // the newest Jellyfin.
            Assert.Contains("function _onScreen(el)", Widget, StringComparison.Ordinal);
            Assert.Contains("_onScreen(document.getElementById('videoOsdPage'))", Widget, StringComparison.Ordinal);
        }
    }
}
