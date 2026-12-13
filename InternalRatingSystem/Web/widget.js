(function () {
    'use strict';

    console.log('[StarTrack] widget.js loaded — v1.4.6');

    // [v1.6.2] (#13, LinkdxTTV) Derive Jellyfin's base path so StarTrack API calls
    // work when Jellyfin is served under a sub-path (BaseURL, e.g. /jelly behind a
    // reverse proxy). Our injected <script src> carries the base
    // (…/Plugins/StarTrack/Widget), so we read it back off our own <script> element
    // and prefix every StarTrack fetch with it. Empty string when at the domain root.
    var _ST_BASE = (function () {
        try {
            var marker = '/Plugins/StarTrack/Widget';
            var src = (document.currentScript && document.currentScript.src) || '';
            if (!src) {
                var scripts = document.getElementsByTagName('script');
                for (var i = 0; i < scripts.length; i++) {
                    if (scripts[i].src && scripts[i].src.indexOf(marker) !== -1) { src = scripts[i].src; break; }
                }
            }
            if (!src) return '';
            var path = src;
            try { path = new URL(src, window.location.origin).pathname; } catch (e) {}
            var idx = path.indexOf(marker);
            return idx > 0 ? path.substring(0, idx) : '';
        } catch (e) { return ''; }
    })();
    if (_ST_BASE) console.log('[StarTrack] base path: "' + _ST_BASE + '"');

    // [v1.6.5] Cache-busting token for translation bundles.
    //
    // widget.js is fetched as /Plugins/StarTrack/Widget?v=<contenthash>, so a new
    // build always reaches the browser. The translation bundles were fetched with
    // no token at all, so browsers (and any CDN in front) kept serving the bundle
    // from whenever the user first loaded the page. Every string added in a later
    // release then fell back to its English default FOREVER, which looks exactly
    // like a missing translation and is impossible to tell apart from one.
    //
    // Reuse the widget's own token: it changes on every build that changes
    // widget.js, and the translations ship in the same assembly.
    var _ST_VER = (function () {
        try {
            var src = (document.currentScript && document.currentScript.src) || '';
            if (!src) {
                var sc = document.getElementsByTagName('script');
                for (var i = 0; i < sc.length; i++) {
                    if (sc[i].src && sc[i].src.indexOf('/Plugins/StarTrack/Widget') !== -1) { src = sc[i].src; break; }
                }
            }
            var m = /[?&]v=([A-Za-z0-9]+)/.exec(src || '');
            return m ? m[1] : '';
        } catch (e) { return ''; }
    })();

    /// Appends the build token so a new release's strings are actually fetched.
    function _trUrl(lang) {
        return _ST_BASE + '/Plugins/StarTrack/Translations/' + encodeURIComponent(lang) +
               (_ST_VER ? '?v=' + _ST_VER : '');
    }

    // [v1.6.2] (#8, locksoft) Detect a TV / big-screen client (LG webOS, Tizen,
    // Android TV, Apple TV web, etc.). On TV we always show a focusable rating
    // badge next to the title and enlarge the controls, because the floating pill
    // is hard/impossible to reach with a remote D-pad.
    var _ST_IS_TV = (function () {
        try { return /web0?os|webos|tizen|smart-?tv|netcast|hbbtv|appletv|googletv|android ?tv|crkey|bravia|viera/.test((navigator.userAgent || '').toLowerCase()); }
        catch (e) { return false; }
    })();
    if (_ST_IS_TV) { try { document.documentElement.setAttribute('data-st-tv', '1'); } catch (e) {} }

    // ── i18n + config runtime (StarTrack v1.4) ────────────────────────────
    // Runtime translation for UI text. We load the translation bundle once
    // from /Plugins/StarTrack/Translations/{lang} and every piece of text
    // that was previously hardcoded now flows through tr().
    //
    // Strategy for gradually i18n-ing the widget without rewriting every
    // string site: we also run a DOM scrub pass after renders that swaps
    // English literals (exact match against en.json values) to the active
    // language. tr(key) is used for new/modified strings; the scrub pass
    // handles the 200+ pre-existing literals.

    var _STARTRACK_CONFIG = {
        language:                      'en',
        hideRecentButton:              false,
        hideLetterboxdButton:          false,
        hideExternalSyncButton:        false,
        rateButtonVisibility:          'everywhere',
        replaceMediaDetailsRating:     true,
        replaceMediaBarRating:         true,
        replaceMediaBarEnhancedRating: false,
        showRatingsOnPosters:          true,
        postPlaybackRatingPopup:       true,
        communityRecentMode:           false,
        hiddenOverlayViews:            [],
        supportedLanguages:            ['en','fr','es','de','it','pt','zh','ja']
    };

    var _STARTRACK_STRINGS_EN = null;   // en.json (reference for substitution)
    var _STARTRACK_STRINGS    = null;   // active language bundle
    var _STARTRACK_SWAPMAP    = null;   // { englishValue: localizedValue }
    var _STARTRACK_READY      = false;

    function _userLangOverride() {
        try { return localStorage.getItem('startrack_lang') || null; } catch (e) { return null; }
    }

    // Per-user preferences live in localStorage, not on the server —
    // they're for "I personally don't want the Rate pill cluttering
    // my home screen" overrides that should survive refreshes but
    // only affect this browser / user.
    function _userPrefs() {
        try {
            var raw = localStorage.getItem('startrack_user_prefs');
            if (raw) return JSON.parse(raw);
        } catch (e) {}
        return {};
    }
    function _saveUserPrefs(p) {
        try { localStorage.setItem('startrack_user_prefs', JSON.stringify(p || {})); } catch (e) {}
    }
    window.StarTrackUserPrefs = _userPrefs;
    window.StarTrackSaveUserPrefs = _saveUserPrefs;
    function setLanguage(lang) {
        try { localStorage.setItem('startrack_lang', lang); } catch (e) {}
        loadTranslations(lang).then(function () {
            try { scrubTranslations(document.body); } catch (e) {}
        });
    }
    window.StarTrackSetLanguage = setLanguage;

    function tr(key, vars, fallback) {
        var s = (_STARTRACK_STRINGS && _STARTRACK_STRINGS[key]) ||
                (_STARTRACK_STRINGS_EN && _STARTRACK_STRINGS_EN[key]);
        // Key missing from both bundles → use the caller's fallback,
        // or return the key as a last resort so the UI has *something*
        // to render. Never return null/undefined because esc(null) ==
        // "null" and would surface as literal text in the DOM.
        if (!s) s = fallback || key;
        if (vars) {
            s = s.replace(/\{(\w+)\}/g, function (_, k) {
                return (k in vars) ? String(vars[k]) : ('{' + k + '}');
            });
        }
        return s;
    }
    window.StarTrackTr = tr;

    // Set of canonical English strings we know how to translate — used to
    // identify text nodes on first visit that should be tagged with their
    // original English so we can always re-translate from canonical (not
    // whatever the current rendered language happens to be).
    function buildSwapMap() {
        if (!_STARTRACK_STRINGS_EN) { _STARTRACK_SWAPMAP = {}; return; }
        var m = {};
        for (var key in _STARTRACK_STRINGS_EN) {
            var en = _STARTRACK_STRINGS_EN[key];
            var tr = (_STARTRACK_STRINGS && _STARTRACK_STRINGS[key]) || en;
            if (typeof en === 'string' && typeof tr === 'string' && en.indexOf('{') === -1) {
                m[en] = tr;
            }
        }
        _STARTRACK_SWAPMAP = m;
    }

    function _isKnownEnglish(t) {
        return !!(t && _STARTRACK_SWAPMAP && _STARTRACK_SWAPMAP.hasOwnProperty(t));
    }

    // Two-phase scrub.
    //   Phase 1 (tag): for every text node whose trimmed value matches a
    //     known English string we haven't tagged yet, stash the English in
    //     a synthetic property on the node (`_stOrig`) plus — for attribute
    //     lookups — a data attr on the parent element.
    //   Phase 2 (paint): for every tagged node, set its text to the
    //     current language's translation of the stashed English.
    // Calling this after changing languages always picks up from the
    // canonical English baseline, so switching fr → de → en → ja always
    // works instead of only working once.
    function scrubTranslations(root, skipGrids) {
        if (!_STARTRACK_SWAPMAP || !root) return;
        var map = _STARTRACK_SWAPMAP;
        var enStrings = _STARTRACK_STRINGS_EN || {};
        var active = _STARTRACK_STRINGS || enStrings;

        // Text nodes
        var filter = skipGrids ? { acceptNode: function (n) {
            var p = n.parentElement;
            return (p && p.closest && p.closest('.ir-ov-grid')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        } } : null;
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, filter, false);
        var n, txt, t;
        while ((n = walker.nextNode())) {
            txt = n.nodeValue;
            if (!txt) continue;
            if (n._stOrig) {
                // Already tagged: repaint from canonical English → current lang.
                // We replace the currently-painted text (tracked in _stPaint)
                // with the new translation, preserving surrounding whitespace.
                var canonical = n._stOrig;
                var prev = n._stPaint || canonical;
                var target = _translateCanonical(canonical, enStrings, active);
                if (prev !== target && txt.indexOf(prev) !== -1) {
                    n.nodeValue = txt.split(prev).join(target);
                }
                n._stPaint = target;
                continue;
            }
            t = txt.trim();
            if (t && _isKnownEnglish(t)) {
                // First visit: tag + paint
                n._stOrig = t;
                var translated = _translateCanonical(t, enStrings, active);
                n._stPaint = translated;
                n.nodeValue = txt.replace(t, translated);
            }
        }

        // Attributes
        var attrs = ['placeholder', 'title', 'aria-label'];
        var nodes = root.querySelectorAll('[placeholder],[title],[aria-label]');
        if (skipGrids) nodes = Array.prototype.filter.call(nodes, function (e) { return !e.closest('.ir-ov-grid'); });
        for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            for (var j = 0; j < attrs.length; j++) {
                var a = attrs[j], v = el.getAttribute(a);
                if (!v) continue;
                var stashKey = 'stOrig-' + a;
                var original = el.dataset[stashKey];
                if (!original && _isKnownEnglish(v)) {
                    original = v;
                    el.dataset[stashKey] = v;
                }
                if (original) {
                    var tr = _translateCanonical(original, enStrings, active);
                    if (v !== tr) el.setAttribute(a, tr);
                }
            }
        }
    }

    function _translateCanonical(englishText, enStrings, activeStrings) {
        // Find the key that maps to this English value, then look it up in
        // the active language bundle. If the active bundle doesn't have it,
        // fall back to the English canonical.
        for (var k in enStrings) {
            if (enStrings[k] === englishText) {
                return activeStrings[k] || englishText;
            }
        }
        return englishText;
    }

    function _previousPaint(node) {
        return node._stPaint || null;
    }

    function loadTranslations(lang) {
        return fetch(_trUrl(lang))
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
                if (j) _STARTRACK_STRINGS = j;
                buildSwapMap();
            })
            .catch(function () {});
    }

    function loadEnglishThenActive(lang) {
        return fetch(_trUrl('en'))
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (en) {
                _STARTRACK_STRINGS_EN = en || {};
                if (lang === 'en') { _STARTRACK_STRINGS = _STARTRACK_STRINGS_EN; buildSwapMap(); return; }
                return loadTranslations(lang);
            });
    }

    // [v1.6.2] On very small screens (phones) the enlarged rating eats the whole
    // thumbnail, so "large" is auto-ignored there regardless of config/override
    // (locksoft #8). ~600px ≈ phone breakpoint.
    function _viewportTooSmallForLarge() {
        return (window.innerWidth || document.documentElement.clientWidth || 9999) < 600;
    }

    // [v1.6.2] Resolve the effective rating size and set data-st-size. Precedence:
    // a per-user override (chosen from the rating panel, stored in localStorage as
    // startrack_user_size = 'normal' | 'large') beats the admin default; on a phone
    // viewport, large is forced back to normal so the rating stays usable.
    function applyRatingSize() {
        try {
            var override = null;
            try { override = localStorage.getItem('startrack_user_size'); } catch (e) {}
            // A per-user override (chosen in Preferences) beats the admin default.
            // Both use the same vocabulary as the settings page: normal / large / largetv.
            var eff = (override === 'normal' || override === 'large' || override === 'largetv')
                ? override
                : (_STARTRACK_CONFIG.ratingSize || 'normal');
            var big = (eff === 'large') || (eff === 'largetv' && _ST_IS_TV);
            // [v1.6.2] (#8, locksoft) The small-viewport clamp is for phones only.
            // A TV is a large screen viewed from across the room — it should always
            // honour Large (some webOS/Tizen builds report an oddly narrow CSS width,
            // which previously tripped this guard and left the pill/badge tiny on TV).
            if (big && !_ST_IS_TV && _viewportTooSmallForLarge()) big = false;
            document.documentElement.setAttribute('data-st-size', big ? 'large' : 'normal');
        } catch (e) {}
    }

    var _sizeResizeHooked = false;
    function hookSizeResize() {
        if (_sizeResizeHooked) return;
        _sizeResizeHooked = true;
        var t;
        window.addEventListener('resize', function () { clearTimeout(t); t = setTimeout(applyRatingSize, 200); });
    }

    function loadPublicConfig() {
        return fetch(_ST_BASE + '/Plugins/StarTrack/PublicConfig', { cache: 'no-store' })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (cfg) {
                if (cfg) {
                    for (var k in cfg) _STARTRACK_CONFIG[k] = cfg[k];
                    applyRatingSize();
                    hookSizeResize();
                    try { checkForStaleWidget(cfg.widgetToken); } catch (e) {}
                }
            })
            .catch(function () {});
    }

    // [#20, robwoodok] A browser that has Jellyfin's index.html in its cache
    // keeps requesting the OLD widget URL, so a plugin update changes nothing
    // for it — silently, for as long as the cache lives. The user sees an
    // outdated StarTrack and no reason why. It has cost a user a month of
    // blaming Firefox, and us two debugging sessions.
    //
    // The server can't fix that: it never gets asked. The page can, because it
    // knows both numbers — the token it was loaded with, and the token the
    // server says is current. If they differ, the code running here is stale.
    //
    // Deliberately: TELL, never reload. An automatic reload risks looping
    // behind a caching proxy that will keep serving the same stale page, and
    // pulling the page out from under someone mid-rating is worse than the bug
    // being fixed. Also fails silent — a false "you are out of date" is worse
    // than staying quiet.
    function _myWidgetToken() {
        try {
            var tag = document.querySelector('script[src*="/Plugins/StarTrack/Widget"]');
            if (!tag) return null;
            var m = (tag.getAttribute('src') || '').match(/[?&]v=([A-Za-z0-9]+)/);
            return m ? m[1] : null;
        } catch (e) { return null; }
    }

    function checkForStaleWidget(serverToken) {
        if (!serverToken) return;                   // older server, or no answer
        var mine = _myWidgetToken();
        if (!mine || mine === serverToken) return;  // unknown or current: say nothing

        // One nudge per server version per tab. Dismiss it and it stays gone
        // until the server ships something newer still.
        var key = 'startrack_stale_seen';
        try { if (sessionStorage.getItem(key) === serverToken) return; } catch (e) {}

        // Never two of them. A page can end up running widget.js more than
        // once — a leftover duplicate script tag is the whole subject of #13
        // and #22 — and a stack of identical bars would look like a fault in
        // its own right.
        if (document.getElementById('ir-stale-bar')) return;

        var bar = document.createElement('div');
        bar.id = 'ir-stale-bar';
        bar.innerHTML =
            '<span class="ir-stale-msg" data-tr="StarTrack has been updated. Reload the page to get the current version.">' +
                'StarTrack has been updated. Reload the page to get the current version.</span>' +
            '<button class="ir-stale-reload" data-tr="Reload">Reload</button>' +
            '<button class="ir-stale-x" title="Dismiss" aria-label="Dismiss">\u2715</button>';
        bar.querySelector('.ir-stale-reload').addEventListener('click', function () {
            // location.reload() alone can be served from cache again; a changed
            // URL cannot be.
            try {
                var u = new URL(window.location.href);
                u.searchParams.set('st', Date.now().toString(36));
                window.location.replace(u.toString());
            } catch (e) { window.location.reload(); }
        });
        var dismiss = function () {
            try { sessionStorage.setItem(key, serverToken); } catch (e) {}
            if (bar.parentNode) bar.parentNode.removeChild(bar);
        };
        bar.querySelector('.ir-stale-x').addEventListener('click', dismiss);
        document.body.appendChild(bar);
        try { scrubTranslations(bar); } catch (e) {}
    }

    function startI18nWatchdog() {
        // NOTE: do NOT early-return when the swap map isn't built yet. This
        // function runs at init right after the first translation fetch
        // resolves, but on a slow/failed initial fetch the map can still be
        // empty here — and if we bailed, the interval would never be created
        // and async-rendered content (profile stats, year pages, member
        // grids) would stay English forever. scrubTranslations() already
        // no-ops safely until the map exists, so just always start the loop.
        // Sweep periodically to catch async-rendered pieces (overlay, lists…).
        setInterval(function () {
            try {
                var el = document.getElementById('ir-widget');
                if (el) scrubTranslations(el);
                var ov = document.getElementById('ir-overlay');
                // A closed overlay has nothing new to translate; a thousand-card
                // grid is film titles, which are never UI strings (and a film
                // called "Recent" must not become "Récent"). Walk the chrome,
                // not the posters — the grid is scrubbed once when rendered.
                if (ov && ov.offsetParent !== null) scrubTranslations(ov, true);
            } catch (e) {}
        }, 1500);
    }

    init();

    // ── Auth ──────────────────────────────────────────────────────────────

    function getCredentials() {
        var c = window.ApiClient;
        if (c) {
            var t = typeof c.accessToken === 'function' ? c.accessToken() : c._accessToken;
            var u = typeof c.getCurrentUserId === 'function' ? c.getCurrentUserId()
                  : (c._currentUser && c._currentUser.Id) || c.currentUserId;
            if (t) return { token: t, userId: u || null };
        }
        var cm = window.connectionManager;
        if (cm && typeof cm.currentApiClient === 'function') {
            var cc = cm.currentApiClient();
            if (cc) {
                var t2 = typeof cc.accessToken === 'function' ? cc.accessToken() : cc._accessToken;
                var u2 = typeof cc.getCurrentUserId === 'function' ? cc.getCurrentUserId()
                       : (cc._currentUser && cc._currentUser.Id) || cc.currentUserId;
                if (t2) return { token: t2, userId: u2 || null };
            }
        }
        try {
            var raw = localStorage.getItem('jellyfin_credentials');
            if (raw) {
                var obj = JSON.parse(raw), servers = obj.Servers || obj.servers || [], origin = window.location.origin;
                for (var i = 0; i < servers.length; i++) {
                    var s = servers[i], addr = s.LocalAddress || s.ManualAddress || s.RemoteAddress || '';
                    if (addr && addr.indexOf(origin) !== -1 && (s.AccessToken || s.accessToken))
                        return { token: s.AccessToken || s.accessToken, userId: s.UserId || s.userId || null };
                }
                for (var j = 0; j < servers.length; j++) {
                    var sv = servers[j], tk = sv.AccessToken || sv.accessToken;
                    if (tk) return { token: tk, userId: sv.UserId || sv.userId || null };
                }
            }
        } catch (e) {}
        return null;
    }

    function getAuth()   { var c = getCredentials(); return c ? 'MediaBrowser Token="' + c.token + '"' : null; }
    function getUserId() { var c = getCredentials(); return c ? c.userId : null; }

    // ── Utilities ─────────────────────────────────────────────────────────

    function esc(s) {
        var d = document.createElement('div');
        d.appendChild(document.createTextNode(String(s)));
        return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // ── Reviews: Letterboxd-style formatting ─────────────────────────────
    //
    // A review is stored as the member typed it: plain text, line breaks and
    // Letterboxd's own small tag set (b, strong, i, em, blockquote, a href).
    // Rendering escapes EVERYTHING first and only then turns the escaped forms
    // of exactly those tags back into markup, so nothing else a review holds
    // can ever become HTML. Links must be http(s) and open in a new tab with
    // no referrer and no ranking credit. Tags are balanced so an unclosed <b>
    // or <blockquote> cannot spill into the row around the review.
    var _REV_SIMPLE = { b: 1, strong: 1, i: 1, em: 1, blockquote: 1 };

    function reviewHtml(text) {
        if (text == null) return '';
        var s = esc(String(text));
        var stack = [], out = '', last = 0;
        var re = /&lt;(\/?)(b|strong|i|em|blockquote|a)((?:\s+href=(?:&quot;|&#39;)https?:\/\/[^\s<>]*?(?:&quot;|&#39;))?)\s*&gt;/gi;
        var m;
        while ((m = re.exec(s)) !== null) {
            out += s.slice(last, m.index);
            last = re.lastIndex;
            var closing = m[1] === '/', tag = m[2].toLowerCase(), attr = m[3] || '';
            if (closing) {
                if (attr || stack.indexOf(tag) < 0) { out += m[0]; continue; }
                while (stack.length) { var t = stack.pop(); out += '</' + t + '>'; if (t === tag) break; }
            } else if (tag === 'a') {
                if (!attr || stack.indexOf('a') >= 0) { out += m[0]; continue; }
                var href = attr.replace(/^\s+href=(?:&quot;|&#39;)/i, '').replace(/(?:&quot;|&#39;)$/, '');
                out += '<a href="' + href + '" target="_blank" rel="noopener noreferrer nofollow ugc">';
                stack.push('a');
            } else if (_REV_SIMPLE[tag] && !attr) {
                out += '<' + tag + '>';
                stack.push(tag);
            } else {
                out += m[0];
            }
        }
        out += s.slice(last);
        while (stack.length) out += '</' + stack.pop() + '>';
        // A quote is its own block, so the line breaks typed around it are not
        // extra blank lines.
        out = out.replace(/\s*(<\/?blockquote>)\s*/g, '$1');
        return out.replace(/\r?\n/g, '<br>');
    }

    // The review as one line of plain text: tags dropped, breaks and runs of
    // space collapsed, then escaped.
    function reviewSnippet(text) {
        var s = String(text == null ? '' : text)
            .replace(/<[^>]*>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        return esc(s);
    }

    function _isMe(userId) {
        var me = getUserId();
        if (!me || !userId) return false;
        return String(userId).replace(/-/g, '').toLowerCase() === String(me).replace(/-/g, '').toLowerCase();
    }

    // One review, ready to drop into a row. Someone else's spoiler review is
    // held behind a Show button. Where reviews are read in full (cover=true)
    // a spoiler review sits under a blurred cover with a Show button, the
    // author's own included; one-line previews keep the short notice and
    // show the author their own text, tagged.
    // mode: true = full view (spoilers get the cover); 'line' = a one-line
    // preview on a poster card or feed row, where formatting and line breaks
    // would push the text up over the poster, so it is plain text.
    function reviewBlock(tag, cls, text, spoilers, isMine, mode) {
        var cover = mode === true;
        var body = mode === 'line' ? reviewSnippet(text) : reviewHtml(text);
        if (spoilers && cover) {
            _wireSpoilers();
            var inner = tag === 'span' ? 'span' : 'div';
            return '<' + tag + ' class="' + cls + ' ir-rv ir-spoil ir-spoil-covered">' +
                '<' + inner + ' class="ir-spoil-cover">' +
                    '<' + inner + ' class="ir-spoil-blur" aria-hidden="true">' + body + '</' + inner + '>' +
                    '<' + inner + ' class="ir-spoil-veil">' +
                        '<span class="ir-spoil-note">' + esc(tr('review.spoilers_hidden', null, 'This review contains spoilers.')) + '</span>' +
                        '<button type="button" class="ir-spoil-show">' + esc(tr('review.spoilers_show', null, 'Show')) + '</button>' +
                    '</' + inner + '>' +
                '</' + inner + '>' +
                '<span class="ir-spoil-body" hidden>' + body + '</span>' +
            '</' + tag + '>';
        }
        if (!spoilers || isMine) {
            return '<' + tag + ' class="' + cls + ' ir-rv' + (spoilers ? ' ir-rv-spoil-mine' : '') + '">' +
                (spoilers ? '<span class="ir-spoil-tag">' + esc(tr('review.spoilers_tag', null, 'Spoilers')) + '</span> ' : '') +
                body + '</' + tag + '>';
        }
        _wireSpoilers();
        return '<' + tag + ' class="' + cls + ' ir-rv ir-spoil">' +
            '<span class="ir-spoil-note">' + esc(tr('review.spoilers_hidden', null, 'This review contains spoilers.')) + '</span> ' +
            '<button type="button" class="ir-spoil-show">' + esc(tr('review.spoilers_show', null, 'Show')) + '</button>' +
            '<span class="ir-spoil-body" hidden>' + body + '</span>' +
        '</' + tag + '>';
    }

    // Rows that hold a review usually navigate on click, so the Show button is
    // handled in the capture phase and the click stops there.
    var _spoilWired = false;
    var _revShowEditor = null;
    var _revExitFull = null;     // set when the panel is wired; leaves full-screen writing   // set when the panel is wired; returns the review box from preview to editing
    function _wireSpoilers() {
        if (_spoilWired) return;
        _spoilWired = true;
        document.addEventListener('click', function (e) {
            var btn = e.target && e.target.closest ? e.target.closest('.ir-spoil-show') : null;
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            var box = btn.closest('.ir-spoil');
            var body = box && box.querySelector('.ir-spoil-body');
            if (!body) return;
            body.hidden = false;
            box.classList.remove('ir-spoil');
            box.classList.remove('ir-spoil-covered');
            box.classList.add('ir-spoil-open');
            var cov = box.querySelector('.ir-spoil-cover');
            if (cov) { cov.remove(); box.classList.add('ir-spoil-uncovered'); }
            var note = box.querySelector('.ir-spoil-note');
            if (note) note.remove();
            if (btn.parentNode) btn.remove();
            // Keep it clear, once open, that this one has spoilers.
            var tagEl = document.createElement('span');
            tagEl.className = 'ir-spoil-tag';
            tagEl.textContent = tr('review.spoilers_tag', null, 'Spoilers');
            body.insertBefore(tagEl, body.firstChild);
            var lst = box.closest('.ir-list');
            if (lst) _clampReviews(lst);
        }, true);
    }

    // Let the review box grow with what is typed (CSS caps it), so a long
    // review is not read through a two-line slot. Skipped while the panel is
    // hidden: a hidden textarea measures 0.
    // Review drafts: kept per member and film in this browser, so a long
    // review survives closing the panel, changing page or a reload. Dropped
    // once saved, discarded, or after 30 days.
    var _DRAFT_TTL = 30 * 24 * 3600 * 1000;
    function _draftKey(id) {
        var u = getUserId();
        return (u && id) ? 'startrack.draft.' + String(u).replace(/-/g, '').toLowerCase() + '.' + id : null;
    }
    function _draftGet(id) {
        var k = _draftKey(id); if (!k) return null;
        try {
            var d = JSON.parse(localStorage.getItem(k) || 'null');
            if (!d || typeof d.text !== 'string' || Date.now() - (d.t || 0) > _DRAFT_TTL) {
                if (d) localStorage.removeItem(k);
                return null;
            }
            return d;
        } catch (e) { return null; }
    }
    function _draftPut(id, text, spoilers) {
        var k = _draftKey(id); if (!k) return;
        try { localStorage.setItem(k, JSON.stringify({ text: text, spoilers: !!spoilers, t: Date.now() })); } catch (e) {}
    }
    function _draftClear(id) {
        var k = _draftKey(id); if (!k) return;
        try { localStorage.removeItem(k); } catch (e) {}
    }

    function apiReviewLike(itemId, authorId, like) {
        return apiFetch(_ST_BASE + '/Plugins/StarTrack/Ratings/' + itemId + '/Likes/' + encodeURIComponent(authorId), { method: like ? 'POST' : 'DELETE' })
            .then(function (r) { return r ? r.json() : null; })
            .catch(function () { return null; });
    }

    function _likeLabel(n) {
        if (!n) return '';
        return n === 1 ? tr('review.like_count_one', null, '1 like') : tr('review.like_count', { n: n }, '{n} likes');
    }

    function _todayStr() {
        var d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    function _revFit(ta) {
        if (!ta || !ta.offsetParent) return;
        if (ta.closest && ta.closest('.ir-rev-full')) { ta.style.height = ''; return; }
        ta.style.height = 'auto';
        ta.style.height = (ta.scrollHeight + 2) + 'px';
    }

    // Wrap the textarea's selection in a tag (or insert an empty pair with the
    // caret between them), the way Letterboxd's own editor does.
    function _revWrap(ta, open, close) {
        var a = ta.selectionStart, b = ta.selectionEnd, v = ta.value;
        var sel = v.slice(a, b);
        ta.value = v.slice(0, a) + open + sel + close + v.slice(b);
        ta.focus();
        if (sel) ta.setSelectionRange(a, a + open.length + sel.length + close.length);
        else     ta.setSelectionRange(a + open.length, a + open.length);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function _revLink(ta) {
        var url = window.prompt(tr('review.link_prompt', null, 'Link address (https://…)'), 'https://');
        if (!url) return;
        url = url.trim();
        if (!/^https?:\/\/\S+$/i.test(url)) return;
        _revWrap(ta, '<a href="' + url.replace(/"/g, '%22') + '">', '</a>');
    }

    function timeAgo(iso) {
        var s = Math.floor((Date.now() - new Date(iso)) / 1000);
        if (s < 60) return tr('external_sync.just_now', null, 'just now');
        if (s < 3600) return tr('external_sync.m_ago', { n: Math.floor(s / 60) }, '{n}m ago');
        if (s < 86400) return tr('external_sync.h_ago', { n: Math.floor(s / 3600) }, '{n}h ago');
        return tr('external_sync.d_ago', { n: Math.floor(s / 86400) }, '{n}d ago');
    }

    function formatRuntime(ticks) {
        if (!ticks) return '';
        var m = Math.floor(ticks / 600000000), h = Math.floor(m / 60), rem = m % 60;
        return h > 0 ? h + 'h ' + rem + 'm' : rem + 'm';
    }

    function starsText(v) { return v ? _fmtScoreStar(v) : ''; }

    // ── URL helpers ───────────────────────────────────────────────────────

    function getItemId() {
        var src = decodeURIComponent(window.location.hash + '&' + window.location.search);
        var m = src.match(/[?&#]id=([0-9a-f]{20,})/i);
        return m ? m[1] : null;
    }

    function getItemType(id) {
        var auth = getAuth(), uid = getUserId();
        if (!auth || !uid) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Users/' + uid + '/Items/' + id, { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (item) { return item ? item.Type : null; })
            .catch(function () { return null; });
    }

    // ── Jellyfin metadata (bulk) ──────────────────────────────────────────

    // Session-level cache of item metadata so repeated view switches
    // (Films → Watchlist → back to Films) don't re-fetch everything.
    // Invalidated implicitly by page reload.
    var _metaCache = {};

    function getItemsMeta(ids) {
        var auth = getAuth(), uid = getUserId();
        if (!auth || !uid || !ids.length) return Promise.resolve({});

        // Filter down to ids we don't already have cached
        var needed = [];
        var result = {};
        ids.forEach(function (id) {
            if (_metaCache[id]) result[id] = _metaCache[id];
            else needed.push(id);
        });
        if (needed.length === 0) return Promise.resolve(result);

        var batches = [], bs = 100;
        for (var i = 0; i < needed.length; i += bs) batches.push(needed.slice(i, i + bs));
        return Promise.all(batches.map(function (batch) {
            return fetch(
                _ST_BASE + '/Users/' + uid + '/Items?Ids=' + batch.join(',') +
                '&Fields=RunTimeTicks,ProductionYear,CommunityRating,Genres,Tags&Limit=' + batch.length,
                { headers: { Authorization: auth } }
            ).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
        })).then(function (results) {
            results.forEach(function (res) {
                if (!res || !res.Items) return;
                res.Items.forEach(function (item) {
                    // Detect anime via either the Genres or Tags arrays.
                    // Jellyfin convention: anime series/movies get the
                    // genre "Anime" — but some libraries tag instead.
                    var genres = item.Genres || [];
                    var tags   = item.Tags   || [];
                    var isAnime = false;
                    for (var gi = 0; gi < genres.length; gi++) {
                        if (genres[gi] && genres[gi].toLowerCase().indexOf('anime') !== -1) { isAnime = true; break; }
                    }
                    if (!isAnime) {
                        for (var ti = 0; ti < tags.length; ti++) {
                            if (tags[ti] && tags[ti].toLowerCase().indexOf('anime') !== -1) { isAnime = true; break; }
                        }
                    }
                    var meta = {
                        name: item.Name || 'Unknown',
                        year: item.ProductionYear || 0,
                        runtime: item.RunTimeTicks || 0,
                        communityRating: item.CommunityRating || 0,
                        imageTag: item.ImageTags && item.ImageTags.Primary ? item.ImageTags.Primary : null,
                        type: item.Type || 'Unknown',
                        isAnime: isAnime
                    };
                    _metaCache[item.Id] = meta;
                    result[item.Id] = meta;
                });
            });
            return result;
        });
    }

    // ── StarTrack API ─────────────────────────────────────────────────────

    function apiFetch(path, opts) {
        var auth = getAuth();
        if (!auth) { console.warn('[StarTrack] no auth token'); return Promise.resolve(null); }
        opts = opts || {};
        opts.headers = { Authorization: auth, 'Content-Type': 'application/json' };
        return fetch(path, opts).then(function (r) {
            if (!r.ok) console.warn('[StarTrack]', opts.method || 'GET', path, '→', r.status);
            return r.ok ? r : null;
        }).catch(function (e) { console.error('[StarTrack] fetch error:', e); return null; });
    }

    // Summaries for many ids at once; chunks of 200 so one giant page cannot
    // produce one giant request. Resolves to a map keyed by id.
    function apiGetBatch(ids) {
        var chunks = []; for (var i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
        return Promise.all(chunks.map(function (c) {
            return apiFetch(_ST_BASE + '/Plugins/StarTrack/Ratings/Batch', { method: 'POST', body: JSON.stringify(c) })
                .then(function (r) { return r ? r.json() : null; }).catch(function () { return null; });
        })).then(function (parts) {
            var out = {};
            parts.forEach(function (m) { if (m) Object.keys(m).forEach(function (k) { out[k] = m[k]; }); });
            return out;
        });
    }
    function apiGet(id)              { return apiFetch(_ST_BASE + '/Plugins/StarTrack/Ratings/' + id).then(function (r) { return r ? r.json() : null; }); }
    function apiPost(id, stars, rev, spoilers) { return apiFetch(_ST_BASE + '/Plugins/StarTrack/Ratings/' + id, { method: 'POST', body: JSON.stringify({ stars: stars, review: rev || null, containsSpoilers: !!(rev && spoilers) }) }).then(function (r) { return r !== null; }); }
    function apiDel(id)              { return apiFetch(_ST_BASE + '/Plugins/StarTrack/Ratings/' + id, { method: 'DELETE' }).then(function (r) { return r !== null; }); }
    /// Logs a watch. The diary API has existed since 1.2 with no button wired
    /// to it, which is why rating something never produced a diary entry.
    function apiDiaryAdd(itemId, watchedAt, stars, review, rewatch, spoilers) {
        return apiFetch(_ST_BASE + '/Plugins/StarTrack/Diary', {
            method: 'POST',
            body: JSON.stringify({
                itemId:    itemId,
                watchedAt: watchedAt,
                stars:     stars,
                review:    review || null,
                containsSpoilers: !!(review && spoilers),
                rewatch:   !!rewatch
            })
        }).then(function (r) { return r ? r.json() : null; });
    }

    function apiMyRatings(limit)     { return apiFetch(_ST_BASE + '/Plugins/StarTrack/MyRatings' + (limit ? '?limit=' + limit : '')).then(function (r) { return r ? r.json() : null; }); }

    // ── Styles ────────────────────────────────────────────────────────────

    function injectStyles() {
        if (document.getElementById('ir-styles')) return;
        var s = document.createElement('style');
        s.id = 'ir-styles';
        s.textContent = [
            // Widget
            '#ir-widget{position:fixed!important;bottom:24px!important;right:24px!important;z-index:2147483647!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important;font-size:14px!important;line-height:1!important;box-sizing:border-box!important;display:none!important}',
            '#ir-widget.ir-on{display:block!important}',
            '#ir-widget.ir-nopill .ir-pill{display:none!important}',
            '#ir-widget *{box-sizing:border-box!important;font-family:inherit!important}',
            '.ir-pill{display:flex!important;align-items:center!important;gap:6px!important;cursor:pointer!important;padding:8px 16px!important;border-radius:24px!important;background:rgba(10,10,10,.93)!important;border:1px solid rgba(255,255,255,.22)!important;backdrop-filter:blur(10px)!important;box-shadow:0 4px 24px rgba(0,0,0,.65)!important;transition:background .2s,transform .15s!important;user-select:none!important;white-space:nowrap!important;color:#fff!important}',
            '.ir-pill:hover{background:rgba(30,30,30,.98)!important;transform:scale(1.05)!important}',
            'html[data-st-size="large"] .ir-pill{padding:13px 26px!important;font-size:1.45em!important}',
            'html[data-st-size="large"] .ir-poster-badge{font-size:1.15em!important;padding:6px 13px!important}',
            'html[data-st-size="large"] #ir-page-badge{font-size:1.25em!important;padding:3px 14px!important}',
            'html[data-st-size="large"] .ir-panel{width:390px!important;padding:22px!important;font-size:1.22em!important}',
            'html[data-st-size="large"] .ir-sw{font-size:2.1em!important}',
            'html[data-st-size="large"] .ir-submit{font-size:.95em!important;padding:9px 20px!important}',
            // Desktop: keep the discreet ring ONLY on keyboard focus (:focus-visible),
            // so a mouse click never draws a box. The TV rings live below under
            // [data-st-tv] using plain :focus (webOS/Tizen Chromium <86 has no
            // :focus-visible, and an unknown pseudo-class there would drop the rule).
            '.ir-pill:focus-visible{outline:2px solid #f4c430!important;outline-offset:2px!important}',
            '#ir-page-badge:focus-visible{outline:2px solid #f4c430!important;outline-offset:2px!important}',
            '.ir-star-icon{color:#f4c430!important;font-size:1.1em!important}',
            '.ir-avg-text{font-size:.95em!important;font-weight:700!important}',
            '.ir-label{color:rgba(255,255,255,.5)!important;font-size:.75em!important;text-transform:uppercase!important;letter-spacing:.05em!important}',
            // Panel
            '.ir-panel{position:absolute!important;bottom:calc(100% + 10px)!important;right:0!important;width:320px!important;background:rgba(12,12,12,.98)!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:12px!important;padding:16px!important;backdrop-filter:blur(16px)!important;box-shadow:0 -6px 40px rgba(0,0,0,.85)!important;display:none!important;color:#fff!important}',
            '.ir-panel.ir-open{display:block!important}',
            '.ir-ph{display:flex!important;align-items:center!important;gap:8px!important;padding-bottom:12px!important;border-bottom:1px solid rgba(255,255,255,.1)!important;margin-bottom:12px!important}',
            '.ir-big-star{color:#f4c430!important;font-size:2.2em!important;line-height:1!important}',
            '.ir-big-avg{color:#fff!important;font-size:2.2em!important;font-weight:700!important;line-height:1!important}',
            '.ir-count{color:rgba(255,255,255,.5)!important;font-size:.78em!important}',
            // Action buttons (like / watchlist / favorite) — sit at the right of .ir-ph
            '.ir-actions{margin-left:auto!important;display:flex!important;gap:4px!important;align-items:center!important}',
            '.ir-act{background:rgba(255,255,255,.06)!important;border:1px solid rgba(255,255,255,.15)!important;color:rgba(255,255,255,.5)!important;border-radius:6px!important;width:28px!important;height:28px!important;display:flex!important;align-items:center!important;justify-content:center!important;font-size:.95em!important;cursor:pointer!important;padding:0!important;line-height:1!important;transition:all .12s!important}',
            '.ir-act:hover{background:rgba(255,255,255,.12)!important;border-color:rgba(255,255,255,.3)!important;color:#fff!important;transform:scale(1.08)!important}',
            // Active states — heart turns red, watchlist turns gold, favorite turns gold-solid
            '.ir-act.ir-on.ir-act-like{color:#ff5068!important;border-color:rgba(255,80,104,.5)!important;background:rgba(255,80,104,.12)!important}',
            '.ir-act.ir-on.ir-act-watch{color:#f4c430!important;border-color:rgba(244,196,48,.5)!important;background:rgba(244,196,48,.12)!important}',
            '.ir-act.ir-on.ir-act-fav{color:#f4c430!important;border-color:rgba(244,196,48,.7)!important;background:rgba(244,196,48,.22)!important}',
            // Stars input
            '.ir-yr{margin-bottom:8px!important}',
            '.ir-yl{color:rgba(255,255,255,.65)!important;font-size:.85em!important;margin-bottom:6px!important;display:block!important}',
            '.ir-si{display:flex!important;gap:2px!important;margin-bottom:4px!important}',
            '.ir-sw{position:relative!important;display:inline-block!important;font-size:1.8em!important;width:1.1em!important;line-height:1!important;cursor:pointer!important;color:rgba(255,255,255,.2)!important;transition:transform .1s!important}',
            // [#27, NSMY] The half fill looked "more like 2/3 than 1/2".
            // The box is 1.1em but the glyph is about 1em wide and was laid out
            // from the LEFT edge, so the glyph's own centre sat at ~45% of the
            // box while the fill was clipped at 50% of the box — past the
            // middle of the star, by the width of the slack. Centre both
            // glyphs in the box and the glyph centre IS the 50% mark, whatever
            // the font does with the advance width.
            '.ir-sw::before{content:"★"!important;display:block!important;width:100%!important;text-align:center!important}',
            '.ir-sw.ir-full{color:#f4c430!important}',
            '.ir-sw.ir-half::after{content:"★"!important;position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;color:#f4c430!important;display:block!important;text-align:center!important;clip-path:inset(0 50% 0 0)!important}',
            '.ir-sw:hover{transform:scale(1.2)!important}',
            '.ir-sl{position:absolute!important;left:0!important;top:0!important;width:50%!important;height:100%!important;z-index:1!important}',
            '.ir-sr{position:absolute!important;left:50%!important;top:0!important;width:50%!important;height:100%!important;z-index:1!important}',
            '.ir-yc{font-size:.78em!important;color:#f4c430!important;font-weight:600!important;height:1.2em!important;display:block!important;margin-bottom:6px!important}',
            // Review textarea
            // Review editor: toolbar, writing area and footer read as one field,
            // the way Letterboxd's review box does, instead of three loose rows.
            '.ir-rev-wrap{margin:4px 0 14px!important}',
            '.ir-rev-field{background:rgba(255,255,255,.045)!important;border:1px solid rgba(255,255,255,.13)!important;border-radius:8px!important;transition:border-color .2s cubic-bezier(.25,1,.5,1),background .2s cubic-bezier(.25,1,.5,1)!important}',
            '.ir-rev-field:focus-within{border-color:rgba(244,196,48,.55)!important;background:rgba(255,255,255,.06)!important}',
            '.ir-rev{display:block;width:100%!important;background:transparent!important;border:none!important;border-radius:0!important;color:rgba(255,255,255,.92)!important;font-size:.95em!important;line-height:1.55!important;padding:10px 12px!important;resize:none!important;min-height:92px!important;max-height:220px!important;overflow-y:auto!important;outline:none!important;margin:0!important}',
            '.ir-rev.ir-rev-hidden{display:none!important}',
            '.ir-rev::placeholder{color:rgba(255,255,255,.34)!important}',
            '.ir-rev-tools{display:flex!important;align-items:center!important;gap:2px!important;padding:4px 6px!important;border-bottom:1px solid rgba(255,255,255,.08)!important}',
            '.ir-rev-tool{display:inline-flex!important;align-items:center!important;justify-content:center!important;background:none!important;border:none!important;border-radius:6px!important;color:rgba(255,255,255,.62)!important;font-size:.88em!important;line-height:1!important;height:30px!important;min-width:30px!important;padding:0 8px!important;cursor:pointer!important;transition:background .15s,color .15s!important}',
            '.ir-rev-tool:hover{background:rgba(255,255,255,.08)!important;color:#fff!important}',
            '.ir-rev-tool:focus-visible{outline:2px solid #f4c430!important;outline-offset:-2px!important}',
            '.ir-rev-tool:active{background:rgba(255,255,255,.14)!important}',
            '.ir-rev-tool.ir-on{background:rgba(244,196,48,.16)!important;color:#f4c430!important}',
            '.ir-rev-tool-b{font-weight:800!important;font-family:Georgia,"Times New Roman",serif!important}.ir-rev-tool-i{font-style:italic!important;font-family:Georgia,"Times New Roman",serif!important}',
            '.ir-rev-tool-q{font-size:1.45em!important;padding-top:6px!important;font-family:Georgia,"Times New Roman",serif!important}',
            '.ir-rev-tool svg{width:15px!important;height:15px!important;display:block!important}',
            '.ir-rev-tool-pv{font-size:.78em!important;font-weight:600!important;letter-spacing:.02em!important}',
            '.ir-rev-tools-gap{flex:1!important}',
            '.ir-rev-foot{display:flex!important;align-items:center!important;justify-content:space-between!important;gap:10px!important;margin-top:8px!important;padding:0 2px!important}',
            '.ir-rev-spoil{display:inline-flex!important;align-items:center!important;gap:7px!important;font-size:.84em!important;color:rgba(255,255,255,.72)!important;cursor:pointer!important;user-select:none!important;min-height:24px!important}',
            '.ir-rev-spoil input{margin:0!important;width:15px!important;height:15px!important;accent-color:#f4c430;cursor:pointer!important}',
            '.ir-rev-hint{font-size:.74em!important;color:rgba(255,255,255,.36)!important;font-variant-numeric:tabular-nums!important;white-space:nowrap!important}',
            '.ir-rev-preview{color:rgba(255,255,255,.88)!important;font-size:.95em!important;padding:10px 12px!important;min-height:92px!important;max-height:260px!important;overflow:auto!important;line-height:1.6!important;word-break:break-word!important}',
            '.ir-rev-preview:empty::before{content:attr(data-empty);color:rgba(255,255,255,.34)}',
            // Rendered reviews, wherever they appear
            '.ir-rv blockquote{margin:8px 0!important;padding:8px 12px!important;background:rgba(255,255,255,.05)!important;border-radius:6px!important;color:rgba(255,255,255,.8)!important;font-style:normal!important}',
            '.ir-rv a{color:#f4c430!important;text-decoration:underline!important;text-underline-offset:2px!important}',
            '.ir-rv b,.ir-rv strong{font-weight:700!important;color:rgba(255,255,255,.95)!important}.ir-rv i,.ir-rv em{font-style:italic!important}',
            // The widget's own !important display rules beat the hidden attribute.
            '.ir-spoil-body[hidden]{display:none!important}',
            // Letterboxd's notice: one quiet italic line and a text link, not a chip.
            '.ir-spoil-note{color:rgba(255,255,255,.5)!important;font-style:italic!important}',
            '.ir-spoil-show{background:none!important;border:none!important;color:#f4c430!important;font-size:1em!important;font-style:normal!important;font-weight:600!important;padding:2px 0!important;margin-left:4px!important;cursor:pointer!important;text-decoration:underline!important;text-underline-offset:2px!important;text-decoration-color:rgba(244,196,48,.45)!important}',
            '.ir-spoil-show:hover{text-decoration-color:#f4c430!important;color:#ffd84d!important}',
            '.ir-spoil-show:focus-visible{outline:2px solid #f4c430!important;outline-offset:2px!important;border-radius:3px!important}',
            '.ir-spoil-tag{display:inline-block!important;font-size:.72em!important;font-weight:700!important;letter-spacing:.06em!important;text-transform:uppercase!important;color:#ffab85!important;background:rgba(255,154,107,.12)!important;border-radius:4px!important;padding:2px 6px!important;margin-right:6px!important;vertical-align:1px!important;font-style:normal!important;line-height:1.3!important}',
            // Touch screens: tools and the spoiler box get finger-sized targets.
            '@media (pointer:coarse){.ir-rev-tool{height:40px!important;min-width:40px!important}.ir-rev-spoil{min-height:40px!important}.ir-rev-spoil input{width:20px!important;height:20px!important}.ir-spoil-show,.ir-li-more{padding:10px 4px!important}}',
            // Phones: never wider than the screen.
            '.ir-panel{max-width:calc(100vw - 48px)!important;max-height:calc(100vh - 110px)!important;overflow-y:auto!important;scrollbar-width:thin!important}',
            // Submit row
            '.ir-submit-row{display:flex!important;align-items:center!important;gap:8px!important;margin-bottom:12px!important;flex-wrap:wrap!important}',
            '.ir-submit{background:#f4c430!important;color:#000!important;border:none!important;border-radius:6px!important;padding:6px 16px!important;font-size:.82em!important;font-weight:700!important;cursor:pointer!important;transition:all .15s!important;opacity:.35!important;pointer-events:none!important}',
            '.ir-submit.ir-ready{opacity:1!important;pointer-events:auto!important}',
            '.ir-submit.ir-ready:hover{background:#ffd84d!important;transform:scale(1.04)!important}',
            '.ir-flash{font-size:.78em!important;opacity:0!important;transition:opacity .3s!important;font-weight:600!important}',
            '.ir-flash.ir-show{opacity:1!important}',
            '.ir-log-tb{width:100%!important;background:none!important;border:1px solid rgba(244,196,48,.3)!important;color:rgba(244,196,48,.85)!important;border-radius:6px!important;padding:5px 10px!important;font-size:.8em!important;cursor:pointer!important;text-align:left!important;margin-bottom:8px!important;transition:all .2s!important}',
            '.ir-log-tb:hover{background:rgba(244,196,48,.12)!important;color:#fff!important}',
            '.ir-log-box{background:rgba(255,255,255,.04)!important;border:1px solid rgba(255,255,255,.10)!important;border-radius:6px!important;padding:8px 10px!important;margin-bottom:10px!important}',
            '.ir-log-row{display:flex!important;align-items:center!important;gap:8px!important;margin-bottom:6px!important;flex-wrap:wrap!important}',
            '.ir-log-label{color:rgba(255,255,255,.6)!important;font-size:.76em!important;white-space:nowrap!important}',
            '.ir-log-date{background:rgba(255,255,255,.06)!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:5px!important;color:#fff!important;font-size:.78em!important;padding:4px 7px!important;outline:none!important;color-scheme:dark!important}',
            '.ir-log-check{display:flex!important;align-items:center!important;gap:5px!important;color:rgba(255,255,255,.8)!important;font-size:.78em!important;cursor:pointer!important;margin-bottom:6px!important}',
            '.ir-log-check input{accent-color:#f4c430!important}',
            '.ir-log-go{background:#f4c430!important;color:#000!important;border:none!important;border-radius:5px!important;padding:5px 12px!important;font-size:.78em!important;font-weight:700!important;cursor:pointer!important}',
            '.ir-log-go:hover{background:#ffd84d!important}',
            '.ir-log-status{font-size:.76em!important;color:rgba(255,255,255,.6)!important}',
            '.ir-log-hint{font-size:.72em!important;color:rgba(255,255,255,.45)!important;margin-bottom:6px!important}',
            '.ir-rb{background:none!important;border:1px solid rgba(255,70,70,.35)!important;color:rgba(255,100,100,.75)!important;border-radius:4px!important;padding:3px 8px!important;font-size:.76em!important;cursor:pointer!important;margin-left:auto!important;transition:all .2s!important}',
            '.ir-rb:hover{background:rgba(255,40,40,.15)!important;color:#ff7070!important}',
            '.ir-rb.ir-rb-armed{background:rgba(255,40,40,.22)!important;border-color:#ff5050!important;color:#ff9090!important}',
            // Ratings list
            '.ir-tb{width:100%!important;background:none!important;border:1px solid rgba(255,255,255,.12)!important;color:rgba(255,255,255,.55)!important;border-radius:6px!important;padding:5px 10px!important;font-size:.8em!important;cursor:pointer!important;text-align:left!important;transition:all .2s!important}',
            '.ir-tb:hover{background:rgba(255,255,255,.07)!important;color:#fff!important}',
            '.ir-list{margin-top:10px!important;max-height:min(380px,45vh)!important;overflow-y:auto!important;scrollbar-width:thin!important;padding-right:4px!important}',
            '.ir-li{padding:12px 2px 14px!important;border-bottom:1px solid rgba(255,255,255,.07)!important;font-size:.92em!important}',
            '.ir-li:first-child{padding-top:4px!important}',
            '.ir-li:last-child{border-bottom:none!important}',
            // Byline in Letterboxd's order: who, their stars, then when.
            '.ir-li-top{display:flex!important;align-items:baseline!important;gap:8px!important;line-height:1.3!important}',
            '.ir-ln{flex:0 1 auto!important;min-width:0!important;font-weight:700!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;color:#fff!important}',
            '.ir-li-top .ir-ls{flex:1 0 auto!important;font-size:.95em!important;letter-spacing:.04em!important}',
            '.ir-li-top .ir-lv{margin-left:auto!important}',
            '.ir-li-review{font-size:.97em!important;color:rgba(255,255,255,.8)!important;margin-top:7px!important;line-height:1.6!important;word-break:break-word!important;overflow-wrap:anywhere!important}',
            '.ir-li-review.ir-clamp{display:-webkit-box!important;-webkit-line-clamp:6!important;-webkit-box-orient:vertical!important;overflow:hidden!important}',
            // The cover: the review blurred past reading, a veil, and Show.
            // Without blur support (old TV browsers) the text is not drawn at
            // all, so nothing leaks; the veil alone is the cover.
            '.ir-spoil-cover{position:relative!important;display:block!important;min-height:76px!important;max-height:92px!important;overflow:hidden!important;border-radius:8px!important;background:rgba(255,255,255,.04)!important;margin-top:2px!important}',
            '.ir-spoil-blur{display:block!important;visibility:hidden!important;padding:8px 12px!important;line-height:1.6!important;color:rgba(255,255,255,.7)!important;user-select:none!important;pointer-events:none!important}',
            '@supports ((filter:blur(6px)) or (-webkit-filter:blur(6px))){.ir-spoil-blur{visibility:visible!important;-webkit-filter:blur(6px)!important;filter:blur(6px)!important;opacity:.6!important}}',
            '.ir-spoil-veil{position:absolute!important;inset:0!important;top:0!important;left:0!important;right:0!important;bottom:0!important;display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;gap:6px!important;text-align:center!important;padding:8px 12px!important;background:rgba(14,14,14,.45)!important}',
            '.ir-spoil-veil .ir-spoil-note{color:rgba(255,255,255,.78)!important;font-size:.9em!important}',
            '.ir-spoil-veil .ir-spoil-show{margin:0!important;padding:6px 16px!important;border-radius:999px!important;background:rgba(244,196,48,.14)!important;border:1px solid rgba(244,196,48,.5)!important;text-decoration:none!important;font-size:.88em!important}',
            '.ir-spoil-veil .ir-spoil-show:hover{background:rgba(244,196,48,.24)!important;color:#ffd84d!important}',
            '.ir-spoil-covered{font-style:normal!important;border-left:none!important;padding-left:0!important}',
            '.ir-spoil-uncovered .ir-spoil-body{display:block!important}',
            // Full-screen writing. In the panel the sheet is just a block and
            // its header stays hidden; expanded, the wrap is the backdrop and
            // the sheet a centred writing page, like Letterboxd's dialog.
            '.ir-rev-head,.ir-rev-act{display:none!important}',
            '.ir-rev-tool-full .ir-ic-close{display:none}.ir-rev-full .ir-rev-tool-full .ir-ic-open{display:none}.ir-rev-full .ir-rev-tool-full .ir-ic-close{display:inline}',
            '.ir-panel.ir-panel-writing{-webkit-backdrop-filter:none!important;backdrop-filter:none!important;overflow:visible!important}',
            'html.ir-writing-lock,html.ir-writing-lock body{overflow:hidden!important}',
            '.ir-rev-wrap.ir-rev-full{position:fixed!important;top:0!important;left:0!important;right:0!important;bottom:0!important;z-index:30!important;margin:0!important;display:flex!important;align-items:center!important;justify-content:center!important;padding:clamp(12px,4vh,48px) 16px!important;background:rgba(6,6,8,.78)!important;animation:irRevIn .22s cubic-bezier(.25,1,.5,1)!important;font-size:15px!important;line-height:1.4!important}',
            '@keyframes irRevIn{from{opacity:0}to{opacity:1}}',
            '.ir-rev-full .ir-rev-sheet{display:flex!important;flex-direction:column!important;width:100%!important;max-width:760px!important;height:100%!important;max-height:820px!important;background:#161618!important;border:1px solid rgba(255,255,255,.1)!important;border-radius:14px!important;padding:22px 24px 18px!important;box-shadow:0 30px 80px rgba(0,0,0,.6)!important;color:#fff!important;animation:irRevUp .28s cubic-bezier(.25,1,.5,1)!important}',
            '@keyframes irRevUp{from{transform:translateY(14px);opacity:.4}to{transform:none;opacity:1}}',
            '@media (prefers-reduced-motion:reduce){.ir-rev-wrap.ir-rev-full,.ir-rev-full .ir-rev-sheet{animation:none!important}}',
            '.ir-rev-full .ir-rev-head{display:flex!important;align-items:center!important;gap:16px!important;margin-bottom:18px!important}',
            '.ir-rev-poster{width:58px!important;height:87px!important;object-fit:cover!important;border-radius:5px!important;flex-shrink:0!important;box-shadow:0 0 0 1px rgba(255,255,255,.1)!important;background:rgba(255,255,255,.05)!important}',
            '.ir-rev-head-text{display:flex!important;flex-direction:column!important;gap:4px!important;min-width:0!important}',
            '.ir-rev-kicker{font-size:.72em!important;font-weight:700!important;letter-spacing:.09em!important;text-transform:uppercase!important;color:rgba(255,255,255,.5)!important}',
            '.ir-rev-title{font-size:1.5em!important;font-weight:700!important;line-height:1.2!important;color:#fff!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            '.ir-rev-si{margin:2px 0 0!important;font-size:.82em!important}',
            '.ir-rev-close{margin-left:auto!important;align-self:flex-start!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;width:38px!important;height:38px!important;border-radius:50%!important;background:none!important;border:none!important;color:rgba(255,255,255,.6)!important;cursor:pointer!important;transition:background .15s,color .15s!important;flex-shrink:0!important}',
            '.ir-rev-close svg{width:18px!important;height:18px!important}',
            '.ir-rev-close:hover{background:rgba(255,255,255,.08)!important;color:#fff!important}',
            '.ir-rev-close:focus-visible{outline:2px solid #f4c430!important;outline-offset:2px!important}',
            '.ir-rev-full .ir-rev-field{flex:1 1 auto!important;display:flex!important;flex-direction:column!important;min-height:0!important}',
            '.ir-rev-full .ir-rev-tools{padding:6px 8px!important}',
            '.ir-rev-full .ir-rev,.ir-rev-full .ir-rev-preview{flex:1 1 auto!important;height:auto!important;min-height:0!important;max-height:none!important;font-size:1.08em!important;line-height:1.75!important;padding:18px 22px!important}',
            '.ir-rev-full .ir-rev-preview{max-width:none!important}',
            '.ir-rev-full .ir-rev-foot{margin-top:14px!important;gap:16px!important}',
            '.ir-rev-full .ir-rev-hint{margin-left:auto!important}',
            '.ir-rev-full .ir-rev-act{display:flex!important;align-items:center!important;flex-wrap:wrap!important;gap:10px 14px!important;margin-top:14px!important;padding-top:14px!important;border-top:1px solid rgba(255,255,255,.08)!important}',
            '.ir-rev-watched{display:inline-flex!important;align-items:center!important;gap:7px!important;font-size:.88em!important;color:rgba(255,255,255,.8)!important;cursor:pointer!important;user-select:none!important}',
            '.ir-rev-watched input{margin:0!important;width:15px!important;height:15px!important;accent-color:#f4c430;cursor:pointer!important}',
            '.ir-rev-date{background:rgba(255,255,255,.06)!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:6px!important;color:#fff!important;font-size:.86em!important;padding:6px 8px!important;outline:none!important;color-scheme:dark!important}',
            '.ir-rev-date:focus{border-color:rgba(244,196,48,.6)!important}',
            '.ir-rev-msg{flex:1 1 auto!important;font-size:.82em!important;color:rgba(255,255,255,.6)!important;text-align:right!important;min-width:0!important}',
            '.ir-rev-msg-warn{color:#ffc36b!important}.ir-rev-msg-err{color:#ff8080!important}',
            '.ir-rev-save{display:inline-flex!important;align-items:center!important;background:#f4c430!important;color:#141414!important;border:none!important;border-radius:8px!important;padding:9px 26px!important;font-size:.95em!important;font-weight:700!important;cursor:pointer!important;transition:background .15s!important;margin-left:auto!important}',
            '.ir-rev-save:hover{background:#ffd84d!important}',
            '.ir-rev-save:disabled{opacity:.55!important;cursor:default!important}',
            '.ir-rev-save:focus-visible{outline:2px solid #fff!important;outline-offset:2px!important}',
            // "Unsaved draft restored" under the review box
            '.ir-rev-draft{display:flex!important;align-items:center!important;gap:8px!important;margin-top:7px!important;padding:0 2px!important;font-size:.78em!important;color:rgba(255,255,255,.6)!important}',
            '.ir-rev-draft[hidden]{display:none!important}',
            '.ir-rev-draft-x{background:none!important;border:none!important;padding:2px 0!important;color:#f4c430!important;font-size:1em!important;font-weight:600!important;cursor:pointer!important;text-decoration:underline!important;text-underline-offset:2px!important;text-decoration-color:rgba(244,196,48,.45)!important}',
            '.ir-log-write{background:none!important;border:none!important;color:rgba(244,196,48,.9)!important;font-size:.78em!important;font-weight:600!important;cursor:pointer!important;padding:4px 2px!important;text-decoration:underline!important;text-underline-offset:2px!important;text-decoration-color:rgba(244,196,48,.4)!important}',
            '.ir-log-write:hover{color:#ffd84d!important}',
            // Likes on reviews
            '.ir-li-foot{display:flex!important;align-items:center!important;gap:10px!important;margin-top:8px!important;font-size:.8em!important;color:rgba(255,255,255,.45)!important}',
            '.ir-like{display:inline-flex!important;align-items:center!important;gap:5px!important;background:none!important;border:none!important;padding:3px 0!important;color:rgba(255,255,255,.55)!important;font-size:1em!important;font-weight:600!important;cursor:pointer!important;transition:color .15s!important}',
            '.ir-like:hover{color:#fff!important}',
            '.ir-like.ir-on{color:#ff6b81!important}',
            '.ir-like:disabled{cursor:default!important}',
            '.ir-like:focus-visible{outline:2px solid #f4c430!important;outline-offset:2px!important;border-radius:3px!important}',
            '.ir-like-heart{font-size:1.15em!important;line-height:1!important}',
            '.ir-like-own{color:#ff6b81!important}',
            '@media (pointer:coarse){.ir-like{padding:10px 4px!important}.ir-rev-close{width:44px!important;height:44px!important}}',
            '@media (max-width:600px){.ir-rev-full .ir-rev-act{gap:10px!important}.ir-rev-msg{flex-basis:100%!important;order:3!important;text-align:left!important}}',
            // Phones: the sheet is the whole screen.
            '@media (max-width:600px){.ir-rev-wrap.ir-rev-full{padding:0!important}.ir-rev-full .ir-rev-sheet{max-height:none!important;border-radius:0!important;border:none!important;padding:16px 14px 14px!important}.ir-rev-full .ir-rev,.ir-rev-full .ir-rev-preview{padding:14px 14px!important;font-size:1.05em!important}.ir-rev-title{font-size:1.2em!important}.ir-rev-poster{width:44px!important;height:66px!important}}',
            // TV: bigger type for reading across a room.
            'html[data-st-tv="1"] .ir-rev-wrap.ir-rev-full{font-size:22px!important}',
            'html[data-st-tv="1"] .ir-rev-full .ir-rev-sheet{max-width:1100px!important;max-height:none!important}',
            '.ir-li-review .ir-spoil-tag,.ir-spoil-uncovered .ir-spoil-tag{display:block!important;width:-webkit-max-content!important;width:max-content!important;margin:0 0 6px!important}',
            '.ir-li-more{background:none!important;border:none!important;color:rgba(255,255,255,.55)!important;font-size:.82em!important;font-weight:600!important;padding:4px 0 0!important;cursor:pointer!important;letter-spacing:.02em!important}',
            '.ir-li-more:hover{color:#f4c430!important}',
            '.ir-li-more:focus-visible{outline:2px solid #f4c430!important;outline-offset:2px!important;border-radius:3px!important}',
            '.ir-ls{color:#f4c430!important;font-size:.9em!important;white-space:nowrap!important}',
            '.ir-lv{color:rgba(255,255,255,.4)!important;font-size:.72em!important;white-space:nowrap!important}',
            '.ir-empty{color:rgba(255,255,255,.38)!important;text-align:center!important;padding:12px 0!important;margin:0!important;font-size:.88em!important}',
            // Recent panel
            '.ir-recent-panel{padding:0!important}',
            '.ir-rec-title{font-size:.72em!important;text-transform:uppercase!important;letter-spacing:.08em!important;color:rgba(255,255,255,.4)!important;margin-bottom:10px!important;font-weight:600!important;display:flex!important;align-items:center!important;justify-content:space-between!important}',
            '.ir-rec-open-btn{font-size:.9em!important;color:#f4c430!important;background:none!important;border:none!important;cursor:pointer!important;padding:0!important;letter-spacing:0!important;text-transform:none!important;font-weight:700!important}',
            '.ir-rec-open-btn:hover{text-decoration:underline!important}',
            '.ir-rec-list{max-height:260px!important;overflow-y:auto!important;scrollbar-width:thin!important}',
            '.ir-rec-item{display:flex!important;align-items:flex-start!important;gap:8px!important;padding:7px 4px!important;border-bottom:1px solid rgba(255,255,255,.05)!important;font-size:.84em!important;cursor:pointer!important;transition:background .15s!important;border-radius:4px!important}',
            '.ir-rec-item:last-child{border-bottom:none!important}',
            '.ir-rec-item:hover{background:rgba(255,255,255,.04)!important}',
            '.ir-rec-info{flex:1!important;overflow:hidden!important}',
            '.ir-rec-name{color:#fff!important;font-weight:600!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;margin-bottom:2px!important}',
            '.ir-rec-meta{color:rgba(255,255,255,.45)!important;font-size:.82em!important}',
            '.ir-rec-by{color:#f4c430!important;font-weight:600!important}',
            '.ir-rec-rev{font-size:.78em!important;color:rgba(255,255,255,.4)!important;margin-top:3px!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;font-style:italic!important}',
            '.ir-rec-stars{color:#f4c430!important;font-size:.92em!important;white-space:nowrap!important;font-weight:700!important;flex-shrink:0!important}',
            // Page badge
            '#ir-page-badge{display:block!important;margin-bottom:8px!important;margin-right:8px!important;background:rgba(10,10,10,.85)!important;border:1px solid rgba(244,196,48,.5)!important;border-radius:4px!important;padding:3px 10px!important;font-size:.82em!important;font-weight:700!important;color:#f4c430!important;cursor:pointer!important;white-space:nowrap!important;line-height:1.6!important;width:fit-content!important}',
            '#ir-page-badge:hover{background:rgba(30,30,30,.95)!important}',
            '#ir-page-badge{font-family:inherit!important;-webkit-appearance:none!important;appearance:none!important;text-align:left!important}',
            '#ir-page-badge .ir-pb-star,#ir-page-badge .ir-pb-label{color:#f4c430!important}',
            '#ir-page-badge .ir-pb-num{color:#fff!important}',
            '#ir-page-badge.ir-page-badge-empty{color:rgba(255,255,255,.5)!important;border-color:rgba(255,255,255,.25)!important;background:rgba(10,10,10,.55)!important;font-weight:600!important}',
            '.ir-native-rating-hidden{display:none!important}',
            'html[data-st-tv="1"] #ir-page-badge:focus{outline:none!important;background:rgba(45,45,45,.98)!important;box-shadow:0 0 0 3px #f4c430,0 0 14px 2px rgba(244,196,48,.55)!important}',
            // [v1.6.4] (#8, locksoft) Give EVERY focusable element inside the rating
            // widget a visible ring on TV — pill, panel buttons, star input, textarea,
            // language/size pickers — so D-pad focus is always obvious.
            'html[data-st-tv="1"] #ir-widget :focus{outline:none!important;border-radius:8px!important;box-shadow:0 0 0 3px #f4c430,0 0 12px 2px rgba(244,196,48,.45)!important}',
            'html[data-st-tv="1"] #ir-widget .ir-sw:focus{outline:none!important;box-shadow:none!important;transform:scale(1.3)!important;filter:drop-shadow(0 0 6px rgba(244,196,48,.9))!important}',
            'html[data-st-tv="1"][data-st-size="large"] .ir-pill{padding:14px 28px!important;font-size:26px!important}',
            'html[data-st-tv="1"][data-st-size="large"] #ir-page-badge{font-size:24px!important;padding:8px 18px!important}',
            // [v1.6.5] (#8, locksoft follow-up video) v1.6.4 made every panel
            // control D-pad FOCUSABLE on TV but never scaled the panel itself, so
            // you could focus controls you still couldn't read: the panel inherits
            // #ir-widget's 14px and its children are em-based off that (review box
            // .8em ~= 11px on a 1080p TV). Setting the panel font-size in absolute
            // px cascades to every em child, so one rule covers the whole panel.
            // max-height guards the taller text against running off-screen.
            'html[data-st-tv="1"][data-st-size="large"] .ir-panel{width:560px!important;padding:26px!important;font-size:22px!important;max-height:80vh!important;overflow-y:auto!important}',
            // [v1.6.2] (#8, locksoft) TV: post-playback popup stars are focusable; show a focus ring.
            '#ir-pp-prompt .ir-pp-star{border-radius:6px;outline:none}',
            'html[data-st-tv="1"] #ir-pp-prompt .ir-pp-star:focus{outline:3px solid #f4c430!important;outline-offset:2px!important}',
            'html[data-st-tv="1"] #ir-pp-prompt .ir-pp-later:focus,html[data-st-tv="1"] #ir-pp-prompt .ir-pp-save:focus{outline:3px solid #f4c430!important;outline-offset:2px!important}',
            // ── My Ratings overlay — red/black theme ──────────────────────
            '#ir-overlay{position:fixed!important;top:0!important;left:0!important;right:0!important;bottom:0!important;width:100vw!important;height:100vh!important;height:100dvh!important;max-width:100vw!important;max-height:100vh!important;z-index:2147483646!important;background:#080808!important;display:none!important;flex-direction:column!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif!important;color:#fff!important;margin:0!important;padding:0!important;transform:none!important;box-sizing:border-box!important;overflow:hidden!important}',
            'html.ir-ov-locked,body.ir-ov-locked{overflow:hidden!important}',
            '#ir-overlay.ir-ov-open{display:flex!important}',
            // Sticky topbar
            '.ir-ov-topbar{background:#0e0e0e!important;border-bottom:2px solid #b81c1c!important;flex-shrink:0!important;padding:0 36px!important}',
            '.ir-ov-header{display:flex!important;align-items:center!important;gap:16px!important;height:64px!important;flex-wrap:wrap!important}',
            '.ir-ov-title{font-size:1.2em!important;font-weight:800!important;color:#fff!important;margin:0!important;flex:1!important;min-width:120px!important;letter-spacing:-.02em!important}',
            '.ir-ov-title-star{color:#cc2020!important;margin-right:6px!important}',
            '.ir-ov-count{font-size:.75em!important;color:rgba(255,255,255,.4)!important;white-space:nowrap!important;background:rgba(255,255,255,.06)!important;border:1px solid rgba(255,255,255,.1)!important;padding:4px 12px!important;border-radius:20px!important;font-weight:500!important}',
            '.ir-ov-sort{background:#1a1a1a!important;border:1px solid rgba(255,255,255,.12)!important;color:#fff!important;border-radius:8px!important;padding:8px 14px!important;font-size:.8em!important;cursor:pointer!important;outline:none!important;transition:border-color .15s!important}',
            '.ir-ov-sort:hover{border-color:rgba(200,30,30,.6)!important}',
            '.ir-ov-sort:focus{border-color:#cc2020!important}',
            '.ir-ov-sort option{background:#141414!important;color:#fff!important}',
            '.ir-ov-close{background:none!important;border:1px solid rgba(200,30,30,.4)!important;color:rgba(220,100,100,.8)!important;border-radius:8px!important;padding:8px 18px!important;font-size:.8em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important;white-space:nowrap!important;letter-spacing:.02em!important}',
            '.ir-ov-close:hover{background:rgba(180,20,20,.15)!important;border-color:#cc2020!important;color:#ff8080!important}',
            // Overlay External Sync button + panel — reuses Letterboxd panel tokens for visual consistency
            '.ir-ov-es{background:none!important;border:1px solid rgba(244,196,48,.35)!important;color:rgba(244,196,48,.85)!important;border-radius:8px!important;padding:8px 16px!important;font-size:.8em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important;white-space:nowrap!important;letter-spacing:.02em!important}',
            '.ir-ov-es:hover{background:rgba(244,196,48,.12)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-ov-es.ir-ov-es-active{background:rgba(244,196,48,.18)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-ov-es-panel{background:#141414!important;border:1px solid rgba(244,196,48,.22)!important;border-radius:10px!important;padding:14px 18px!important;margin:0 0 14px!important}',
            '.ir-ov-es-providers{display:flex!important;flex-direction:column!important;gap:12px!important}',
            '.ir-ov-es-provider{background:rgba(255,255,255,.025)!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:8px!important;padding:12px 14px!important;display:flex!important;flex-direction:column!important;gap:8px!important}',
            '.ir-ov-es-provider-head{display:flex!important;align-items:center!important;gap:10px!important;flex-wrap:wrap!important}',
            '.ir-ov-es-provider-name{font-size:.85em!important;font-weight:700!important;color:#fff!important;flex:1!important;min-width:80px!important}',
            '.ir-ov-es-exp-tag{font-size:.62em!important;font-weight:700!important;text-transform:uppercase!important;letter-spacing:.04em!important;color:#f4c430!important;background:rgba(244,196,48,.12)!important;border:1px solid rgba(244,196,48,.35)!important;border-radius:4px!important;padding:1px 5px!important;margin-left:6px!important;vertical-align:middle!important}',
            '.ir-ov-es-exp-note{font-size:.72em!important;color:rgba(255,255,255,.55)!important;line-height:1.5!important;margin:2px 0 6px!important}',
            '.ir-ov-es-badge{font-size:.7em!important;font-weight:700!important;padding:2px 8px!important;border-radius:12px!important;white-space:nowrap!important}',
            '.ir-ov-es-badge-connected{background:rgba(82,181,75,.2)!important;color:#7fd97a!important;border:1px solid rgba(82,181,75,.4)!important}',
            '.ir-ov-es-badge-disconnected{background:rgba(255,255,255,.06)!important;color:rgba(255,255,255,.45)!important;border:1px solid rgba(255,255,255,.12)!important}',
            '.ir-ov-es-meta{font-size:.72em!important;color:rgba(255,255,255,.45)!important;line-height:1.5!important}',
            '.ir-ov-es-meta span{color:rgba(255,255,255,.65)!important}',
            '.ir-ov-es-error{font-size:.72em!important;color:#ff8080!important;line-height:1.4!important;margin-top:2px!important}',
            '.ir-ov-es-controls{display:flex!important;align-items:center!important;gap:8px!important;flex-wrap:wrap!important}',
            '.ir-ov-es-dir{background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:6px!important;color:#fff!important;font-size:.78em!important;padding:6px 10px!important;outline:none!important;cursor:pointer!important;transition:border-color .15s!important}',
            '.ir-ov-es-dir:focus{border-color:rgba(244,196,48,.5)!important}',
            '.ir-ov-es-dir option{background:#141414!important;color:#fff!important}',
            '.ir-ov-es-btn{background:rgba(255,255,255,.08)!important;color:rgba(255,255,255,.85)!important;border:1px solid rgba(255,255,255,.18)!important;border-radius:6px!important;padding:6px 12px!important;font-size:.78em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important;white-space:nowrap!important}',
            '.ir-ov-es-btn:hover{background:rgba(255,255,255,.15)!important;border-color:rgba(255,255,255,.35)!important;color:#fff!important}',
            '.ir-ov-es-btn:disabled{opacity:.45!important;cursor:not-allowed!important}',
            '.ir-ov-es-btn-sync{background:rgba(244,196,48,.1)!important;color:#f4c430!important;border-color:rgba(244,196,48,.4)!important}',
            '.ir-ov-es-btn-sync:hover{background:rgba(244,196,48,.18)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-ov-es-btn-disc{background:rgba(200,30,30,.1)!important;color:rgba(255,140,140,.85)!important;border-color:rgba(200,30,30,.3)!important}',
            '.ir-ov-es-btn-disc:hover{background:rgba(200,30,30,.2)!important;border-color:#cc2020!important;color:#ff8080!important}',
            '.ir-ov-es-btn-conn{background:#f4c430!important;color:#000!important;border:none!important;border-radius:6px!important;padding:7px 16px!important;font-size:.8em!important;font-weight:700!important;cursor:pointer!important;transition:transform .1s,background .15s!important}',
            '.ir-ov-es-btn-conn:hover{background:#ffd84d!important;transform:scale(1.04)!important}',
            '.ir-ov-es-status{font-size:.75em!important;color:rgba(255,255,255,.6)!important;margin-top:4px!important;line-height:1.5!important;min-height:1em!important;padding:6px 10px!important;background:rgba(0,0,0,.3)!important;border-radius:5px!important;display:none!important}',
            '.ir-ov-es-status.ir-ov-es-vis{display:block!important}',
            '.ir-ov-es-status.ir-ov-es-ok{color:#7fd97a!important}',
            '.ir-ov-es-status.ir-ov-es-err{color:#ff8080!important}',
            '.ir-ov-es-auth-box{padding:8px 10px!important;background:rgba(244,196,48,.06)!important;border:1px solid rgba(244,196,48,.22)!important;border-radius:6px!important;font-size:.78em!important;line-height:1.6!important}',
            '.ir-ov-es-auth-code{font-size:1.4em!important;font-weight:800!important;letter-spacing:.15em!important;color:#f4c430!important;font-family:ui-monospace,Menlo,Consolas,monospace!important}',
            '.ir-ov-es-auth-link{color:#f4c430!important;text-decoration:underline!important;word-break:break-all!important}',
            '.ir-ov-es-yamtrack-form{display:flex!important;align-items:center!important;gap:8px!important;flex-wrap:wrap!important}',
            '.ir-ov-es-yamtrack-input{background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:6px!important;color:#fff!important;font-size:.78em!important;padding:6px 10px!important;outline:none!important;transition:border-color .15s!important;min-width:120px!important;flex:1!important}',
            '.ir-ov-es-yamtrack-input:focus{border-color:rgba(244,196,48,.5)!important}',
            '.ir-ov-es-yamtrack-input::placeholder{color:rgba(255,255,255,.25)!important}',
            '.ir-ov-es-io-row{display:flex!important;align-items:center!important;gap:8px!important;flex-wrap:wrap!important;margin-top:6px!important;padding-top:8px!important;border-top:1px solid rgba(255,255,255,.06)!important}',
            '.ir-ov-es-io-label{font-size:.72em!important;color:rgba(255,255,255,.5)!important;font-weight:700!important;text-transform:uppercase!important;letter-spacing:.05em!important;white-space:nowrap!important}',
            '.ir-ov-es-import-label{display:inline-flex!important;align-items:center!important;cursor:pointer!important;background:rgba(244,196,48,.08)!important;border:1px dashed rgba(244,196,48,.4)!important;border-radius:6px!important;padding:6px 12px!important;font-size:.78em!important;color:rgba(255,255,255,.88)!important;font-weight:600!important;transition:all .15s!important}',
            '.ir-ov-es-import-label:hover{background:rgba(244,196,48,.15)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-ov-es-import-label input{display:none!important}',
            // Overlay Letterboxd button + dropdown panel
            '.ir-ov-lb,.ir-ov-szd{background:none!important;border:1px solid rgba(244,196,48,.35)!important;color:rgba(244,196,48,.85)!important;border-radius:8px!important;padding:8px 16px!important;font-size:.8em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important;white-space:nowrap!important;letter-spacing:.02em!important}',
            '.ir-ov-lb:hover,.ir-ov-szd:hover{background:rgba(244,196,48,.12)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-ov-prefs{background:none!important;border:1px solid rgba(255,255,255,.18)!important;color:rgba(255,255,255,.75)!important;border-radius:8px!important;padding:8px 16px!important;font-size:.8em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important;white-space:nowrap!important;letter-spacing:.02em!important}',
            '.ir-ov-prefs:hover{background:rgba(255,255,255,.08)!important;border-color:rgba(255,255,255,.35)!important;color:#fff!important}',
            '.ir-ov-lb.ir-ov-lb-active,.ir-ov-szd.ir-ov-lb-active{background:rgba(244,196,48,.18)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-ov-lb-panel,.ir-ov-szd-panel{background:#141414!important;border:1px solid rgba(244,196,48,.22)!important;border-radius:10px!important;padding:14px 18px!important;margin:0 0 14px!important}',
            '.ir-ov-lb-row,.ir-ov-szd-row{display:flex!important;align-items:center!important;gap:10px!important;margin-bottom:10px!important;flex-wrap:wrap!important}',
            '.ir-ov-lb-row:last-child,.ir-ov-szd-row:last-child{margin-bottom:0!important}',
            '.ir-ov-lb-sep,.ir-ov-szd-sep{height:1px!important;background:rgba(255,255,255,.10)!important;margin:14px 0!important}',
            '.ir-ov-lb-warn,.ir-ov-szd-warn{background:rgba(244,196,48,.10)!important;border:1px solid rgba(244,196,48,.35)!important;border-radius:6px!important;padding:8px 12px!important;font-size:.78em!important;line-height:1.5!important;color:#f0d68a!important;margin-bottom:10px!important}',
            '.ir-ov-lb-csv{background:rgba(255,255,255,.08)!important;color:#fff!important;border:1px solid rgba(255,255,255,.22)!important;border-radius:6px!important;padding:7px 14px!important;font-size:.78em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important}',
            '.ir-ov-lb-csv:hover{background:rgba(255,255,255,.16)!important;border-color:rgba(255,255,255,.45)!important}',
            '.ir-ov-lb-pw,.ir-ov-lb-cookies,.ir-ov-lb-ua,.ir-ov-szd-email,.ir-ov-szd-pw{background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:6px!important;color:#fff!important;font-size:.85em!important;padding:7px 12px!important;outline:none!important;min-width:200px!important;flex:1!important;max-width:340px!important}',
            '.ir-ov-lb-pw:focus,.ir-ov-lb-cookies:focus,.ir-ov-lb-ua:focus,.ir-ov-szd-email:focus,.ir-ov-szd-pw:focus{border-color:rgba(244,196,48,.5)!important}',
            '.ir-ov-lb-verify,.ir-ov-lb-push-save,.ir-ov-lb-push-now,.ir-ov-szd-verify,.ir-ov-szd-save,.ir-ov-szd-now,.ir-ov-szd-sync{background:#f4c430!important;color:#000!important;border:none!important;border-radius:6px!important;padding:7px 16px!important;font-size:.8em!important;font-weight:700!important;cursor:pointer!important;transition:transform .1s,background .15s!important}',
            '.ir-ov-lb-verify,.ir-ov-szd-verify{background:rgba(255,255,255,.10)!important;color:#fff!important;border:1px solid rgba(255,255,255,.22)!important}',
            '.ir-ov-lb-verify:hover,.ir-ov-szd-verify:hover{background:rgba(255,255,255,.18)!important}',
            '.ir-ov-lb-push-save:hover,.ir-ov-lb-push-now:hover,.ir-ov-szd-save:hover,.ir-ov-szd-now:hover,.ir-ov-szd-sync:hover{background:#ffd84d!important;transform:scale(1.04)!important}',
            '.ir-ov-lb-adv{margin:6px 0!important;font-size:.8em!important}',
            '.ir-ov-lb-adv summary{cursor:pointer!important;color:#f4c430!important;padding:4px 0!important}',
            '.ir-ov-lb-push-status,.ir-ov-szd-status{font-size:.8em!important;line-height:1.5!important;margin-top:8px!important;min-height:1.2em!important}',
            '.ir-ov-lb-label,.ir-ov-szd-label{color:rgba(255,255,255,.6)!important;font-size:.75em!important;text-transform:uppercase!important;letter-spacing:.05em!important;font-weight:700!important;white-space:nowrap!important}',
            '.ir-ov-lb-user,.ir-ov-szd-username{background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:6px!important;color:#fff!important;font-size:.85em!important;padding:7px 12px!important;outline:none!important;transition:border-color .2s!important;min-width:180px!important;flex:1!important;max-width:280px!important}',
            '.ir-ov-lb-user:focus,.ir-ov-szd-username:focus{border-color:rgba(244,196,48,.5)!important}',
            '.ir-ov-lb-user::placeholder,.ir-ov-szd-username::placeholder{color:rgba(255,255,255,.25)!important}',
            '.ir-ov-lb-check,.ir-ov-szd-check{display:flex!important;align-items:center!important;gap:6px!important;color:rgba(255,255,255,.85)!important;font-size:.8em!important;cursor:pointer!important;white-space:nowrap!important}',
            '.ir-ov-lb-check input,.ir-ov-szd-check input,.ir-ov-lb input[type=checkbox],.ir-ov-szd input[type=checkbox]{accent-color:#f4c430!important;width:15px!important;height:15px!important;appearance:checkbox!important;-webkit-appearance:checkbox!important;-moz-appearance:checkbox!important;opacity:1!important;visibility:visible!important;display:inline-block!important;position:static!important;pointer-events:auto!important;clip:auto!important;overflow:visible!important;margin:0!important;padding:0!important;flex:0 0 auto!important;min-width:15px!important;min-height:15px!important;max-width:15px!important;max-height:15px!important;background:transparent!important;border:2px solid rgba(255,255,255,.4)!important;border-radius:3px!important;cursor:pointer!important}',
            // Some setups (KefinTweaks, custom CSS) hide every native checkbox on the
            // page expecting Jellyfin's own styled replacement beside it. Ours have no
            // replacement, so the box simply vanished and the panel read as a row of
            // bare labels. Force the native control back, exactly as the config page
            // already had to.
            '.ir-ov-lb-check input:checked,.ir-ov-szd-check input:checked{background:#f4c430!important;border-color:#f4c430!important}',
            '.ir-ov-lb-save,.ir-ov-lb-sync{background:#f4c430!important;color:#000!important;border:none!important;border-radius:6px!important;padding:7px 16px!important;font-size:.8em!important;font-weight:700!important;cursor:pointer!important;transition:transform .1s,background .15s!important}',
            '.ir-ov-lb-save:hover,.ir-ov-lb-sync:hover{background:#ffd84d!important;transform:scale(1.04)!important}',
            '.ir-ov-lb-sync{background:rgba(200,30,30,.9)!important;color:#fff!important}',
            '.ir-ov-lb-sync:hover{background:#d42828!important}',
            '.ir-ov-lb-fullsync{background:rgba(255,255,255,.08)!important;color:#fff!important;border:1px solid rgba(244,196,48,.55)!important;border-radius:6px!important;padding:8px 14px!important;font-weight:700!important;cursor:pointer!important;font-size:.85em!important}',
            '.ir-ov-lb-fullsync:hover{background:rgba(244,196,48,.18)!important}',
            '.ir-ov-lb-fullsync:disabled{opacity:.55!important;cursor:default!important}',
            '.ir-ov-lb-diag{background:rgba(255,255,255,.08)!important;color:rgba(255,255,255,.85)!important;border:1px solid rgba(255,255,255,.2)!important;border-radius:6px!important;padding:7px 14px!important;font-size:.78em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important}',
            '.ir-ov-lb-diag:hover{background:rgba(255,255,255,.15)!important;border-color:rgba(255,255,255,.4)!important;color:#fff!important}',
            '.ir-ov-lb-scrapefav{background:rgba(244,196,48,.1)!important;color:#f4c430!important;border:1px solid rgba(244,196,48,.4)!important;border-radius:6px!important;padding:7px 14px!important;font-size:.78em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important}',
            '.ir-ov-lb-scrapefav:hover{background:rgba(244,196,48,.18)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-ov-lb-clean{background:rgba(200,30,30,.12)!important;color:rgba(255,140,140,.9)!important;border:1px solid rgba(200,30,30,.35)!important;border-radius:6px!important;padding:7px 14px!important;font-size:.78em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important}',
            '.ir-ov-lb-clean:hover{background:rgba(200,30,30,.22)!important;border-color:#cc2020!important;color:#ff8080!important}',
            '.ir-ov-lb-upload{display:inline-flex!important;align-items:center!important;cursor:pointer!important;background:rgba(244,196,48,.08)!important;border:1px dashed rgba(244,196,48,.4)!important;border-radius:6px!important;padding:8px 16px!important;font-size:.82em!important;color:rgba(255,255,255,.88)!important;font-weight:600!important;transition:all .15s!important}',
            '.ir-ov-lb-upload:hover{background:rgba(244,196,48,.15)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-ov-lb-upload input{display:none!important}',
            '.ir-ov-lb-hint,.ir-ov-szd-hint{font-size:.72em!important;color:rgba(255,255,255,.45)!important;line-height:1.5!important;flex:1!important;min-width:200px!important}',
            '.ir-ov-lb-status{font-size:.8em!important;color:rgba(255,255,255,.65)!important;margin-top:6px!important;line-height:1.5!important;min-height:1em!important}',
            '.ir-ov-lb-status.ir-ov-lb-ok{color:#7fd97a!important}',
            '.ir-ov-lb-status.ir-ov-lb-err{color:#ff8080!important}',
            '.ir-ov-lb-unmatched{margin-top:8px!important;padding:8px 10px!important;background:rgba(0,0,0,.35)!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:6px!important;max-height:140px!important;overflow-y:auto!important;font-size:.74em!important;color:rgba(255,255,255,.5)!important;font-family:ui-monospace,Menlo,Consolas,monospace!important;line-height:1.5!important}',
            '.ir-ov-lb-unmatched-title{color:rgba(255,255,255,.75)!important;font-weight:700!important;margin-bottom:4px!important;font-family:inherit!important}',
            // v1.2.0 — view selector + search input + favorites row + star filter + export
            '.ir-ov-starfilter{background:#141414!important;border:1px solid rgba(255,255,255,.12)!important;color:#fff!important;border-radius:8px!important;padding:8px 12px!important;font-size:.78em!important;cursor:pointer!important;outline:none!important;transition:border-color .15s!important}',
            '.ir-ov-starfilter:hover{border-color:rgba(200,30,30,.6)!important}',
            '.ir-ov-starfilter option{background:#141414!important;color:#fff!important}',
            '.ir-ov-export{background:transparent!important;border:1px solid rgba(255,255,255,.2)!important;color:rgba(255,255,255,.85)!important;border-radius:8px!important;padding:8px 14px!important;font-size:.78em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important;white-space:nowrap!important}',
            '.ir-ov-export:hover{background:rgba(255,255,255,.08)!important;border-color:rgba(255,255,255,.4)!important;color:#fff!important}',
            // Diary entries: different card layout, shows date prominently
            '.ir-ov-diary-list{display:flex!important;flex-direction:column!important;gap:12px!important;padding-bottom:48px!important;max-width:900px!important}',
            '.ir-ov-diary-row{display:flex!important;gap:14px!important;background:#141414!important;border:1px solid rgba(255,255,255,.06)!important;border-radius:10px!important;padding:12px!important;cursor:pointer!important;transition:all .15s!important}',
            '.ir-ov-diary-row:hover{border-color:rgba(200,30,30,.4)!important;background:#1a1010!important;transform:translateX(3px)!important}',
            '.ir-ov-diary-poster{width:60px!important;height:90px!important;border-radius:6px!important;object-fit:cover!important;background:#0a0a0a!important;flex-shrink:0!important}',
            '.ir-ov-diary-main{flex:1!important;min-width:0!important;display:flex!important;flex-direction:column!important;justify-content:center!important}',
            '.ir-ov-diary-head{display:flex!important;align-items:baseline!important;gap:10px!important;margin-bottom:4px!important;flex-wrap:wrap!important}',
            '.ir-ov-diary-title{font-weight:800!important;font-size:1.02em!important;color:#fff!important}',
            '.ir-ov-diary-year{color:rgba(255,255,255,.45)!important;font-size:.82em!important}',
            '.ir-ov-diary-rewatch{background:rgba(96,165,250,.18)!important;color:#60a5fa!important;border:1px solid rgba(96,165,250,.4)!important;border-radius:10px!important;padding:1px 8px!important;font-size:.68em!important;font-weight:700!important;text-transform:uppercase!important;letter-spacing:.05em!important}',
            '.ir-ov-diary-meta{color:rgba(255,255,255,.5)!important;font-size:.78em!important;display:flex!important;gap:12px!important;flex-wrap:wrap!important}',
            '.ir-ov-diary-stars{color:#f4c430!important;font-weight:700!important}',
            // Visual star bar — five glyphs left-to-right, filled by stars value
            '.ir-starbar{display:inline-flex!important;gap:1px!important;align-items:center!important;letter-spacing:0!important;font-size:.95em!important;line-height:1!important}',
            '.ir-starbar-full{color:#f4c430!important}',
            '.ir-starbar-empty{color:rgba(255,255,255,.18)!important}',
            // Half-star: render the filled glyph but clip to the left half via background-clip
            '.ir-starbar-half{position:relative!important;color:rgba(255,255,255,.18)!important;display:inline-block!important}',
            '.ir-starbar-half::before{content:"\u2605"!important;position:absolute!important;left:0!important;top:0!important;width:50%!important;overflow:hidden!important;color:#f4c430!important}',
            '.ir-ov-diary-stars-num{color:#f4c430!important;font-weight:700!important;margin-left:4px!important}',
            '.ir-ov-diary-review{color:rgba(255,255,255,.55)!important;font-size:.78em!important;font-style:italic!important;margin-top:4px!important;line-height:1.5!important}',
            '.ir-ov-diary-month{font-size:.75em!important;text-transform:uppercase!important;letter-spacing:.1em!important;color:rgba(255,255,255,.4)!important;font-weight:800!important;padding:14px 0 6px!important;border-bottom:1px solid rgba(255,255,255,.06)!important;margin-top:14px!important}',
            '.ir-ov-diary-month:first-child{margin-top:0!important}',
            // Watchlist scope toggle (mine vs everyone)
            '.ir-ov-scope{display:flex!important;gap:8px!important;margin:0 0 16px!important;flex-wrap:wrap!important}',
            '.ir-ov-scope-btn{background:#161616!important;border:1px solid rgba(255,255,255,.12)!important;color:rgba(255,255,255,.65)!important;border-radius:8px!important;padding:9px 18px!important;font-size:.78em!important;font-weight:700!important;cursor:pointer!important;letter-spacing:.02em!important;transition:all .15s!important}',
            '.ir-ov-scope-btn:hover{border-color:rgba(200,30,30,.5)!important;color:#fff!important}',
            '.ir-ov-scope-btn.ir-ov-scope-active{background:#cc2020!important;border-color:#cc2020!important;color:#fff!important;box-shadow:0 0 14px rgba(200,30,30,.4)!important}',
            '.ir-ov-scope-user{background:#161616!important;border:1px solid rgba(255,255,255,.12)!important;color:#fff!important;border-radius:8px!important;padding:9px 14px!important;font-size:.78em!important;cursor:pointer!important;outline:none!important;transition:border-color .15s!important;font-weight:600!important}',
            '.ir-ov-scope-user:hover{border-color:rgba(200,30,30,.6)!important}',
            '.ir-ov-scope-user:focus{border-color:#cc2020!important}',
            '.ir-ov-scope-user option{background:#161616!important;color:#fff!important}',
            // Wanted-by sub-line on cards in everyone\'s watchlist mode
            '.ir-ov-card-wantedby{font-size:.66em!important;color:rgba(96,165,250,.85)!important;font-weight:600!important;margin-top:3px!important;text-shadow:0 1px 4px rgba(0,0,0,1)!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            // Reshuffle button in the For You view
            '.ir-ov-reshuffle{background:linear-gradient(135deg,#cc2020,#ff5050)!important;border:none!important;color:#fff!important;padding:10px 20px!important;border-radius:8px!important;font-size:.85em!important;font-weight:700!important;cursor:pointer!important;box-shadow:0 4px 14px rgba(200,30,30,.3)!important;transition:all .15s!important;margin:0 auto 18px!important;display:block!important;letter-spacing:.03em!important}',
            '.ir-ov-reshuffle:hover{transform:translateY(-1px)!important;box-shadow:0 6px 20px rgba(200,30,30,.45)!important}',
            '.ir-ov-reshuffle:active{transform:translateY(0)!important}',
            // Lists view
            '.ir-ov-lists-header{display:flex!important;align-items:center!important;gap:14px!important;margin-bottom:18px!important;flex-wrap:wrap!important}',
            '.ir-ov-lists-new{background:#cc2020!important;border:none!important;color:#fff!important;padding:9px 18px!important;border-radius:8px!important;font-size:.82em!important;font-weight:700!important;cursor:pointer!important;transition:background .15s!important}',
            '.ir-ov-lists-new:hover{background:#d42828!important}',
            '.ir-ov-lists-grid{display:grid!important;grid-template-columns:repeat(auto-fill,minmax(280px,1fr))!important;gap:14px!important;padding-bottom:48px!important}',
            '.ir-ov-list-card{background:#141414!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:10px!important;padding:16px!important;cursor:pointer!important;transition:all .15s!important}',
            '.ir-ov-list-card:hover{border-color:rgba(200,30,30,.5)!important;background:#1a1010!important;transform:translateY(-2px)!important}',
            '.ir-ov-list-name{font-weight:800!important;font-size:1.05em!important;color:#fff!important;margin-bottom:4px!important}',
            '.ir-ov-list-owner{font-size:.72em!important;color:rgba(255,255,255,.4)!important;text-transform:uppercase!important;letter-spacing:.05em!important;margin-bottom:8px!important}',
            '.ir-ov-list-desc{font-size:.82em!important;color:rgba(255,255,255,.6)!important;margin:8px 0!important;line-height:1.5!important}',
            '.ir-ov-list-stats{display:flex!important;gap:12px!important;font-size:.72em!important;color:rgba(255,255,255,.5)!important}',
            '.ir-ov-list-collab{color:#60a5fa!important}',
            '.ir-ov-list-detail{padding:18px 0!important;width:100%!important;max-width:100%!important;overflow-x:hidden!important;word-wrap:break-word!important}',
            '.ir-ov-list-back{background:transparent!important;border:1px solid rgba(255,255,255,.2)!important;color:rgba(255,255,255,.8)!important;border-radius:6px!important;padding:6px 14px!important;font-size:.78em!important;font-weight:600!important;line-height:1.2!important;cursor:pointer!important;display:inline-flex!important;align-items:center!important;gap:6px!important}',
            '.ir-ov-list-back:hover{background:rgba(255,255,255,.08)!important;color:#fff!important}',
            '.ir-ov-list-detail-actions{display:flex!important;gap:10px!important;align-items:center!important;margin-bottom:18px!important;flex-wrap:wrap!important}',
            '.ir-ov-list-delete{background:rgba(200,30,30,.12)!important;border:1px solid rgba(200,30,30,.4)!important;color:rgba(255,140,140,.9)!important;border-radius:6px!important;padding:6px 14px!important;font-size:.78em!important;font-weight:600!important;line-height:1.2!important;cursor:pointer!important;margin-left:auto!important;display:inline-flex!important;align-items:center!important;gap:6px!important;transition:all .15s!important}',
            '.ir-ov-list-delete:hover{background:rgba(200,30,30,.25)!important;border-color:#cc2020!important;color:#ff8080!important}',
            '.ir-ov-list-title{font-size:1.5em!important;font-weight:900!important;color:#fff!important;margin-bottom:4px!important;word-wrap:break-word!important;overflow-wrap:break-word!important}',
            '.ir-ov-list-byline{color:rgba(255,255,255,.45)!important;font-size:.85em!important;margin-bottom:14px!important;word-wrap:break-word!important}',
            // Delete button on list cards in the index
            '.ir-ov-list-card{position:relative!important}',
            '.ir-ov-list-card-actions{position:absolute!important;top:10px!important;right:10px!important;opacity:0!important;transition:opacity .15s!important}',
            '.ir-ov-list-card:hover .ir-ov-list-card-actions{opacity:1!important}',
            '.ir-ov-list-card-del{background:rgba(0,0,0,.85)!important;border:1px solid rgba(200,30,30,.5)!important;color:rgba(255,100,100,.9)!important;width:28px!important;height:28px!important;border-radius:6px!important;font-size:.85em!important;cursor:pointer!important;display:flex!important;align-items:center!important;justify-content:center!important;padding:0!important;line-height:1!important;backdrop-filter:blur(4px)!important;font-weight:700!important}',
            '.ir-ov-list-card-del:hover{background:rgba(60,0,0,.95)!important;border-color:#cc2020!important;color:#ff5068!important}',
            // v1.2.0 — view selector + search input + favorites row
            '.ir-ov-search{background:#141414!important;border:1px solid rgba(255,255,255,.14)!important;color:#fff!important;border-radius:8px!important;padding:8px 14px!important;font-size:.82em!important;min-width:200px!important;outline:none!important;transition:border-color .15s!important}',
            '.ir-ov-search:focus{border-color:#cc2020!important}',
            '.ir-ov-search::placeholder{color:rgba(255,255,255,.35)!important}',
            '.ir-ov-views{display:flex!important;gap:8px!important;padding:12px 0 6px!important;flex-wrap:wrap!important;border-bottom:1px solid rgba(255,255,255,.06)!important}',
            '.ir-ov-view{background:transparent!important;border:none!important;color:rgba(255,255,255,.5)!important;font-size:.82em!important;font-weight:700!important;padding:8px 14px!important;cursor:pointer!important;letter-spacing:.03em!important;text-transform:uppercase!important;border-bottom:2px solid transparent!important;transition:all .15s!important}',
            '.ir-ov-view:hover{color:#fff!important}',
            '.ir-ov-view.ir-ov-view-active{color:#fff!important;border-bottom-color:#cc2020!important}',
            // Top 4 favorites row (only shows in Films view)
            '.ir-ov-favs{padding:20px 0 16px!important;margin-bottom:16px!important;border-bottom:1px solid rgba(255,255,255,.08)!important;display:flex!important;flex-direction:column!important;gap:18px!important}',
            '.ir-ov-favs.ir-ov-favs-hidden{display:none!important}',
            '.ir-ov-favs-section{display:flex!important;flex-direction:column!important;gap:10px!important}',
            '.ir-ov-favs-title{font-size:.78em!important;text-transform:uppercase!important;letter-spacing:.1em!important;color:#f4c430!important;font-weight:800!important}',
            '.ir-ov-favs-grid{display:grid!important;grid-template-columns:repeat(4,minmax(140px,1fr))!important;gap:16px!important;max-width:720px!important}',
            '.ir-ov-favs-grid .ir-ov-card{aspect-ratio:2/3!important}',
            '.ir-ov-favs-grid .ir-ov-fav-empty{border:2px dashed rgba(244,196,48,.25)!important;border-radius:10px!important;display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;gap:6px!important;color:rgba(244,196,48,.5)!important;aspect-ratio:2/3!important;background:rgba(244,196,48,.04)!important;transition:all .15s!important}',
            '.ir-ov-favs-grid .ir-ov-fav-empty:hover{border-color:#f4c430!important;background:rgba(244,196,48,.08)!important}',
            '.ir-ov-fav-empty-num{font-size:.82em!important;font-weight:800!important;letter-spacing:.06em!important;color:rgba(244,196,48,.65)!important}',
            '.ir-ov-fav-empty-plus{font-size:2.4em!important;line-height:1!important;color:rgba(244,196,48,.45)!important;font-weight:300!important}',
            '.ir-ov-fav-empty-hint{font-size:.68em!important;text-transform:uppercase!important;letter-spacing:.08em!important;color:rgba(255,255,255,.3)!important;font-weight:700!important}',
            // Tab bar — boxed pill buttons
            '.ir-ov-tabs{display:flex!important;gap:10px!important;padding:14px 0!important;flex-shrink:0!important}',
            '.ir-ov-tab{background:#161616!important;border:1px solid rgba(255,255,255,.1)!important;border-radius:8px!important;color:rgba(255,255,255,.45)!important;font-size:.78em!important;font-weight:700!important;padding:9px 22px!important;cursor:pointer!important;transition:all .15s!important;white-space:nowrap!important;letter-spacing:.05em!important;text-transform:uppercase!important}',
            '.ir-ov-tab:hover{border-color:rgba(200,30,30,.5)!important;color:rgba(255,255,255,.8)!important;background:#1e1010!important}',
            '.ir-ov-tab.ir-ov-tab-active{background:#cc2020!important;border-color:#cc2020!important;color:#fff!important;box-shadow:0 0 16px rgba(200,30,30,.4)!important}',
            // Scroll area
            '.ir-ov-inner{display:flex!important;flex-direction:column!important;flex:1!important;overflow:hidden!important;padding:16px 24px!important}',
            '.ir-ov-body{flex:1!important;overflow-y:auto!important;scrollbar-width:thin!important;scrollbar-color:rgba(200,30,30,.3) transparent!important}',
            '.ir-ov-loading{text-align:center!important;color:rgba(255,255,255,.3)!important;padding:80px 0!important;font-size:.9em!important;letter-spacing:.06em!important;text-transform:uppercase!important}',
            '.ir-ov-empty{text-align:center!important;color:rgba(255,255,255,.25)!important;padding:80px 0!important;font-size:.9em!important;letter-spacing:.04em!important}',
            // The 10px/12px here is headroom for .ir-ov-card:hover (lifts 6px,
            // scales 1.03) inside .ir-ov-body, which clips on both axes. It is
            // taken back off .ir-ov-inner's padding so the grid lands in the
            // same place it always did. [#29]
            '.ir-ov-grid{display:grid!important;grid-template-columns:repeat(auto-fill,minmax(165px,1fr))!important;gap:20px!important;padding:16px 12px 48px!important}',
            // Card — full-poster with gradient + info overlay
            '.ir-ov-card{position:relative!important;border-radius:10px!important;overflow:hidden!important;cursor:pointer!important;transition:transform .2s cubic-bezier(.34,1.56,.64,1),box-shadow .2s!important;box-shadow:0 4px 16px rgba(0,0,0,.6)!important;aspect-ratio:2/3!important;background:#141414!important;border:1px solid rgba(255,255,255,.06)!important}',
            '.ir-ov-card:hover{transform:translateY(-6px) scale(1.03)!important;box-shadow:0 16px 40px rgba(0,0,0,.8),0 0 0 1px rgba(200,30,30,.4)!important}',
            '.ir-ov-card:hover .ir-ov-card-overlay{opacity:1!important}',
            '.ir-ov-poster{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:cover!important;display:block!important}',
            '.ir-ov-poster-ph{position:absolute!important;inset:0!important;display:flex!important;align-items:center!important;justify-content:center!important;color:rgba(255,255,255,.08)!important;font-size:3.5em!important}',
            '.ir-ov-card-gradient{position:absolute!important;inset:0!important;background:linear-gradient(to top,rgba(0,0,0,.96) 0%,rgba(0,0,0,.4) 45%,rgba(0,0,0,.0) 100%)!important;pointer-events:none!important}',
            '.ir-ov-card-overlay{position:absolute!important;inset:0!important;background:rgba(0,0,0,.45)!important;display:flex!important;align-items:center!important;justify-content:center!important;opacity:0!important;transition:opacity .18s!important}',
            '.ir-ov-card-play{width:46px!important;height:46px!important;border-radius:50%!important;background:#cc2020!important;display:flex!important;align-items:center!important;justify-content:center!important;color:#fff!important;font-size:1em!important;box-shadow:0 0 20px rgba(200,30,30,.6)!important}',
            '.ir-ov-card-info{position:absolute!important;bottom:0!important;left:0!important;right:0!important;padding:12px 10px 10px!important;z-index:1!important}',
            '.ir-ov-card-stars-badge{display:inline-flex!important;align-items:center!important;gap:3px!important;background:rgba(0,0,0,.82)!important;border:1px solid rgba(244,196,48,.55)!important;border-radius:5px!important;padding:3px 9px!important;font-size:.75em!important;font-weight:800!important;color:#f4c430!important;margin-bottom:6px!important;letter-spacing:.03em!important;backdrop-filter:blur(4px)!important}',
            // ── Star tier colors — five distinct visual classes ─────────
            // 5★ (4.5+) → bright gold + soft glow
            '.ir-ov-card-stars-badge.ir-tier-5{border-color:#ffd700!important;color:#ffe47a!important;background:rgba(80,55,0,.85)!important;box-shadow:0 0 14px rgba(255,215,0,.45)!important}',
            // 4★ (4-4.4) → solid gold
            '.ir-ov-card-stars-badge.ir-tier-4{border-color:#f4c430!important;color:#f4c430!important;background:rgba(60,40,0,.85)!important}',
            // 3★ (3-3.9) → silver-blue
            '.ir-ov-card-stars-badge.ir-tier-3{border-color:#9fb3c8!important;color:#cfdce8!important;background:rgba(20,30,40,.85)!important}',
            // 2★ (2-2.9) → bronze
            '.ir-ov-card-stars-badge.ir-tier-2{border-color:#cd8c52!important;color:#e0a878!important;background:rgba(40,25,10,.85)!important}',
            // <2★ → muted red
            '.ir-ov-card-stars-badge.ir-tier-1{border-color:#a23838!important;color:#ff8888!important;background:rgba(40,10,10,.85)!important}',
            // ── Hover action buttons on grid cards ──────────────────────
            '.ir-ov-card-actions{position:absolute!important;top:8px!important;right:8px!important;display:flex!important;gap:5px!important;opacity:0!important;transform:translateY(-4px)!important;transition:all .15s!important;z-index:3!important}',
            '.ir-ov-card:hover .ir-ov-card-actions{opacity:1!important;transform:translateY(0)!important}',
            '.ir-ov-card-act{background:rgba(0,0,0,.85)!important;border:1px solid rgba(255,255,255,.3)!important;color:rgba(255,255,255,.85)!important;width:28px!important;height:28px!important;border-radius:6px!important;font-size:.85em!important;cursor:pointer!important;display:flex!important;align-items:center!important;justify-content:center!important;padding:0!important;line-height:1!important;backdrop-filter:blur(4px)!important;transition:all .12s!important;font-weight:700!important}',
            '.ir-ov-card-act:hover{background:rgba(0,0,0,.95)!important;border-color:#fff!important;color:#fff!important;transform:scale(1.1)!important}',
            '.ir-ov-card-act-fav:hover{border-color:#f4c430!important;color:#f4c430!important;background:rgba(60,40,0,.9)!important}',
            '.ir-ov-card-act-list:hover{border-color:#60a5fa!important;color:#60a5fa!important;background:rgba(0,30,60,.9)!important}',
            '.ir-ov-card-act-x:hover{border-color:#ff5068!important;color:#ff5068!important;background:rgba(60,0,0,.9)!important}',
            '.ir-ov-card-act-unwl:hover,.ir-ov-card-act-unlike:hover,.ir-ov-card-act-unlist:hover{border-color:#ff5068!important;color:#ff5068!important;background:rgba(60,0,0,.9)!important}',
            '.ir-ov-card-name{font-weight:700!important;font-size:.8em!important;color:#fff!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;line-height:1.3!important;text-shadow:0 1px 8px rgba(0,0,0,1),0 0 20px rgba(0,0,0,.9)!important}',
            '.ir-ov-card-meta{font-size:.68em!important;color:rgba(255,255,255,.7)!important;margin-top:3px!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;text-shadow:0 1px 4px rgba(0,0,0,1)!important}',
            '.ir-ov-card-rev{font-size:.67em!important;color:rgba(255,255,255,.38)!important;margin-top:3px!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;font-style:italic!important}',
            // ── Letterboxd sync view (inside the main panel) ───────────────
            // Inline "⚙ Letterboxd sync" footer button — appears at the bottom
            // of both the item view and the recent view, so every panel state
            // has an obvious entry point into Letterboxd sync without fighting
            // the "View all →" button or the main rating controls.
            '#ir-stale-bar{position:fixed!important;left:50%!important;bottom:18px!important;transform:translateX(-50%)!important;z-index:2147483645!important;display:flex!important;align-items:center!important;gap:10px!important;background:#1b1b1b!important;border:1px solid rgba(244,196,48,.45)!important;border-radius:10px!important;padding:10px 12px!important;box-shadow:0 8px 28px rgba(0,0,0,.75)!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif!important;font-size:.82em!important;color:#fff!important;max-width:92vw!important}',
            '#ir-stale-bar .ir-stale-msg{flex:1!important;line-height:1.4!important}',
            '#ir-stale-bar .ir-stale-reload{background:#f4c430!important;color:#161616!important;border:none!important;border-radius:6px!important;padding:6px 12px!important;font-weight:700!important;cursor:pointer!important;white-space:nowrap!important}',
            '#ir-stale-bar .ir-stale-x{background:none!important;border:none!important;color:rgba(255,255,255,.5)!important;cursor:pointer!important;font-size:1em!important;padding:2px 4px!important}',
            '#ir-stale-bar .ir-stale-x:hover{color:#fff!important}',
            '.ir-hdr-link{color:#f4c430!important;background:none!important;border:none!important;cursor:pointer!important;padding:0 8px!important;font-size:1.25em!important;line-height:1!important;display:inline-flex!important;align-items:center!important;opacity:.9!important}',
            '.ir-hdr-link:hover{opacity:1!important;transform:scale(1.1)!important}',
            // As a toolbar nav link it inherits the theme's button styling from
            // the sibling it was cloned from; only the star gets our colour.
            '.ir-hdr-navlink{color:#f4c430!important;transform:none!important;opacity:1!important;font-size:inherit!important;padding:6px 8px!important;white-space:nowrap!important;text-decoration:none!important}',
            '.ir-lang-btn{display:block!important;width:100%!important;margin:8px 0 0!important;background:none!important;border:none!important;color:rgba(255,255,255,.45)!important;cursor:pointer!important;padding:6px 8px!important;font-size:.8em!important;text-align:center!important;border-radius:6px!important;transition:background .15s,color .15s!important}',
            '.ir-lang-btn:hover{background:rgba(255,255,255,.06)!important;color:rgba(255,255,255,.8)!important}',
            '.ir-myr-open-btn{width:100%!important;margin-top:8px!important;background:rgba(244,196,48,.10)!important;border:1px solid rgba(244,196,48,.30)!important;color:#f4c430!important;border-radius:8px!important;padding:8px!important;font-size:.82em!important;font-weight:600!important;cursor:pointer!important;transition:background .15s,border-color .15s!important}',
            '.ir-myr-open-btn:hover{background:rgba(244,196,48,.18)!important;border-color:rgba(244,196,48,.55)!important}',
            '.ir-lb-open-btn{display:block!important;width:100%!important;margin-top:10px!important;background:none!important;border:1px dashed rgba(244,196,48,.28)!important;color:rgba(244,196,48,.75)!important;border-radius:6px!important;padding:6px 10px!important;font-size:.76em!important;font-weight:600!important;cursor:pointer!important;text-align:center!important;letter-spacing:.02em!important;transition:all .15s!important}',
            '.ir-lb-open-btn:hover{background:rgba(244,196,48,.08)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-lb-view{color:#fff!important}',
            '.ir-lb-warn{background:rgba(244,196,48,.10)!important;border:1px solid rgba(244,196,48,.35)!important;border-radius:6px!important;padding:8px 10px!important;font-size:.78em!important;line-height:1.5!important;color:#f0d68a!important;margin:8px 0!important}',
            '.ir-lb-push-toggle-row{margin-top:10px!important}',
            '.ir-lb-push input[type=password],.ir-lb-push input[type=text]{width:100%!important;background:rgba(255,255,255,.06)!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:6px!important;color:#fff!important;padding:6px 8px!important;font-size:.8em!important;margin-top:5px!important;outline:none!important}',
            '.ir-lb-adv{margin:8px 0!important;font-size:.78em!important}',
            '.ir-lb-adv summary{cursor:pointer!important;color:#f4c430!important;padding:3px 0!important}',
            // [#24] Numbered steps for the Cloudflare cookie walkthrough. Uses
            // the same muted hint colour as the surrounding text so the list
            // reads as instructions rather than as a second UI.
            '.ir-lb-cf-details{margin:6px 0 4px!important}',
            '.ir-lb-cf-details>summary{cursor:pointer!important;font-size:.72em!important;color:rgba(255,255,255,.5)!important;padding:3px 0!important;list-style:revert!important}',
            '.ir-lb-cf-details>summary:hover{color:rgba(255,255,255,.75)!important}',
            '.ir-lb-steps{margin:6px 0 10px!important;padding-left:20px!important;font-size:.72em!important;color:rgba(255,255,255,.55)!important;line-height:1.65!important}',
            '.ir-lb-steps li{margin-bottom:4px!important}',
            '.ir-lb-steps code{background:rgba(255,255,255,.09)!important;border-radius:3px!important;padding:1px 4px!important;font-size:.95em!important;color:#f4c430!important}',
            '.ir-lb-push-status{font-size:.78em!important;line-height:1.5!important;margin-top:8px!important;min-height:1.2em!important}',
            '.ir-lb-header{display:flex!important;align-items:center!important;gap:10px!important;margin-bottom:14px!important;padding-bottom:10px!important;border-bottom:1px solid rgba(255,255,255,.1)!important}',
            '.ir-lb-back{background:none!important;border:none!important;color:rgba(255,255,255,.6)!important;font-size:1.2em!important;cursor:pointer!important;padding:0 4px!important;border-radius:4px!important;transition:color .15s!important}',
            '.ir-lb-back:hover{color:#fff!important}',
            '.ir-lb-title{font-size:.95em!important;font-weight:700!important;color:#fff!important;flex:1!important}',
            '.ir-lb-row{margin-bottom:10px!important}',
            '.ir-lb-label{display:block!important;font-size:.72em!important;color:rgba(255,255,255,.55)!important;text-transform:uppercase!important;letter-spacing:.05em!important;margin-bottom:4px!important;font-weight:600!important}',
            '.ir-lb-user{width:100%!important;background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:6px!important;color:#fff!important;font-size:.85em!important;padding:7px 10px!important;outline:none!important;transition:border-color .2s!important}',
            '.ir-lb-user:focus{border-color:rgba(244,196,48,.55)!important}',
            '.ir-lb-user::placeholder{color:rgba(255,255,255,.28)!important}',
            '.ir-lb-check{display:flex!important;align-items:center!important;gap:8px!important;cursor:pointer!important;font-size:.82em!important;color:rgba(255,255,255,.8)!important}',
            '.ir-lb-check input,.ir-lb-view input[type=checkbox]{accent-color:#f4c430!important;width:15px!important;height:15px!important;appearance:checkbox!important;-webkit-appearance:checkbox!important;-moz-appearance:checkbox!important;opacity:1!important;visibility:visible!important;display:inline-block!important;position:static!important;pointer-events:auto!important;clip:auto!important;overflow:visible!important;margin:0!important;padding:0!important;flex:0 0 auto!important;min-width:15px!important;min-height:15px!important;max-width:15px!important;max-height:15px!important;background:transparent!important;border:2px solid rgba(255,255,255,.4)!important;border-radius:3px!important;cursor:pointer!important}',
            '.ir-lb-check input:checked{background:#f4c430!important;border-color:#f4c430!important}',
            '.ir-lb-btn-row{display:flex!important;gap:8px!important;margin-top:12px!important;flex-wrap:wrap!important}',
            '.ir-lb-save,.ir-lb-sync{background:#f4c430!important;color:#000!important;border:none!important;border-radius:6px!important;padding:6px 14px!important;font-size:.8em!important;font-weight:700!important;cursor:pointer!important;transition:transform .1s,background .15s!important}',
            '.ir-lb-save:hover,.ir-lb-sync:hover{background:#ffd84d!important;transform:scale(1.04)!important}',
            '.ir-lb-sync{background:rgba(200,30,30,.9)!important;color:#fff!important}',
            '.ir-lb-sync:hover{background:#d42828!important}',
            '.ir-lb-fullsync{background:rgba(255,255,255,.08)!important;color:#fff!important;border:1px solid rgba(244,196,48,.55)!important;border-radius:6px!important;padding:6px 12px!important;font-weight:700!important;cursor:pointer!important;font-size:.8em!important;margin-top:6px!important}',
            '.ir-lb-fullsync:hover{background:rgba(244,196,48,.18)!important}',
            '.ir-lb-fullsync:disabled{opacity:.55!important;cursor:default!important}',
            '.ir-lb-sep{height:1px!important;background:rgba(255,255,255,.1)!important;margin:14px 0 12px!important}',
            '.ir-lb-csv-title{font-size:.78em!important;font-weight:700!important;color:rgba(255,255,255,.85)!important;margin-bottom:4px!important}',
            '.ir-lb-csv-hint{font-size:.72em!important;color:rgba(255,255,255,.45)!important;line-height:1.5!important;margin-bottom:8px!important}',
            '.ir-lb-csv-hint code{background:rgba(255,255,255,.08)!important;padding:1px 5px!important;border-radius:3px!important;font-family:monospace!important;color:#f4c430!important}',
            '.ir-lb-upload{display:inline-block!important;cursor:pointer!important;background:rgba(255,255,255,.06)!important;border:1px dashed rgba(255,255,255,.25)!important;border-radius:6px!important;padding:7px 14px!important;font-size:.78em!important;color:rgba(255,255,255,.75)!important;transition:all .15s!important}',
            '.ir-lb-upload:hover{background:rgba(244,196,48,.08)!important;border-color:#f4c430!important;color:#fff!important}',
            '.ir-lb-upload input{display:none!important}',
            '.ir-lb-status{font-size:.76em!important;color:rgba(255,255,255,.6)!important;margin-top:10px!important;line-height:1.5!important;min-height:1em!important}',
            '.ir-lb-status.ir-lb-ok{color:#52b54b!important}',
            '.ir-lb-status.ir-lb-err{color:#ff7070!important}',
            // ── Reviews feed view ────────────────────────────────────────
            '.ir-ov-reviews-feed{display:flex!important;flex-direction:column!important;gap:14px!important;padding-bottom:48px!important;max-width:820px!important}',
            '.ir-ov-review{display:flex!important;gap:16px!important;background:#141414!important;border:1px solid rgba(255,255,255,.07)!important;border-radius:12px!important;padding:16px!important;cursor:pointer!important;transition:all .15s!important}',
            '.ir-ov-review:hover{border-color:rgba(200,30,30,.4)!important;background:#1a1010!important;transform:translateX(3px)!important}',
            '.ir-ov-review-poster{width:80px!important;height:120px!important;border-radius:7px!important;object-fit:cover!important;background:#0a0a0a!important;flex-shrink:0!important}',
            '.ir-ov-review-body{flex:1!important;min-width:0!important;display:flex!important;flex-direction:column!important;gap:6px!important}',
            '.ir-ov-review-head{display:flex!important;align-items:baseline!important;gap:10px!important;flex-wrap:wrap!important}',
            '.ir-ov-review-title{font-weight:800!important;font-size:1.05em!important;color:#fff!important}',
            '.ir-ov-review-year{color:rgba(255,255,255,.45)!important;font-size:.82em!important}',
            '.ir-ov-review-meta{font-size:.78em!important;color:rgba(255,255,255,.55)!important;display:flex!important;align-items:center!important;gap:8px!important;flex-wrap:wrap!important}',
            '.ir-ov-review-user{color:#f4c430!important;font-weight:700!important}',
            '.ir-ov-review-date{color:rgba(255,255,255,.4)!important}',
            '.ir-ov-review-text{color:rgba(255,255,255,.85)!important;font-size:.88em!important;line-height:1.55!important;font-style:italic!important;border-left:3px solid rgba(244,196,48,.3)!important;padding-left:12px!important;margin-top:4px!important}',
            // ── Add-to-list modal ────────────────────────────────────────
            '.ir-modal-backdrop{position:fixed!important;inset:0!important;background:rgba(0,0,0,.78)!important;backdrop-filter:blur(4px)!important;z-index:2147483647!important;display:flex!important;align-items:center!important;justify-content:center!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif!important;animation:irFadeIn .15s ease-out!important}',
            '@keyframes irFadeIn{from{opacity:0}to{opacity:1}}',
            '.ir-modal{background:#161616!important;border:1px solid rgba(200,30,30,.3)!important;border-radius:14px!important;width:100%!important;max-width:480px!important;max-height:80vh!important;overflow:hidden!important;display:flex!important;flex-direction:column!important;box-shadow:0 20px 60px rgba(0,0,0,.85)!important;color:#fff!important}',
            '.ir-modal-head{display:flex!important;align-items:center!important;justify-content:space-between!important;padding:18px 22px!important;border-bottom:1px solid rgba(255,255,255,.08)!important;flex-shrink:0!important}',
            '.ir-modal-title{font-size:1.1em!important;font-weight:800!important;color:#fff!important;margin:0!important;letter-spacing:.02em!important}',
            '.ir-modal-close{background:transparent!important;border:none!important;color:rgba(255,255,255,.5)!important;font-size:1.2em!important;cursor:pointer!important;padding:4px 10px!important;border-radius:6px!important;transition:all .12s!important}',
            '.ir-modal-close:hover{background:rgba(255,255,255,.08)!important;color:#fff!important}',
            '.ir-modal-body{padding:18px 22px!important;overflow-y:auto!important;flex:1!important;display:flex!important;flex-direction:column!important;gap:14px!important}',
            '.ir-modal-listrows{display:flex!important;flex-direction:column!important;gap:8px!important;max-height:320px!important;overflow-y:auto!important}',
            '.ir-modal-listrow{display:block!important;text-align:left!important;background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.1)!important;color:#fff!important;border-radius:8px!important;padding:12px 14px!important;cursor:pointer!important;transition:all .12s!important;width:100%!important}',
            '.ir-modal-listrow:hover{background:rgba(200,30,30,.18)!important;border-color:#cc2020!important;transform:translateX(3px)!important}',
            '.ir-modal-listrow-name{font-weight:700!important;font-size:.95em!important;color:#fff!important;margin-bottom:3px!important}',
            '.ir-modal-listrow-meta{font-size:.75em!important;color:rgba(255,255,255,.5)!important}',
            '.ir-modal-empty{color:rgba(255,255,255,.4)!important;font-size:.85em!important;text-align:center!important;padding:20px 0!important}',
            '.ir-modal-divider{font-size:.72em!important;text-transform:uppercase!important;letter-spacing:.1em!important;color:rgba(255,255,255,.35)!important;text-align:center!important;font-weight:700!important;border-top:1px solid rgba(255,255,255,.08)!important;padding-top:14px!important}',
            '.ir-modal-newrow{display:flex!important;gap:8px!important}',
            '.ir-modal-name{flex:1!important;background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.14)!important;color:#fff!important;border-radius:8px!important;padding:10px 14px!important;font-size:.88em!important;outline:none!important;transition:border-color .15s!important}',
            '.ir-modal-name:focus{border-color:#cc2020!important}',
            '.ir-modal-name::placeholder{color:rgba(255,255,255,.3)!important}',
            '.ir-modal-create{background:#cc2020!important;border:none!important;color:#fff!important;padding:10px 18px!important;border-radius:8px!important;font-size:.82em!important;font-weight:700!important;cursor:pointer!important;white-space:nowrap!important;transition:background .15s!important}',
            '.ir-modal-create:hover{background:#d42828!important}',
            // Create-list modal extras
            '.ir-modal-label{font-size:.72em!important;text-transform:uppercase!important;letter-spacing:.06em!important;color:rgba(255,255,255,.55)!important;font-weight:700!important;display:block!important}',
            '.ir-modal-desc{width:100%!important;background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.14)!important;color:#fff!important;border-radius:8px!important;padding:10px 14px!important;font-size:.85em!important;outline:none!important;resize:vertical!important;font-family:inherit!important;min-height:60px!important;transition:border-color .15s!important}',
            '.ir-modal-desc:focus{border-color:#cc2020!important}',
            '.ir-modal-desc::placeholder{color:rgba(255,255,255,.3)!important}',
            '.ir-modal-check{display:flex!important;align-items:center!important;gap:8px!important;font-size:.82em!important;color:rgba(255,255,255,.78)!important;cursor:pointer!important;line-height:1.45!important}',
            '.ir-modal-check input{accent-color:#cc2020!important;width:16px!important;height:16px!important;flex-shrink:0!important}',
            '.ir-modal-cancel{background:transparent!important;border:1px solid rgba(255,255,255,.2)!important;color:rgba(255,255,255,.8)!important;padding:10px 18px!important;border-radius:8px!important;font-size:.82em!important;font-weight:600!important;cursor:pointer!important;transition:all .15s!important}',
            '.ir-modal-cancel:hover{background:rgba(255,255,255,.08)!important;border-color:rgba(255,255,255,.4)!important;color:#fff!important}',
            // Flash toast for action confirmations
            '.ir-flash-toast{position:fixed!important;bottom:30px!important;left:50%!important;transform:translateX(-50%) translateY(20px)!important;background:#161616!important;border:1px solid rgba(82,181,75,.5)!important;color:#7fd97a!important;padding:12px 22px!important;border-radius:10px!important;font-size:.85em!important;font-weight:700!important;z-index:2147483647!important;opacity:0!important;transition:all .25s ease-out!important;box-shadow:0 10px 40px rgba(0,0,0,.7)!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif!important}',
            '.ir-flash-toast.ir-flash-toast-show{opacity:1!important;transform:translateX(-50%) translateY(0)!important}',
            // ── Mobile / narrow-viewport responsive overrides ──────────
            // The desktop layout assumes ~1200px+ for the topbar buttons.
            // On phones the header was overlapping itself, the view tabs
            // were stacking weirdly, and the favorites grid had zero room.
            // These media queries fix all of that.
            '@media (max-width: 768px) {' +
                '.ir-ov-topbar{padding:0 16px!important}' +
                '.ir-ov-header{height:auto!important;padding:14px 0!important;gap:8px!important}' +
                '.ir-ov-title{font-size:1em!important;flex:1 1 100%!important;margin-bottom:6px!important}' +
                '.ir-ov-count{order:2!important;flex:0 0 auto!important;font-size:.65em!important;padding:3px 8px!important}' +
                '.ir-ov-sort,.ir-ov-starfilter{flex:1 1 calc(50% - 4px)!important;font-size:.72em!important;padding:7px 10px!important;min-width:0!important}' +
                '.ir-ov-search{flex:1 1 100%!important;font-size:.78em!important;min-width:0!important}' +
                '.ir-ov-export,.ir-ov-lb,.ir-ov-szd,.ir-ov-es,.ir-ov-close{font-size:.7em!important;padding:7px 10px!important}' +
                '.ir-ov-views{padding:8px 0 4px!important;gap:4px!important;overflow-x:auto!important;flex-wrap:nowrap!important;scrollbar-width:none!important;-webkit-overflow-scrolling:touch!important}' +
                '.ir-ov-views::-webkit-scrollbar{display:none!important}' +
                '.ir-ov-view{font-size:.7em!important;padding:7px 10px!important;flex:0 0 auto!important;white-space:nowrap!important}' +
                '.ir-ov-tabs{padding:10px 0!important;gap:6px!important;overflow-x:auto!important;flex-wrap:nowrap!important;scrollbar-width:none!important}' +
                '.ir-ov-tabs::-webkit-scrollbar{display:none!important}' +
                '.ir-ov-tab{font-size:.68em!important;padding:7px 14px!important;flex:0 0 auto!important}' +
                '.ir-ov-inner{padding:4px 4px!important}' +
                '.ir-ov-favs{padding:14px 0 12px!important;gap:14px!important}' +
                '.ir-ov-favs-grid{grid-template-columns:repeat(2,1fr)!important;gap:10px!important}' +
                '.ir-ov-favs-title{font-size:.7em!important}' +
                '.ir-ov-grid{grid-template-columns:repeat(2,1fr)!important;gap:10px!important;padding:14px 12px 48px!important}' +
                '.ir-ov-card-name{font-size:.72em!important}' +
                '.ir-ov-card-meta{font-size:.62em!important}' +
                '.ir-ov-card-stars-badge{font-size:.66em!important;padding:2px 7px!important}' +
                '.ir-ov-lb-panel,.ir-ov-szd-panel{padding:12px 14px!important;margin:0 0 12px!important;box-sizing:border-box!important;max-width:100%!important;overflow:hidden!important}' +
                '.ir-ov-lb-row,.ir-ov-szd-row{gap:6px!important;margin-bottom:8px!important;flex-direction:column!important;align-items:stretch!important;box-sizing:border-box!important;max-width:100%!important}' +
                '.ir-ov-lb-row *,.ir-ov-szd-row *{box-sizing:border-box!important;max-width:100%!important}' +
                '.ir-ov-lb-label,.ir-ov-szd-label{display:block!important;width:100%!important}' +
                '.ir-ov-lb-user,.ir-ov-szd-username{max-width:100%!important;width:100%!important;font-size:.78em!important;box-sizing:border-box!important}' +
                '.ir-ov-lb-check,.ir-ov-szd-check{width:100%!important;font-size:.74em!important}' +
                '.ir-ov-lb-save,.ir-ov-lb-sync,.ir-ov-lb-diag,.ir-ov-lb-clean,.ir-ov-lb-scrapefav,.ir-ov-szd-sync,.ir-ov-szd-save,.ir-ov-szd-now,.ir-ov-szd-verify{font-size:.72em!important;padding:8px 10px!important;flex:1 1 calc(50% - 3px)!important}' +
                '.ir-ov-lb-upload{font-size:.74em!important;padding:8px 12px!important;width:100%!important;text-align:center!important;display:block!important}' +
                '.ir-ov-lb-hint,.ir-ov-szd-hint{font-size:.66em!important}' +
                '.ir-ov-lb-status{font-size:.74em!important}' +
                '.ir-ov-diary-row{padding:10px!important;gap:10px!important}' +
                '.ir-ov-diary-poster{width:50px!important;height:75px!important}' +
                '.ir-ov-diary-title{font-size:.92em!important}' +
                '.ir-ov-diary-meta{font-size:.7em!important;gap:8px!important}' +
                '.ir-ov-diary-review{font-size:.7em!important}' +
                '.ir-ov-review{padding:12px!important;gap:12px!important}' +
                '.ir-ov-review-poster{width:60px!important;height:90px!important}' +
                '.ir-ov-review-title{font-size:.92em!important}' +
                '.ir-ov-review-meta{font-size:.7em!important;gap:6px!important}' +
                '.ir-ov-review-text{font-size:.78em!important;padding-left:10px!important}' +
                '.ir-ov-lists-grid{grid-template-columns:1fr!important}' +
                '.ir-ov-es-panel{padding:12px 14px!important;margin:0 0 12px!important;box-sizing:border-box!important;max-width:100%!important;overflow:hidden!important}' +
                '.ir-ov-es-provider{padding:10px 12px!important}' +
                '.ir-ov-es-controls{gap:6px!important}' +
                '.ir-ov-es-btn{font-size:.72em!important;padding:7px 10px!important}' +
                '.ir-ov-es-yamtrack-form{flex-direction:column!important;align-items:stretch!important}' +
                '.ir-ov-es-yamtrack-input{max-width:100%!important;width:100%!important}' +
                '.ir-modal{max-width:calc(100vw - 24px)!important;max-height:90vh!important;margin:12px!important}' +
                '.ir-modal-head{padding:14px 16px!important}' +
                '.ir-modal-body{padding:14px 16px!important;gap:10px!important}' +
                '.ir-modal-title{font-size:.95em!important}' +
                '.ir-ov-card-actions{opacity:1!important;transform:none!important}' +
                '.ir-ov-card-act{width:30px!important;height:30px!important}' +
            '}' +
            '@media (max-width: 380px) {' +
                '.ir-ov-favs-grid{grid-template-columns:repeat(2,1fr)!important}' +
                '.ir-ov-grid{grid-template-columns:repeat(2,1fr)!important}' +
                '.ir-ov-view{font-size:.65em!important;padding:6px 8px!important}' +
                '.ir-ov-tab{font-size:.64em!important;padding:6px 11px!important}' +
            '}' +
            // Sidebar link
            '#ir-nav-link{display:flex!important;align-items:center!important;gap:12px!important;padding:10px 20px!important;cursor:pointer!important;background:none!important;border:none!important;width:100%!important;color:inherit!important;text-decoration:none!important;transition:background .15s!important;font-size:inherit!important}',
            '#ir-nav-link:hover{background:rgba(255,255,255,.07)!important}',
            '.ir-nav-icon{color:#f4c430!important;font-size:1.2em!important;width:24px!important;text-align:center!important;flex-shrink:0!important}',
            '.ir-nav-text{font-size:.9em!important}',
            // iOS-style toggle switch used in the My preferences modal. The
            // native checkbox is hidden but still owns the state; the track +
            // thumb pseudo-elements give it a visible, tappable affordance
            // that doesn't disappear against the dark modal background.
            '.ir-toggle{position:relative!important;flex-shrink:0!important;width:46px!important;height:26px!important;display:inline-block!important}',
            '.ir-toggle input{position:absolute!important;opacity:0!important;width:0!important;height:0!important;margin:0!important;pointer-events:none!important}',
            '.ir-toggle-track{position:absolute!important;inset:0!important;background:rgba(255,255,255,.18)!important;border-radius:999px!important;transition:background .18s ease!important;display:block!important}',
            '.ir-toggle-thumb{position:absolute!important;top:3px!important;left:3px!important;width:20px!important;height:20px!important;background:#fff!important;border-radius:50%!important;transition:transform .18s ease!important;box-shadow:0 1px 3px rgba(0,0,0,.4)!important;display:block!important}',
            '.ir-toggle input:checked + .ir-toggle-track{background:#f4c430!important}',
            '.ir-toggle input:checked + .ir-toggle-track .ir-toggle-thumb{transform:translateX(20px)!important}',
            '.ir-toggle input:focus + .ir-toggle-track{box-shadow:0 0 0 3px rgba(244,196,48,.4)!important}',
            '.ir-prefs-row:hover .ir-toggle-track{background:rgba(255,255,255,.28)!important}',
            '.ir-prefs-row:hover .ir-toggle input:checked + .ir-toggle-track{background:#ffce4d!important}',
            // Members tab + per-user profile view ----------------------------
            '.ir-mem-grid{display:grid!important;grid-template-columns:repeat(auto-fill,minmax(180px,1fr))!important;gap:14px!important;padding:12px 0 24px!important}',
            '.ir-mem-card{display:flex!important;flex-direction:column!important;align-items:center!important;gap:10px!important;padding:18px 12px!important;background:#161616!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:12px!important;cursor:pointer!important;transition:all .15s!important;color:inherit!important;font:inherit!important;text-align:center!important}',
            '.ir-mem-card:hover{border-color:rgba(244,196,48,.5)!important;transform:translateY(-2px)!important;box-shadow:0 8px 22px rgba(0,0,0,.4)!important}',
            '.ir-mem-avatar{position:relative!important;width:72px!important;height:72px!important;border-radius:50%!important;overflow:hidden!important;background:linear-gradient(135deg,#cc2020,#f4c430)!important;display:flex!important;align-items:center!important;justify-content:center!important;flex-shrink:0!important}',
            '.ir-mem-avatar-img{width:100%!important;height:100%!important;object-fit:cover!important}',
            '.ir-mem-avatar-fallback{font-size:1.6em!important;font-weight:800!important;color:#fff!important;text-shadow:0 1px 2px rgba(0,0,0,.4)!important}',
            '.ir-mem-name{font-size:.95em!important;font-weight:700!important;color:#fff!important;line-height:1.2!important;word-break:break-word!important;max-width:100%!important;overflow:hidden!important;text-overflow:ellipsis!important;display:-webkit-box!important;-webkit-line-clamp:2!important;-webkit-box-orient:vertical!important}',
            '.ir-mem-stats{display:flex!important;flex-direction:column!important;gap:2px!important;align-items:center!important;font-size:.74em!important;color:rgba(255,255,255,.55)!important}',
            '.ir-mem-stats b{color:#f4c430!important;font-weight:700!important}',
            // Profile detail view
            '.ir-mem-profile{padding:8px 0 32px!important}',
            '.ir-mem-prof-head{display:flex!important;align-items:center!important;gap:14px!important;margin-bottom:18px!important}',
            '.ir-mem-back{background:transparent!important;border:1px solid rgba(255,255,255,.18)!important;color:rgba(255,255,255,.8)!important;padding:6px 14px!important;border-radius:6px!important;cursor:pointer!important;font-size:.82em!important;font-weight:600!important;letter-spacing:.02em!important;flex-shrink:0!important;transition:all .12s!important}',
            '.ir-mem-back:hover{background:rgba(244,196,48,.12)!important;border-color:#f4c430!important;color:#f4c430!important}',
            '.ir-mem-prof-avatar{position:relative!important;width:56px!important;height:56px!important;border-radius:50%!important;overflow:hidden!important;background:linear-gradient(135deg,#cc2020,#f4c430)!important;display:flex!important;align-items:center!important;justify-content:center!important;flex-shrink:0!important}',
            '.ir-mem-prof-img{width:100%!important;height:100%!important;object-fit:cover!important}',
            '.ir-mem-prof-fallback{font-size:1.4em!important;font-weight:800!important;color:#fff!important}',
            '.ir-mem-prof-name{font-size:1.6em!important;font-weight:800!important;color:#fff!important;letter-spacing:-.02em!important}',
            '.ir-mem-stats-row{display:flex!important;flex-wrap:wrap!important;gap:18px!important;padding:14px 0!important;border-top:1px solid rgba(255,255,255,.08)!important;border-bottom:1px solid rgba(255,255,255,.08)!important;margin-bottom:22px!important}',
            '.ir-mem-stat-big{font-size:.8em!important;color:rgba(255,255,255,.55)!important;letter-spacing:.04em!important}',
            '.ir-mem-stat-big b{color:#fff!important;font-weight:800!important;font-size:1.4em!important;display:block!important;margin-bottom:1px!important}',
            '.ir-mem-section{margin:24px 0!important}',
            '.ir-mem-section-title{font-size:.78em!important;font-weight:700!important;letter-spacing:.08em!important;text-transform:uppercase!important;color:rgba(255,255,255,.6)!important;margin:0 0 12px!important;padding-bottom:6px!important;border-bottom:1px solid rgba(255,255,255,.08)!important}',
            '.ir-mem-top4{display:grid!important;grid-template-columns:repeat(4,1fr)!important;gap:14px!important}',
            '.ir-mem-poster{position:relative!important;display:block!important;cursor:pointer!important;border-radius:6px!important;overflow:hidden!important;background:#0e0e0e!important;border:1px solid rgba(255,255,255,.06)!important;aspect-ratio:2/3!important;transition:border-color .12s,box-shadow .12s!important}',
            // Hover via border + ring; no transform → no clipping inside the
            // overflow-x:auto strip.
            '.ir-mem-poster:hover{border-color:rgba(244,196,48,.7)!important;box-shadow:0 0 0 2px rgba(244,196,48,.25)!important}',
            '.ir-mem-poster-img{width:100%!important;height:100%!important;object-fit:cover!important;display:block!important}',
            '.ir-mem-poster-empty{display:flex!important;align-items:center!important;justify-content:center!important;width:100%!important;height:100%!important;font-size:1.6em!important;font-weight:800!important;color:rgba(255,255,255,.3)!important}',
            '.ir-mem-poster-blank{cursor:default!important;border:1px dashed rgba(255,255,255,.12)!important;display:flex!important;align-items:center!important;justify-content:center!important;color:rgba(255,255,255,.18)!important;font-size:2em!important;font-weight:300!important}',
            '.ir-mem-poster-blank:hover{transform:none!important;border-color:rgba(255,255,255,.12)!important}',
            '.ir-mem-poster-title{position:absolute!important;left:0!important;right:0!important;bottom:0!important;padding:10px 8px 8px!important;background:linear-gradient(to top,rgba(0,0,0,.85),rgba(0,0,0,0))!important;color:#fff!important;font-size:.75em!important;font-weight:600!important;line-height:1.2!important;display:-webkit-box!important;-webkit-line-clamp:2!important;-webkit-box-orient:vertical!important;overflow:hidden!important}',
            '.ir-mem-strip{display:flex!important;gap:10px!important;overflow-x:auto!important;padding-bottom:8px!important;scrollbar-width:thin!important}',
            '.ir-mem-strip .ir-mem-poster-s{flex:0 0 110px!important;width:110px!important}',
            '.ir-mem-hist{display:flex!important;align-items:flex-end!important;gap:6px!important;height:120px!important;padding:0 4px!important}',
            '.ir-mem-bar{flex:1 1 0!important;display:flex!important;flex-direction:column!important;justify-content:flex-end!important;align-items:center!important;height:100%!important;gap:6px!important;cursor:default!important}',
            '.ir-mem-bar-fill{display:block!important;width:100%!important;background:linear-gradient(180deg,#f4c430,#cc2020)!important;border-radius:4px 4px 0 0!important;min-height:2px!important;transition:filter .15s!important}',
            '.ir-mem-bar:hover .ir-mem-bar-fill{filter:brightness(1.15)!important}',
            '.ir-mem-bar-label{font-size:.66em!important;color:rgba(255,255,255,.5)!important;font-weight:600!important;letter-spacing:.02em!important}',
            '.ir-mem-diary{list-style:none!important;margin:0!important;padding:0!important;display:flex!important;flex-direction:column!important;gap:10px!important}',
            '.ir-mem-diary-row{display:flex!important;align-items:center!important;gap:12px!important;padding:8px!important;border-radius:8px!important;background:rgba(255,255,255,.03)!important;cursor:pointer!important;transition:background .12s!important}',
            '.ir-mem-diary-row:hover{background:rgba(255,255,255,.07)!important}',
            '.ir-mem-poster-xs{flex:0 0 40px!important;width:40px!important;aspect-ratio:2/3!important}',
            '.ir-mem-diary-meta{display:flex!important;flex-direction:column!important;gap:2px!important;min-width:0!important;flex:1!important}',
            '.ir-mem-diary-title{font-size:.92em!important;font-weight:600!important;color:#fff!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            '.ir-mem-diary-sub{font-size:.74em!important;color:rgba(255,255,255,.5)!important}',
            '@media (max-width:600px){.ir-mem-grid{grid-template-columns:repeat(auto-fill,minmax(140px,1fr))!important;gap:10px!important}.ir-mem-prof-name{font-size:1.3em!important}.ir-mem-stat-big b{font-size:1.2em!important}}',
            // ── v1.5.1 additions ─────────────────────────────────────────
            '.ir-mem-card-v2{position:relative!important;display:flex!important;flex-direction:column!important;gap:8px!important;padding:0!important;background:#161616!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:12px!important;overflow:hidden!important;transition:all .15s!important}',
            '.ir-mem-card-v2:hover{border-color:rgba(244,196,48,.5)!important;transform:translateY(-2px)!important;box-shadow:0 8px 22px rgba(0,0,0,.4)!important}',
            '.ir-mem-card-body{display:flex!important;flex-direction:column!important;align-items:center!important;gap:10px!important;padding:18px 12px 12px!important;background:transparent!important;border:none!important;cursor:pointer!important;color:inherit!important;font:inherit!important;text-align:center!important;width:100%!important}',
            '.ir-mem-you{font-size:.78em!important;color:rgba(255,255,255,.4)!important;font-weight:500!important}',
            // Follow button — research-driven: Twitter/X primary follow as a
            // bold dark pill with white text. Following state: outline pill
            // with check. Hover Following → "Unfollow" in red, like X/IG.
            '.ir-mem-follow-btn{margin:0!important;background:#fff!important;color:#0e0e0e!important;border:none!important;padding:9px 22px!important;border-radius:999px!important;font-size:.8em!important;font-weight:800!important;letter-spacing:.01em!important;cursor:pointer!important;transition:all .15s!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:6px!important;min-width:108px!important;line-height:1!important}',
            '.ir-mem-follow-btn:hover{background:#e6e6e6!important;transform:translateY(-1px)!important;box-shadow:0 2px 8px rgba(255,255,255,.12)!important}',
            '.ir-mem-follow-btn:active{transform:translateY(0)!important}',
            '.ir-mem-follow-btn.ir-mem-follow-on{background:transparent!important;color:#fff!important;border:1px solid rgba(255,255,255,.3)!important;padding:8px 22px!important}',
            '.ir-mem-follow-btn.ir-mem-follow-on::before{content:"\\2713  Following"!important;letter-spacing:.01em!important}',
            '.ir-mem-follow-btn.ir-mem-follow-on:hover{background:rgba(204,32,32,.12)!important;color:#ff5a5a!important;border-color:rgba(204,32,32,.5)!important;box-shadow:none!important}',
            '.ir-mem-follow-btn.ir-mem-follow-on:hover::before{content:"Unfollow"!important}',
            '.ir-mem-follow-btn.ir-mem-follow-on .ir-follow-text-following{display:none!important}',
            '.ir-mem-follow-btn:disabled{opacity:.55!important;cursor:wait!important}',
            // Profile head — promote follow button to the right side
            '.ir-mem-prof-head{display:flex!important;align-items:center!important;gap:14px!important;margin-bottom:18px!important;flex-wrap:wrap!important}',
            '.ir-mem-prof-follow{margin-left:auto!important;background:transparent!important;border:1px solid rgba(244,196,48,.5)!important;color:#f4c430!important;padding:8px 18px!important;border-radius:8px!important;font-size:.84em!important;font-weight:700!important;text-transform:uppercase!important;letter-spacing:.05em!important;cursor:pointer!important;transition:all .12s!important;flex-shrink:0!important}',
            '.ir-mem-prof-follow:hover{background:rgba(244,196,48,.15)!important}',
            '.ir-mem-prof-follow.ir-mem-follow-on{background:#f4c430!important;color:#111!important;border-color:#f4c430!important}',
            '.ir-mem-prof-follow.ir-mem-follow-on:hover{background:#ffce4d!important;border-color:#ffce4d!important}',
            '.ir-mem-prof-follow:disabled{opacity:.5!important;cursor:wait!important}',
            // Profile section header (title + optional view-all + topcat tabs)
            '.ir-mem-section-head{display:flex!important;align-items:center!important;justify-content:space-between!important;gap:12px!important;flex-wrap:wrap!important;border-bottom:1px solid rgba(255,255,255,.08)!important;margin:0 0 12px!important;padding-bottom:6px!important}',
            '.ir-mem-section-head .ir-mem-section-title{margin:0!important;padding:0!important;border:none!important}',
            // Top 4 — smaller posters than v1.5.0; medium aspect ratio
            '.ir-mem-poster-m{aspect-ratio:2/3!important}',
            '.ir-mem-top4{display:grid!important;grid-template-columns:repeat(4,1fr)!important;gap:12px!important;max-width:560px!important}',
            '@media (max-width:600px){.ir-mem-top4{max-width:100%!important;gap:8px!important}}',
            '.ir-mem-topcats{display:flex!important;gap:4px!important;flex-wrap:wrap!important}',
            '.ir-mem-topcat{background:transparent!important;border:none!important;color:rgba(255,255,255,.55)!important;font-size:.74em!important;font-weight:700!important;text-transform:uppercase!important;letter-spacing:.05em!important;padding:6px 10px!important;border-radius:6px!important;cursor:pointer!important;transition:all .12s!important}',
            '.ir-mem-topcat:hover{color:#fff!important;background:rgba(255,255,255,.05)!important}',
            '.ir-mem-topcat-on{background:rgba(244,196,48,.15)!important;color:#f4c430!important}',
            '.ir-mem-topcat-n{display:inline-block!important;margin-left:4px!important;background:rgba(255,255,255,.1)!important;color:rgba(255,255,255,.7)!important;font-size:.85em!important;padding:1px 6px!important;border-radius:8px!important;min-width:16px!important}',
            '.ir-mem-topcat-on .ir-mem-topcat-n{background:rgba(244,196,48,.3)!important;color:#f4c430!important}',
            // Histogram restored to v1.5.0 layout — calmer single warm tone
            // (#f4c430 with a soft shadow) and no count overlay; tooltip
            // shows count on hover. Replaces the harsh red→gold gradient.
            '.ir-mem-hist{display:flex!important;align-items:flex-end!important;gap:6px!important;height:120px!important;padding:0 4px!important}',
            '.ir-mem-bar{flex:1 1 0!important;display:flex!important;flex-direction:column!important;justify-content:flex-end!important;align-items:center!important;height:100%!important;gap:6px!important;cursor:default!important}',
            '.ir-mem-bar-fill{display:block!important;width:100%!important;background:#f4c430!important;border-radius:3px 3px 0 0!important;min-height:2px!important;transition:filter .15s!important;box-shadow:inset 0 -1px 0 rgba(0,0,0,.18)!important}',
            '.ir-mem-bar:hover .ir-mem-bar-fill{filter:brightness(1.12)!important}',
            '.ir-mem-bar-label{font-size:.66em!important;color:rgba(255,255,255,.5)!important;font-weight:600!important;letter-spacing:.02em!important}',
            // Stats panel
            '.ir-mem-bigstats{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(160px,1fr))!important;gap:12px!important;margin-bottom:18px!important}',
            '.ir-mem-bigstat{background:rgba(255,255,255,.04)!important;border:1px solid rgba(255,255,255,.06)!important;border-radius:10px!important;padding:14px 16px!important;display:flex!important;flex-direction:column!important;gap:4px!important}',
            '.ir-mem-bigstat-v{font-size:1.5em!important;font-weight:800!important;color:#fff!important;letter-spacing:-.02em!important;line-height:1!important}',
            '.ir-mem-bigstat-l{font-size:.72em!important;color:rgba(255,255,255,.5)!important;text-transform:uppercase!important;letter-spacing:.04em!important}',
            '.ir-mem-statgrid{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))!important;gap:18px!important}',
            '.ir-mem-statcol{background:rgba(255,255,255,.03)!important;border:1px solid rgba(255,255,255,.06)!important;border-radius:10px!important;padding:14px!important}',
            '.ir-mem-statcol-title{margin:0 0 10px!important;font-size:.72em!important;color:rgba(255,255,255,.5)!important;text-transform:uppercase!important;letter-spacing:.05em!important;font-weight:700!important}',
            // Rank lists — taller bars, card backdrop on rows, hover highlight
            '.ir-mem-rank{list-style:none!important;margin:0!important;padding:0!important;display:flex!important;flex-direction:column!important;gap:6px!important}',
            '.ir-mem-rank-row{display:grid!important;grid-template-columns:120px 1fr 36px!important;align-items:center!important;gap:14px!important;font-size:.85em!important;padding:8px 12px!important;background:rgba(255,255,255,.025)!important;border-radius:8px!important;transition:background .12s!important;border:1px solid rgba(255,255,255,.04)!important}',
            '.ir-mem-rank-row:hover{background:rgba(244,196,48,.06)!important;border-color:rgba(244,196,48,.2)!important}',
            '.ir-mem-rank-name{color:#fff!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;font-weight:600!important}',
            '.ir-mem-rank-bar{position:relative!important;height:10px!important;background:rgba(255,255,255,.06)!important;border-radius:5px!important;overflow:hidden!important}',
            '.ir-mem-rank-fill{display:block!important;height:100%!important;background:linear-gradient(90deg,#cc2020,#ff8c1a,#f4c430)!important;border-radius:5px!important;box-shadow:inset 0 1px 0 rgba(255,255,255,.18)!important}',
            '.ir-mem-rank-n{color:#fff!important;font-size:.85em!important;font-weight:800!important;font-variant-numeric:tabular-nums!important;text-align:right!important}',
            '.ir-mem-rank-empty{color:rgba(255,255,255,.3)!important;font-size:.85em!important;padding:6px 0!important}',
            // View-all buttons + bottom CTA row
            '.ir-mem-viewall{background:transparent!important;border:1px solid rgba(244,196,48,.4)!important;color:#f4c430!important;padding:5px 12px!important;border-radius:6px!important;font-size:.74em!important;font-weight:700!important;text-transform:uppercase!important;letter-spacing:.05em!important;cursor:pointer!important;transition:all .12s!important;flex-shrink:0!important}',
            '.ir-mem-viewall:hover{background:rgba(244,196,48,.12)!important}',
            '.ir-mem-cta-row{display:flex!important;gap:10px!important;flex-wrap:wrap!important;margin:18px 0!important}',
            '.ir-mem-cta{flex:1 1 140px!important;background:rgba(255,255,255,.04)!important;border:1px solid rgba(255,255,255,.08)!important;color:#fff!important;padding:14px 18px!important;border-radius:10px!important;font-size:.88em!important;font-weight:600!important;cursor:pointer!important;transition:all .12s!important;text-align:left!important}',
            '.ir-mem-cta:hover{background:rgba(244,196,48,.08)!important;border-color:rgba(244,196,48,.4)!important;color:#f4c430!important}',
            '.ir-mem-cta b{display:block!important;font-size:1.5em!important;line-height:1!important;color:#fff!important;margin-bottom:4px!important;font-weight:800!important}',
            '.ir-mem-cta:hover b{color:#f4c430!important}',
            // Full-grid sub-page (watchlist / liked all-views)
            '.ir-mem-fullgrid{display:grid!important;grid-template-columns:repeat(auto-fill,minmax(140px,1fr))!important;gap:14px!important}',
            '.ir-mem-fullgrid .ir-mem-poster{aspect-ratio:2/3!important}',
            // Followers/Following clickable count + private placeholder
            '.ir-mem-follow-link{cursor:pointer!important;text-decoration:none!important;color:rgba(255,255,255,.55)!important;background:transparent!important}',
            '.ir-mem-follow-link:hover{color:#f4c430!important}',
            '.ir-mem-stat-private{opacity:.5!important;cursor:default!important}',
            // ── v1.5.2 additions ─────────────────────────────────────────
            // Members search header
            '.ir-mem-search-row{position:relative!important;margin:8px 0 14px!important;display:flex!important;align-items:center!important;gap:8px!important}',
            '.ir-mem-search{flex:1!important;background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.1)!important;color:#fff!important;font:inherit!important;padding:10px 14px!important;border-radius:8px!important;font-size:.92em!important;outline:none!important;transition:border-color .12s,background .12s!important}',
            '.ir-mem-search:focus{border-color:rgba(244,196,48,.5)!important;background:rgba(255,255,255,.08)!important}',
            '.ir-mem-search::placeholder{color:rgba(255,255,255,.35)!important}',
            '.ir-mem-search-clear{background:rgba(255,255,255,.06)!important;border:1px solid rgba(255,255,255,.1)!important;color:rgba(255,255,255,.7)!important;border-radius:8px!important;padding:8px 12px!important;cursor:pointer!important;font-size:.9em!important}',
            '.ir-mem-search-clear:hover{color:#f4c430!important;border-color:rgba(244,196,48,.4)!important}',
            // Type filter chips for sub-pages
            '.ir-mem-typefilter{display:flex!important;gap:6px!important;flex-wrap:wrap!important;margin:0 0 14px!important}',
            '.ir-mem-typefilter-btn{background:rgba(255,255,255,.05)!important;border:1px solid rgba(255,255,255,.08)!important;color:rgba(255,255,255,.6)!important;font-size:.74em!important;font-weight:700!important;text-transform:uppercase!important;letter-spacing:.05em!important;padding:6px 12px!important;border-radius:6px!important;cursor:pointer!important;transition:all .12s!important;display:inline-flex!important;align-items:center!important;gap:6px!important}',
            '.ir-mem-typefilter-btn:hover{color:#fff!important;background:rgba(255,255,255,.08)!important}',
            '.ir-mem-typefilter-btn span{background:rgba(255,255,255,.1)!important;color:rgba(255,255,255,.6)!important;font-size:.85em!important;font-weight:600!important;padding:1px 6px!important;border-radius:6px!important;min-width:18px!important;text-align:center!important}',
            '.ir-mem-typefilter-on{background:rgba(244,196,48,.15)!important;color:#f4c430!important;border-color:rgba(244,196,48,.4)!important}',
            '.ir-mem-typefilter-on span{background:rgba(244,196,48,.3)!important;color:#f4c430!important}',
            // Stats panel — v1.5.2 redesign
            '.ir-mem-stats-section .ir-mem-section-title{margin-bottom:14px!important}',
            '.ir-mem-stats-loading{padding:24px 12px!important;color:rgba(255,255,255,.45)!important;font-size:.88em!important;text-align:center!important;background:rgba(255,255,255,.02)!important;border-radius:10px!important;border:1px dashed rgba(255,255,255,.06)!important}',
            '.ir-mem-stats-empty{padding:18px 12px!important;color:rgba(255,255,255,.45)!important;font-size:.88em!important;text-align:center!important}',
            '.ir-mem-bigstat-sub{font-size:.66em!important;color:rgba(255,255,255,.4)!important;margin-top:2px!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;display:block!important}',
            // Activity timeline (svg)
            '.ir-mem-timeline-wrap{margin:18px 0 22px!important;background:rgba(255,255,255,.02)!important;border:1px solid rgba(255,255,255,.05)!important;border-radius:10px!important;padding:12px 14px!important}',
            '.ir-mem-timeline-wrap .ir-mem-statcol-title{margin-bottom:10px!important}',
            '.ir-mem-timeline{display:block!important;width:100%!important;height:120px!important;overflow:visible!important}',
            // Hide the old poster-title overlay (no longer rendered, kept for safety)
            '.ir-mem-poster-title{display:none!important}',
            // ── v1.5.3 additions ──────────────────────────────────────────
            // Histogram — Letterboxd-faithful: bars touch (no gap), each
            // bar stretches to fill its column. Solid gold-orange gradient.
            // Hover popover with bold count + star value.
            '.ir-mem-hist{display:flex!important;align-items:flex-end!important;gap:0!important;height:180px!important;padding:24px 0 8px!important;position:relative!important;overflow:visible!important}',
            '.ir-mem-bar{position:relative!important;flex:1 1 0!important;display:flex!important;flex-direction:column!important;justify-content:flex-end!important;align-items:stretch!important;height:100%!important;gap:8px!important;background:transparent!important;border:none!important;cursor:pointer!important;color:inherit!important;font:inherit!important;padding:0!important;transition:transform .1s!important;overflow:visible!important}',
            '.ir-mem-bar:not([disabled]):hover{transform:translateY(-2px)!important}',
            '.ir-mem-bar:not([disabled]):hover .ir-mem-bar-fill{filter:brightness(1.15)!important}',
            '.ir-mem-bar:not([disabled]):hover .ir-mem-bar-pop{opacity:1!important;transform:translateX(-50%) translateY(0)!important}',
            '.ir-mem-bar[disabled]{cursor:default!important}',
            // Stretched, touching bars. Subtle 1px dark separator via inset
            // shadow keeps each column distinguishable without leaving a gap.
            '.ir-mem-bar-fill{display:block!important;width:100%!important;background:linear-gradient(180deg,#ffce4d 0%,#f4c430 50%,#d49d20 100%)!important;border-radius:3px 3px 0 0!important;min-height:2px!important;transition:filter .12s!important;align-self:stretch!important;box-shadow:inset -1px 0 0 rgba(0,0,0,.3),inset 0 -2px 0 rgba(0,0,0,.18)!important}',
            '.ir-mem-bar:last-child .ir-mem-bar-fill{box-shadow:inset 0 -2px 0 rgba(0,0,0,.18)!important}',
            '.ir-mem-bar:not([disabled]) .ir-mem-bar-fill{min-height:4px!important}',
            '.ir-mem-bar-empty .ir-mem-bar-fill{background:rgba(255,255,255,.06)!important}',
            '.ir-mem-bar-label{font-size:.74em!important;color:rgba(255,255,255,.55)!important;font-weight:600!important;letter-spacing:0!important;font-variant-numeric:tabular-nums!important;text-align:center!important}',
            '.ir-mem-bar-pop{position:absolute!important;left:50%!important;bottom:calc(100% + 6px)!important;transform:translateX(-50%) translateY(4px)!important;background:#1f1f23!important;color:#fff!important;font-size:.78em!important;font-weight:700!important;padding:6px 11px!important;border-radius:6px!important;white-space:nowrap!important;opacity:0!important;transition:opacity .12s,transform .12s!important;pointer-events:none!important;border:1px solid rgba(244,196,48,.35)!important;font-variant-numeric:tabular-nums!important;box-shadow:0 4px 14px rgba(0,0,0,.5)!important;z-index:10!important}',
            '.ir-mem-bar-pop b{color:#f4c430!important;font-weight:800!important}',
            '.ir-mem-bar-pop::after{content:""!important;position:absolute!important;top:100%!important;left:50%!important;transform:translateX(-50%)!important;width:0!important;height:0!important;border:5px solid transparent!important;border-top-color:#1f1f23!important;margin-top:-1px!important}',
            // Members cards v3 — horizontal layout
            '.ir-mem-grid-v3{grid-template-columns:repeat(auto-fill,minmax(260px,1fr))!important}',
            '.ir-mem-card-v3{position:relative!important;display:flex!important;flex-direction:column!important;background:#161616!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:10px!important;overflow:hidden!important;transition:all .12s!important}',
            '.ir-mem-card-v3:hover{border-color:rgba(244,196,48,.4)!important;background:#1a1a1a!important}',
            '.ir-mem-card-v3 .ir-mem-card-body{display:grid!important;grid-template-columns:auto 1fr!important;gap:14px!important;align-items:center!important;padding:14px 14px 12px!important;text-align:left!important;background:transparent!important;border:none!important;cursor:pointer!important;color:inherit!important;font:inherit!important}',
            '.ir-mem-card-v3 .ir-mem-avatar{width:54px!important;height:54px!important}',
            '.ir-mem-card-meta{display:flex!important;flex-direction:column!important;gap:3px!important;min-width:0!important}',
            '.ir-mem-card-v3 .ir-mem-name{font-size:.95em!important;font-weight:700!important;color:#fff!important;line-height:1.15!important;display:block!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            '.ir-mem-card-v3 .ir-mem-you{font-size:.72em!important;color:rgba(244,196,48,.85)!important;font-weight:600!important;text-transform:uppercase!important;letter-spacing:.05em!important;background:rgba(244,196,48,.12)!important;padding:1px 6px!important;border-radius:4px!important;margin-left:6px!important}',
            '.ir-mem-card-tally{font-size:.78em!important;color:#f4c430!important;font-weight:700!important}',
            '.ir-mem-card-foll{display:flex!important;gap:12px!important;font-size:.72em!important;color:rgba(255,255,255,.5)!important}',
            '.ir-mem-card-foll b{color:rgba(255,255,255,.85)!important;font-weight:700!important}',
            '.ir-mem-card-v3 .ir-mem-follow-btn{margin:0 14px 14px!important;align-self:flex-end!important;padding:5px 14px!important;font-size:.72em!important}',
            // Profile head sub label (used by ratings-at-star page)
            '.ir-mem-prof-sub{font-size:.78em!important;color:rgba(255,255,255,.5)!important;margin-left:auto!important}',
            // Media-breakdown panel (Films / TV / Anime tabs in stats card)
            '.ir-mem-mediabreak{margin-top:22px!important;background:rgba(255,255,255,.025)!important;border:1px solid rgba(255,255,255,.05)!important;border-radius:10px!important;padding:14px 16px!important}',
            '.ir-mem-mediatabs{display:flex!important;gap:6px!important;flex-wrap:wrap!important;margin-bottom:14px!important;border-bottom:1px solid rgba(255,255,255,.06)!important;padding-bottom:8px!important}',
            '.ir-mem-mediatab{background:transparent!important;border:none!important;color:rgba(255,255,255,.55)!important;font-size:.78em!important;font-weight:700!important;text-transform:uppercase!important;letter-spacing:.05em!important;padding:6px 12px!important;border-radius:6px!important;cursor:pointer!important;transition:all .12s!important;display:inline-flex!important;align-items:center!important;gap:6px!important}',
            '.ir-mem-mediatab:hover{color:#fff!important;background:rgba(255,255,255,.05)!important}',
            '.ir-mem-mediatab span{background:rgba(255,255,255,.1)!important;color:rgba(255,255,255,.65)!important;font-size:.85em!important;font-weight:700!important;padding:1px 6px!important;border-radius:6px!important;min-width:18px!important;text-align:center!important}',
            '.ir-mem-mediatab-on{background:rgba(244,196,48,.15)!important;color:#f4c430!important}',
            '.ir-mem-mediatab-on span{background:rgba(244,196,48,.3)!important;color:#f4c430!important}',
            '.ir-mem-mediaheadline{display:grid!important;grid-template-columns:repeat(3,1fr)!important;gap:10px!important;margin-bottom:14px!important}',
            '.ir-mem-mediaheadline .ir-mem-bigstat{padding:10px 12px!important}',
            '.ir-mem-mediaheadline .ir-mem-bigstat-v{font-size:1.25em!important}',
            '.ir-mem-mediagenres{margin-top:6px!important}',
            // Following bar/scrollbar fix — overlay stays inset from edges
            '#ir-overlay .ir-ov-grid-wrap{padding-right:6px!important}',
            // Smaller default poster grid for sub-pages so the cards fit
            '.ir-mem-fullgrid{grid-template-columns:repeat(auto-fill,minmax(120px,1fr))!important;gap:10px!important}',
            // ── v1.5.4 additions ──────────────────────────────────────────
            // Top 4 hero — bigger posters, prominent header
            '.ir-mem-top4-section .ir-mem-section-title{font-size:.95em!important;color:#fff!important;letter-spacing:.04em!important}',
            '.ir-mem-top4-hero{display:grid!important;grid-template-columns:repeat(4,1fr)!important;gap:14px!important;max-width:780px!important}',
            '@media (max-width:600px){.ir-mem-top4-hero{max-width:100%!important;gap:8px!important}}',
            '.ir-mem-top4-hero .ir-mem-poster-m{aspect-ratio:2/3!important;border-radius:8px!important}',
            // People (directors/actors with face avatars). The <img> sits on
            // top of the fallback initial chip and hides itself if Jellyfin
            // returns 404 (person has no Primary image), revealing the chip.
            '.ir-mem-people{display:grid!important;grid-template-columns:repeat(auto-fill,minmax(110px,1fr))!important;gap:14px!important}',
            '.ir-mem-pp{display:flex!important;flex-direction:column!important;align-items:center!important;gap:6px!important;text-align:center!important}',
            '.ir-mem-pp-circle{position:relative!important;width:80px!important;height:80px!important;border-radius:50%!important;overflow:hidden!important;border:2px solid rgba(255,255,255,.08)!important;display:block!important;flex-shrink:0!important}',
            '.ir-mem-pp-img{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:cover!important;display:block!important}',
            '.ir-mem-pp-img-failed{display:none!important}',
            '.ir-mem-pp-fb{position:absolute!important;inset:0!important;display:flex!important;align-items:center!important;justify-content:center!important;background:linear-gradient(135deg,#cc2020,#f4c430)!important;color:#fff!important;font-weight:800!important;font-size:1.6em!important}',
            '.ir-mem-pp-name{font-size:.78em!important;color:#fff!important;font-weight:600!important;line-height:1.15!important;max-width:100%!important;overflow:hidden!important;text-overflow:ellipsis!important;display:-webkit-box!important;-webkit-line-clamp:2!important;-webkit-box-orient:vertical!important}',
            '.ir-mem-pp-count{font-size:.7em!important;color:rgba(255,255,255,.45)!important;font-weight:500!important}',
            // Year cards
            '.ir-mem-years{display:flex!important;flex-direction:column!important;gap:10px!important}',
            '.ir-mem-yearcard{background:rgba(255,255,255,.03)!important;border:1px solid rgba(255,255,255,.06)!important;border-radius:10px!important;padding:14px 16px!important;display:flex!important;flex-direction:column!important;gap:8px!important;transition:border-color .12s,background .12s!important}',
            '.ir-mem-yearcard:hover{border-color:rgba(244,196,48,.3)!important;background:rgba(255,255,255,.05)!important}',
            '.ir-mem-yearcard-head{display:flex!important;align-items:baseline!important;gap:14px!important;flex-wrap:wrap!important}',
            '.ir-mem-yearcard-year{font-size:1.5em!important;font-weight:800!important;color:#f4c430!important;letter-spacing:-.02em!important;font-variant-numeric:tabular-nums!important}',
            '.ir-mem-yearcard-stats{font-size:.82em!important;color:rgba(255,255,255,.55)!important}',
            '.ir-mem-yearcard-stats b{color:#fff!important;font-weight:700!important}',
            '.ir-mem-yearcard-top{font-size:.85em!important;color:rgba(255,255,255,.7)!important;cursor:pointer!important;display:flex!important;align-items:baseline!important;gap:8px!important;flex-wrap:wrap!important}',
            '.ir-mem-yearcard-top:hover{color:#f4c430!important}',
            '.ir-mem-yearcard-toplabel{font-size:.78em!important;color:rgba(255,255,255,.4)!important;text-transform:uppercase!important;letter-spacing:.05em!important;font-weight:700!important}',
            '.ir-mem-yearcard-toptitle{color:#fff!important;font-weight:600!important}',
            '.ir-mem-yearcard-topstars{margin-left:auto!important;color:#f4c430!important;font-weight:700!important;font-variant-numeric:tabular-nums!important}',
            // All-Ratings sub-page
            '.ir-mem-sortbar{display:flex!important;align-items:center!important;gap:6px!important;flex-wrap:wrap!important;margin:0 0 16px!important}',
            '.ir-mem-sortbar-label{font-size:.74em!important;color:rgba(255,255,255,.45)!important;text-transform:uppercase!important;letter-spacing:.06em!important;font-weight:700!important;margin-right:6px!important}',
            '.ir-mem-sortbtn{background:transparent!important;border:1px solid rgba(255,255,255,.1)!important;color:rgba(255,255,255,.6)!important;padding:5px 12px!important;border-radius:6px!important;font-size:.78em!important;font-weight:600!important;cursor:pointer!important;transition:all .12s!important}',
            '.ir-mem-sortbtn:hover{color:#fff!important;border-color:rgba(255,255,255,.2)!important}',
            '.ir-mem-sortbtn-on{background:rgba(244,196,48,.12)!important;border-color:rgba(244,196,48,.4)!important;color:#f4c430!important}',
            '.ir-mem-allratings{list-style:none!important;margin:0!important;padding:0!important;display:flex!important;flex-direction:column!important;gap:6px!important}',
            '.ir-mem-allratings-row{display:grid!important;grid-template-columns:auto 1fr auto!important;align-items:center!important;gap:14px!important;padding:8px 12px!important;background:rgba(255,255,255,.02)!important;border-radius:8px!important;cursor:pointer!important;transition:background .1s!important}',
            '.ir-mem-allratings-row:hover{background:rgba(244,196,48,.05)!important}',
            '.ir-mem-allratings-row .ir-mem-poster-xs{flex:0 0 40px!important;width:40px!important;aspect-ratio:2/3!important}',
            '.ir-mem-allratings-meta{display:flex!important;flex-direction:column!important;gap:2px!important;min-width:0!important}',
            '.ir-mem-allratings-title{font-size:.92em!important;font-weight:600!important;color:#fff!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            '.ir-mem-allratings-year{font-size:.85em!important;color:rgba(255,255,255,.4)!important;font-weight:500!important;margin-left:6px!important}',
            '.ir-mem-allratings-sub{font-size:.74em!important;color:rgba(255,255,255,.45)!important}',
            '.ir-mem-stars{display:inline-flex!important;gap:1px!important;font-size:1em!important;color:rgba(255,255,255,.18)!important}',
            '.ir-mem-star{display:inline-block!important;line-height:1!important}',
            '.ir-mem-star-full{color:#f4c430!important}',
            '.ir-mem-star-half{background:linear-gradient(90deg,#f4c430 50%,rgba(255,255,255,.18) 50%)!important;-webkit-background-clip:text!important;-webkit-text-fill-color:transparent!important;background-clip:text!important;color:transparent!important}',
            // Members cards v4
            '.ir-mem-grid-v4{grid-template-columns:repeat(auto-fill,minmax(170px,1fr))!important;gap:14px!important}',
            '.ir-mem-card-v4{position:relative!important;display:flex!important;flex-direction:column!important;background:#161616!important;border:1px solid rgba(255,255,255,.07)!important;border-radius:10px!important;overflow:hidden!important;transition:all .12s!important}',
            '.ir-mem-card-v4:hover{border-color:rgba(244,196,48,.4)!important;transform:translateY(-2px)!important;box-shadow:0 6px 18px rgba(0,0,0,.45)!important}',
            '.ir-mem-card-v4 .ir-mem-card-body{display:flex!important;flex-direction:column!important;align-items:center!important;gap:10px!important;padding:18px 12px 14px!important;background:transparent!important;border:none!important;cursor:pointer!important;color:inherit!important;font:inherit!important;text-align:center!important;width:100%!important}',
            '.ir-mem-card-v4 .ir-mem-avatar{width:64px!important;height:64px!important}',
            '.ir-mem-card-v4 .ir-mem-name{font-size:.95em!important;font-weight:700!important;color:#fff!important;line-height:1.15!important;max-width:100%!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            '.ir-mem-card-statline{display:inline-flex!important;align-items:center!important;gap:8px!important;font-size:.74em!important;color:rgba(255,255,255,.5)!important}',
            '.ir-mem-card-statline b{color:#f4c430!important;font-weight:700!important}',
            '.ir-mem-card-statsep{color:rgba(255,255,255,.2)!important}',
            '.ir-mem-card-foot{padding:0 12px 12px!important;display:flex!important;justify-content:center!important}',
            '.ir-mem-card-v4 .ir-mem-follow-btn{margin:0!important;width:100%!important;text-align:center!important;justify-content:center!important;padding:8px 0!important;font-size:.74em!important}',
            '.ir-mem-card-self{font-size:.7em!important;color:rgba(255,255,255,.35)!important;text-transform:uppercase!important;letter-spacing:.08em!important;font-weight:700!important;padding:8px 0!important}',
            // ── v1.5.5 additions ──────────────────────────────────────────
            // Members cards v5 — much larger with avatar + meta + Top4 strip.
            // Top4 slots use explicit pixel heights instead of aspect-ratio so
            // they don't collapse when the parent grid hands them an auto height.
            '.ir-mem-grid-v5{grid-template-columns:repeat(auto-fill,minmax(360px,1fr))!important;gap:16px!important}',
            '.ir-mem-card-v5{position:relative!important;display:flex!important;flex-direction:column!important;background:#161616!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:14px!important;overflow:hidden!important;transition:all .12s!important}',
            '.ir-mem-card-v5:hover{border-color:rgba(244,196,48,.45)!important;background:#1c1c1c!important;transform:translateY(-2px)!important;box-shadow:0 10px 28px rgba(0,0,0,.5)!important}',
            '.ir-mem-card-v5 .ir-mem-card-body{display:flex!important;flex-direction:column!important;gap:16px!important;padding:18px 18px 14px!important;background:transparent!important;border:none!important;cursor:pointer!important;color:inherit!important;font:inherit!important;text-align:left!important;width:100%!important}',
            '.ir-mem-card-row1{display:grid!important;grid-template-columns:auto 1fr!important;gap:16px!important;align-items:center!important}',
            '.ir-mem-card-v5 .ir-mem-avatar{width:72px!important;height:72px!important}',
            '.ir-mem-card-name-row{display:flex!important;align-items:center!important;gap:8px!important;flex-wrap:wrap!important;margin-bottom:8px!important}',
            '.ir-mem-card-v5 .ir-mem-name{font-size:1.05em!important;font-weight:800!important;color:#fff!important;line-height:1.1!important;letter-spacing:-.01em!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;max-width:100%!important}',
            '.ir-mem-you-pill{font-size:.6em!important;color:#f4c430!important;font-weight:800!important;text-transform:uppercase!important;letter-spacing:.08em!important;background:rgba(244,196,48,.14)!important;padding:2px 6px!important;border-radius:4px!important;flex-shrink:0!important}',
            '.ir-mem-card-statgrid{display:grid!important;grid-template-columns:1fr 1fr!important;gap:3px 16px!important;font-size:.78em!important;color:rgba(255,255,255,.55)!important}',
            '.ir-mem-card-statgrid b{color:#fff!important;font-weight:700!important}',
            '.ir-mem-card-top4{display:grid!important;grid-template-columns:repeat(4,1fr)!important;gap:8px!important;padding:0!important}',
            '.ir-mem-card-top4-slot{display:block!important;width:100%!important;height:120px!important;background:#0c0c0c!important;border-radius:6px!important;border:1px solid rgba(255,255,255,.08)!important;position:relative!important;overflow:hidden!important}',
            '.ir-mem-card-top4-img{display:block!important;width:100%!important;height:100%!important;object-fit:cover!important;border-radius:5px!important}',
            '.ir-mem-card-top4-img.ir-mem-card-top4-failed{display:none!important}',
            '.ir-mem-card-top4-empty{background:rgba(255,255,255,.025)!important;border:1px dashed rgba(255,255,255,.08)!important}',
            '.ir-mem-card-v5 .ir-mem-card-foot{padding:0 18px 16px!important}',
            '.ir-mem-card-v5 .ir-mem-follow-btn{margin:0!important;width:100%!important;padding:10px 0!important;font-size:.78em!important;text-align:center!important}',
            // Year-card click affordance
            '.ir-mem-yearcard-click{cursor:pointer!important}',
            '.ir-mem-yearcard-click:hover{border-color:rgba(244,196,48,.5)!important;background:rgba(244,196,48,.06)!important}',
            '.ir-mem-yearcard-arrow{margin-left:auto!important;color:rgba(255,255,255,.3)!important;font-weight:700!important;font-size:1.1em!important;transition:color .12s,transform .12s!important}',
            '.ir-mem-yearcard-click:hover .ir-mem-yearcard-arrow{color:#f4c430!important;transform:translateX(2px)!important}',
            // Activity timeline — red gradient, taller bars, hover popover.
            '.ir-mem-tl{display:flex!important;flex-direction:column!important;gap:8px!important;padding:8px 0!important}',
            '.ir-mem-tl-bars{display:flex!important;align-items:flex-end!important;gap:2px!important;height:120px!important;width:100%!important;padding:18px 0 0!important;position:relative!important;overflow:visible!important}',
            '.ir-mem-tl-bar{flex:1 1 0!important;height:100%!important;display:flex!important;align-items:flex-end!important;min-width:3px!important;position:relative!important;cursor:default!important}',
            '.ir-mem-tl-bar-fill{display:block!important;width:100%!important;background:linear-gradient(180deg,#cc2020,#8b1414)!important;border-radius:2px!important;min-height:0!important;transition:filter .1s!important;box-shadow:inset 0 -1px 0 rgba(0,0,0,.25)!important}',
            '.ir-mem-tl-bar:hover .ir-mem-tl-bar-fill{filter:brightness(1.25)!important}',
            '.ir-mem-tl-bar:hover .ir-mem-tl-pop{opacity:1!important;transform:translateX(-50%) translateY(0)!important}',
            '.ir-mem-tl-pop{position:absolute!important;left:50%!important;bottom:calc(100% + 4px)!important;transform:translateX(-50%) translateY(4px)!important;background:#1f1f23!important;color:#fff!important;font-size:.7em!important;font-weight:600!important;padding:5px 9px!important;border-radius:5px!important;white-space:nowrap!important;opacity:0!important;transition:opacity .12s,transform .12s!important;pointer-events:none!important;border:1px solid rgba(255,255,255,.12)!important;box-shadow:0 4px 12px rgba(0,0,0,.4)!important;z-index:10!important;font-variant-numeric:tabular-nums!important}',
            '.ir-mem-tl-pop b{color:#ff6b6b!important;font-weight:800!important}',
            '.ir-mem-tl-pop::after{content:""!important;position:absolute!important;top:100%!important;left:50%!important;transform:translateX(-50%)!important;width:0!important;height:0!important;border:5px solid transparent!important;border-top-color:#1f1f23!important}',
            '.ir-mem-tl-ticks{display:flex!important;align-items:center!important;gap:2px!important;width:100%!important;height:14px!important;border-top:1px solid rgba(255,255,255,.06)!important;padding-top:3px!important}',
            '.ir-mem-tl-tick{flex:1 1 0!important;font-size:.62em!important;color:rgba(255,255,255,.5)!important;text-align:left!important;font-weight:600!important;font-variant-numeric:tabular-nums!important;min-width:3px!important}',
            '.ir-mem-tl-empty{padding:20px 0!important;text-align:center!important;color:rgba(255,255,255,.4)!important;font-size:.85em!important}',
            // Timeline scope filter chips
            '.ir-mem-tl-filter{display:flex!important;gap:6px!important;flex-wrap:wrap!important;margin-bottom:4px!important}',
            '.ir-mem-tl-filter-btn{background:rgba(255,255,255,.04)!important;border:1px solid rgba(255,255,255,.08)!important;color:rgba(255,255,255,.6)!important;font-size:.72em!important;font-weight:600!important;padding:5px 11px!important;border-radius:999px!important;cursor:pointer!important;transition:all .12s!important;letter-spacing:.02em!important}',
            '.ir-mem-tl-filter-btn:hover{color:#fff!important;background:rgba(255,255,255,.08)!important}',
            '.ir-mem-tl-filter-on{background:rgba(204,32,32,.18)!important;border-color:rgba(204,32,32,.45)!important;color:#ff6b6b!important}',
            // Sortbar wraps cleanly even with 9 buttons
            '.ir-mem-sortbar{flex-wrap:wrap!important;row-gap:6px!important}',
            // Scrollbar gutter on the overlay so chips and Follow buttons
            // don't clip into the scrollbar track
            '#ir-overlay .ir-ov-grid-wrap{scrollbar-gutter:stable!important;padding-right:14px!important}',
            // ── v1.5.6 additions ──────────────────────────────────────────
            // Overview tiles row (replaces the old chip strip)
            '.ir-mem-overview{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(110px,1fr))!important;gap:1px!important;background:rgba(255,255,255,.06)!important;border:1px solid rgba(255,255,255,.06)!important;border-radius:12px!important;overflow:hidden!important;margin:18px 0!important}',
            '.ir-mem-overview-tile{display:flex!important;flex-direction:column!important;gap:4px!important;padding:14px 12px!important;background:#161616!important;text-align:center!important;text-decoration:none!important;color:inherit!important;transition:background .12s!important}',
            '.ir-mem-overview-clickable{cursor:pointer!important}',
            '.ir-mem-overview-clickable:hover{background:#1a1a1a!important}',
            '.ir-mem-overview-clickable:hover .ir-mem-overview-v{color:#f4c430!important}',
            '.ir-mem-overview-private{opacity:.5!important;cursor:default!important}',
            '.ir-mem-overview-v{font-size:1.45em!important;font-weight:800!important;color:#fff!important;letter-spacing:-.02em!important;line-height:1!important;font-variant-numeric:tabular-nums!important;transition:color .12s!important}',
            '.ir-mem-overview-l{font-size:.7em!important;color:rgba(255,255,255,.5)!important;text-transform:uppercase!important;letter-spacing:.06em!important;font-weight:700!important}',
            // Year card expanded body
            '.ir-mem-yearcard-expanded{background:rgba(255,255,255,.05)!important;border-color:rgba(244,196,48,.35)!important}',
            '.ir-mem-yearcard-body{display:flex!important;flex-direction:column!important;gap:14px!important;padding:14px 0 0!important;border-top:1px solid rgba(255,255,255,.06)!important;margin-top:8px!important}',
            '.ir-mem-yearcard-row{display:grid!important;grid-template-columns:1fr 1fr!important;gap:18px!important}',
            '@media (max-width:600px){.ir-mem-yearcard-row{grid-template-columns:1fr!important}}',
            '.ir-mem-yearcard-col h6{margin:0 0 8px!important;font-size:.66em!important;color:rgba(255,255,255,.5)!important;text-transform:uppercase!important;letter-spacing:.05em!important;font-weight:700!important}',
            // Year card mini histogram
            '.ir-mem-yearcard-hist{display:flex!important;align-items:flex-end!important;gap:3px!important;height:64px!important;padding:0 2px!important}',
            '.ir-mem-yearcard-mini{flex:1 1 0!important;display:flex!important;flex-direction:column!important;justify-content:flex-end!important;align-items:center!important;height:100%!important;gap:3px!important;cursor:default!important}',
            '.ir-mem-yearcard-mini-fill{display:block!important;width:8px!important;background:rgba(244,196,48,.7)!important;border-radius:1px 1px 0 0!important;min-height:2px!important}',
            '.ir-mem-yearcard-mini:not(.ir-mem-yearcard-mini-empty):hover .ir-mem-yearcard-mini-fill{background:#cc2020!important}',
            '.ir-mem-yearcard-mini-empty .ir-mem-yearcard-mini-fill{background:rgba(255,255,255,.04)!important}',
            '.ir-mem-yearcard-mini-label{font-size:.5em!important;color:rgba(255,255,255,.4)!important;font-weight:600!important;font-variant-numeric:tabular-nums!important}',
            // Year card people row (directors / actors with face avatars)
            '.ir-mem-yearcard-people{display:flex!important;gap:10px!important;flex-wrap:wrap!important}',
            '.ir-mem-yearcard-person{display:flex!important;flex-direction:column!important;align-items:center!important;gap:3px!important;width:60px!important;text-align:center!important}',
            '.ir-mem-yearcard-pp-circle{width:48px!important;height:48px!important}',
            '.ir-mem-yearcard-person-name{font-size:.62em!important;color:#fff!important;font-weight:600!important;line-height:1.1!important;display:-webkit-box!important;-webkit-line-clamp:2!important;-webkit-box-orient:vertical!important;overflow:hidden!important}',
            '.ir-mem-yearcard-person-n{font-size:.6em!important;color:rgba(255,255,255,.45)!important;font-weight:500!important}',
            // Open-year chip on the expanded body
            '.ir-mem-yearcard-open{align-self:flex-start!important;background:rgba(244,196,48,.12)!important;border:1px solid rgba(244,196,48,.4)!important;color:#f4c430!important;padding:6px 14px!important;border-radius:6px!important;font-size:.75em!important;font-weight:700!important;cursor:pointer!important;transition:all .12s!important;text-transform:uppercase!important;letter-spacing:.05em!important;margin-top:4px!important}',
            '.ir-mem-yearcard-open:hover{background:rgba(244,196,48,.22)!important}',
            // ── Year in Review ──
            '.ir-yir{max-width:980px!important;margin:0 auto!important}',
            '.ir-yir-head{gap:10px!important}',
            '.ir-yir-years{display:flex!important;gap:6px!important;overflow-x:auto!important;scrollbar-width:none!important;max-width:100%!important}',
            '.ir-yir-year{background:transparent!important;border:1px solid rgba(255,255,255,.16)!important;color:rgba(255,255,255,.72)!important;padding:7px 14px!important;border-radius:999px!important;font:inherit!important;font-size:.85em!important;font-weight:700!important;font-variant-numeric:tabular-nums!important;cursor:pointer!important;flex-shrink:0!important}',
            '.ir-yir-year:hover{border-color:rgba(244,196,48,.6)!important;color:#fff!important}',
            '.ir-yir-year-on,.ir-yir-year-on:hover{background:#f4c430!important;border-color:#f4c430!important;color:#17130a!important}',
            '.ir-yir-copy{margin-left:auto!important;background:transparent!important;border:1px solid rgba(244,196,48,.45)!important;color:#f4c430!important;padding:7px 14px!important;border-radius:6px!important;font:inherit!important;font-size:.82em!important;font-weight:700!important;cursor:pointer!important;flex-shrink:0!important}',
            '.ir-yir-copy:hover{background:rgba(244,196,48,.12)!important}',
            '.ir-yir-year:focus-visible,.ir-yir-copy:focus-visible,.ir-yir-banner:focus-visible,.ir-yir-poster:focus-visible{outline:2px solid #f4c430!important;outline-offset:2px!important}',
            '.ir-yir-mast{padding:4px 0 30px!important;border-bottom:1px solid rgba(255,255,255,.08)!important}',
            '.ir-yir-kicker{display:block!important;font-size:.76em!important;color:rgba(255,255,255,.55)!important;text-transform:uppercase!important;letter-spacing:.14em!important;font-weight:700!important}',
            '.ir-yir-year-big{font-size:clamp(4.2rem,13vw,8.5rem)!important;font-weight:800!important;line-height:.92!important;letter-spacing:-.045em!important;color:#f4c430!important;margin:8px 0 26px!important;font-variant-numeric:tabular-nums!important}',
            '.ir-yir-hero{display:flex!important;flex-wrap:wrap!important;gap:14px 48px!important;margin:0!important}',
            '.ir-yir-hero>div{display:flex!important;flex-direction:column-reverse!important}',
            '.ir-yir-hero dd{margin:0!important;font-size:clamp(2rem,5vw,3.1rem)!important;font-weight:700!important;color:#fff!important;line-height:1!important;font-variant-numeric:tabular-nums!important;letter-spacing:-.02em!important}',
            '.ir-yir-hero dt{margin-top:6px!important;font-size:.84em!important;color:rgba(255,255,255,.55)!important}',
            '.ir-yir-sub{margin:20px 0 0!important;font-size:.92em!important;color:rgba(255,255,255,.62)!important;line-height:1.5!important}',
            '.ir-yir-sub-left{margin:0 0 18px!important}',
            '.ir-yir-note{margin:6px 0 0!important;font-size:1em!important;color:rgba(255,255,255,.6)!important}',
            '.ir-yir-sec{padding:30px 0!important;border-bottom:1px solid rgba(255,255,255,.06)!important}',
            '.ir-yir-sec:last-child{border-bottom:0!important}',
            '.ir-yir-h{margin:0 0 16px!important;font-size:.76em!important;color:rgba(255,255,255,.55)!important;text-transform:uppercase!important;letter-spacing:.12em!important;font-weight:700!important}',
            '.ir-yir-h4{margin:0 0 12px!important;font-size:.95em!important;color:#fff!important;font-weight:700!important}',
            '.ir-yir-dim{color:rgba(255,255,255,.45)!important;font-weight:500!important;font-variant-numeric:tabular-nums!important}',
            '.ir-yir-gold{color:#f4c430!important;font-weight:700!important}',
            '.ir-yir-poster{width:100%!important;height:auto!important}',
            '.ir-yir-poster .ir-mem-poster-img{position:absolute!important;inset:0!important}',
            '.ir-yir-poster-fb{position:absolute!important;inset:0!important;display:flex!important;align-items:center!important;justify-content:center!important;font-size:1.6em!important;font-weight:700!important;color:rgba(255,255,255,.25)!important}',
            '.ir-yir-top{list-style:none!important;margin:0!important;padding:0!important;display:grid!important;grid-template-columns:repeat(5,minmax(0,1fr))!important;gap:18px!important}',
            '.ir-yir-top-item{position:relative!important;display:flex!important;flex-direction:column!important;gap:6px!important;min-width:0!important}',
            '.ir-yir-top-rank{position:absolute!important;top:8px!important;left:8px!important;width:28px!important;height:28px!important;border-radius:50%!important;background:rgba(12,12,12,.82)!important;color:#f4c430!important;font-weight:800!important;font-size:.85em!important;display:flex!important;align-items:center!important;justify-content:center!important;pointer-events:none!important;font-variant-numeric:tabular-nums!important}',
            '.ir-yir-top-name{font-size:.88em!important;color:#fff!important;font-weight:600!important;line-height:1.3!important;display:-webkit-box!important;-webkit-line-clamp:2!important;-webkit-box-orient:vertical!important;overflow:hidden!important}',
            '.ir-yir-top-stars{font-size:.85em!important;color:#f4c430!important;font-weight:700!important;font-variant-numeric:tabular-nums!important}',
            '.ir-yir-charts{display:grid!important;grid-template-columns:minmax(0,3fr) minmax(0,2fr)!important;gap:44px!important}',
            '.ir-yir-charts-one{grid-template-columns:minmax(0,1fr)!important}',
            '.ir-yir-bars{display:flex!important;align-items:stretch!important;gap:6px!important;height:170px!important}',
            '.ir-yir-bar{position:relative!important;flex:1 1 0!important;min-width:0!important;display:flex!important;flex-direction:column!important;align-items:center!important;gap:6px!important}',
            '.ir-yir-bar-val{height:1.2em!important;font-size:.76em!important;color:#fff!important;font-weight:700!important;font-variant-numeric:tabular-nums!important}',
            '.ir-yir-bar-track{flex:1 1 auto!important;width:100%!important;max-width:30px!important;display:flex!important;align-items:flex-end!important;border-bottom:1px solid rgba(255,255,255,.16)!important}',
            '.ir-yir-bar-fill{display:block!important;width:100%!important;background:rgba(244,196,48,.5)!important;border-radius:4px 4px 0 0!important;transition:background .15s ease-out!important}',
            '.ir-yir-bar-peak .ir-yir-bar-fill,.ir-yir-bar:hover .ir-yir-bar-fill{background:#f4c430!important}',
            '.ir-yir-bar-lbl{height:1.3em!important;font-size:.72em!important;color:rgba(255,255,255,.5)!important;white-space:nowrap!important;font-variant-numeric:tabular-nums!important}',
            '.ir-yir-bar[data-tip]:hover::after{content:attr(data-tip)!important;position:absolute!important;bottom:calc(100% + 4px)!important;left:50%!important;transform:translateX(-50%)!important;background:#202020!important;border:1px solid rgba(255,255,255,.16)!important;color:#fff!important;font-size:.76em!important;font-weight:600!important;padding:5px 9px!important;border-radius:6px!important;white-space:nowrap!important;z-index:3!important;pointer-events:none!important}',
            '.ir-yir-bar:first-child[data-tip]:hover::after{left:0!important;transform:none!important}',
            '.ir-yir-bar:last-child[data-tip]:hover::after{left:auto!important;right:0!important;transform:none!important}',
            '.ir-yir-caption{margin:14px 0 0!important;font-size:.86em!important;color:rgba(255,255,255,.6)!important;line-height:1.5!important}',
            '.ir-yir-taste{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))!important;gap:34px!important}',
            '.ir-yir-rank{list-style:none!important;margin:0!important;padding:0!important;max-width:560px!important}',
            '.ir-yir-rank li{display:grid!important;grid-template-columns:minmax(0,8.5em) 1fr auto!important;gap:12px!important;align-items:center!important;padding:6px 0!important;font-size:.9em!important}',
            '.ir-yir-rank-name{color:#fff!important;font-weight:600!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            '.ir-yir-rank-bar{display:block!important;height:6px!important;border-radius:3px!important;background:rgba(255,255,255,.06)!important;overflow:hidden!important}',
            '.ir-yir-rank-bar span{display:block!important;height:100%!important;border-radius:3px!important;background:rgba(244,196,48,.7)!important}',
            '.ir-yir-rank-n{color:rgba(255,255,255,.55)!important;font-variant-numeric:tabular-nums!important;font-size:.92em!important}',
            '.ir-yir-people{display:flex!important;flex-wrap:wrap!important;gap:16px!important}',
            '.ir-yir-people .ir-mem-pp{width:76px!important}',
            '.ir-yir-people .ir-mem-pp-circle{width:64px!important;height:64px!important}',
            '.ir-yir-reviews{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(320px,1fr))!important;gap:28px!important}',
            '.ir-yir-review{display:grid!important;grid-template-columns:84px minmax(0,1fr)!important;gap:18px!important;align-items:start!important}',
            '.ir-yir-review-body{display:flex!important;flex-direction:column!important;min-width:0!important}',
            '.ir-yir-label{font-size:.7em!important;color:rgba(255,255,255,.5)!important;text-transform:uppercase!important;letter-spacing:.1em!important;font-weight:700!important}',
            '.ir-yir-review-title{margin:4px 0 10px!important;font-size:1.08em!important;color:#fff!important;font-weight:700!important;line-height:1.3!important}',
            '.ir-yir-quote{margin:0 0 10px!important;font-size:.96em!important;line-height:1.6!important;color:rgba(255,255,255,.84)!important;max-width:65ch!important;overflow-wrap:anywhere!important}',
            '.ir-yir-quote-hidden{color:rgba(255,255,255,.5)!important;font-style:italic!important}',
            '.ir-yir-review-meta{font-size:.8em!important;color:rgba(255,255,255,.5)!important}',
            '.ir-yir-bookends{display:grid!important;grid-template-columns:repeat(auto-fill,minmax(130px,1fr))!important;gap:22px!important}',
            '.ir-yir-bookend{display:flex!important;flex-direction:column!important;gap:4px!important;min-width:0!important}',
            '.ir-yir-bookend .ir-yir-poster{margin-bottom:6px!important}',
            '.ir-yir-bookend-name{font-size:.88em!important;color:#fff!important;font-weight:600!important;line-height:1.3!important;display:-webkit-box!important;-webkit-line-clamp:2!important;-webkit-box-orient:vertical!important;overflow:hidden!important}',
            '.ir-yir-bookend .ir-yir-dim{font-size:.8em!important}',
            '.ir-yir-banner{display:flex!important;align-items:center!important;gap:16px!important;width:100%!important;text-align:left!important;padding:16px 20px!important;margin:0 0 22px!important;border-radius:12px!important;border:1px solid rgba(244,196,48,.35)!important;background:rgba(244,196,48,.07)!important;color:#fff!important;font:inherit!important;cursor:pointer!important;transition:background .15s ease-out,border-color .15s ease-out!important}',
            '.ir-yir-banner:hover{background:rgba(244,196,48,.13)!important;border-color:rgba(244,196,48,.6)!important}',
            '.ir-yir-banner-year{font-size:1.8em!important;font-weight:800!important;color:#f4c430!important;letter-spacing:-.03em!important;font-variant-numeric:tabular-nums!important;line-height:1!important}',
            '.ir-yir-banner-text{font-size:1.02em!important;font-weight:700!important}',
            '.ir-yir-banner-go{margin-left:auto!important;color:#f4c430!important;font-size:1.3em!important;font-weight:700!important}',
            '.ir-yir-open-btn{margin-left:auto!important;margin-top:0!important}',
            '@media (max-width:700px){.ir-yir-charts{grid-template-columns:minmax(0,1fr)!important;gap:32px!important}.ir-yir-top{display:flex!important;overflow-x:auto!important;scrollbar-width:none!important;gap:12px!important;padding-bottom:4px!important}.ir-yir-top-item{flex:0 0 112px!important}.ir-yir-hero{gap:12px 30px!important}.ir-yir-bars{gap:3px!important;height:140px!important}.ir-yir-reviews{grid-template-columns:minmax(0,1fr)!important}.ir-yir-review{grid-template-columns:68px minmax(0,1fr)!important;gap:14px!important}.ir-yir-bookends{grid-template-columns:repeat(2,minmax(0,1fr))!important}.ir-yir-copy{margin-left:0!important}}',
            '@media (prefers-reduced-motion:reduce){.ir-yir-bar-fill,.ir-yir-banner{transition:none!important}}',
            // ── v1.5.7 additions ──────────────────────────────────────────
            // Diary stars in gold so they pop against the date metadata.
            '.ir-mem-diary-stars{color:#f4c430!important;font-weight:700!important}',
            // Year-detail page rich grid
            '.ir-mem-yearpage-grid{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))!important;gap:18px!important;margin-top:18px!important}',
            '.ir-mem-yearpage-col{background:rgba(255,255,255,.025)!important;border:1px solid rgba(255,255,255,.05)!important;border-radius:10px!important;padding:14px 16px!important}',
            '.ir-mem-yearpage-col h5{margin-bottom:12px!important}',
            // Three-column layout when the user-card statgrid has 6 cells
            '.ir-mem-card-statgrid{grid-template-columns:1fr 1fr 1fr!important;gap:3px 14px!important}',
            '@media (max-width:600px){.ir-mem-card-statgrid{grid-template-columns:1fr 1fr!important}}',
            // Year-card hover (now navigation, not expand)
            '.ir-mem-yearcard-click:hover{cursor:pointer!important;border-color:rgba(244,196,48,.45)!important;background:rgba(244,196,48,.06)!important}',
            '.ir-mem-yearcard-click:hover .ir-mem-yearcard-arrow{color:#f4c430!important;transform:translateX(3px)!important}',
            // ── v1.5.9 additions ──────────────────────────────────────────
            // Activity feed
            '.ir-act-scope{display:flex!important;gap:8px!important;margin-bottom:14px!important}',
            '.ir-act-scope-btn{background:rgba(255,255,255,.04)!important;border:1px solid rgba(255,255,255,.08)!important;color:rgba(255,255,255,.6)!important;font-size:.8em!important;font-weight:600!important;padding:7px 14px!important;border-radius:999px!important;cursor:pointer!important;transition:all .12s!important}',
            '.ir-act-scope-btn:hover{color:#fff!important;background:rgba(255,255,255,.08)!important}',
            '.ir-act-scope-on{background:rgba(244,196,48,.15)!important;border-color:rgba(244,196,48,.4)!important;color:#f4c430!important}',
            '.ir-act-list{list-style:none!important;margin:0!important;padding:0!important;display:flex!important;flex-direction:column!important;gap:10px!important}',
            '.ir-act-row{display:grid!important;grid-template-columns:auto auto 1fr!important;gap:14px!important;align-items:center!important;padding:12px!important;background:rgba(255,255,255,.03)!important;border-radius:10px!important;border:1px solid rgba(255,255,255,.04)!important;cursor:pointer!important;transition:all .12s!important}',
            '.ir-act-row:hover{background:rgba(244,196,48,.06)!important;border-color:rgba(244,196,48,.2)!important}',
            '.ir-act-user{background:transparent!important;border:none!important;padding:0!important;cursor:pointer!important}',
            '.ir-act-avatar{width:42px!important;height:42px!important;flex-shrink:0!important}',
            '.ir-act-avatar-img{width:100%!important;height:100%!important;object-fit:cover!important;border-radius:50%!important}',
            '.ir-act-poster{display:block!important;width:48px!important;height:72px!important;background:#0c0c0c!important;border-radius:5px!important;border:1px solid rgba(255,255,255,.08)!important;flex-shrink:0!important;cursor:pointer!important;overflow:hidden!important}',
            '.ir-act-poster-img{width:100%!important;height:100%!important;object-fit:cover!important;display:block!important}',
            '.ir-act-meta{display:flex!important;flex-direction:column!important;gap:4px!important;min-width:0!important}',
            '.ir-act-line{font-size:.92em!important;color:rgba(255,255,255,.85)!important;line-height:1.35!important}',
            '.ir-act-line b{color:#fff!important;font-weight:800!important}',
            '.ir-act-title{color:#f4c430!important;font-weight:700!important}',
            '.ir-act-rewatch{display:inline-block!important;font-size:.65em!important;color:rgba(255,255,255,.55)!important;background:rgba(255,255,255,.08)!important;padding:1px 6px!important;border-radius:4px!important;text-transform:uppercase!important;letter-spacing:.05em!important;font-weight:700!important;margin-left:4px!important;vertical-align:middle!important}',
            '.ir-act-review{font-size:.85em!important;color:rgba(255,255,255,.6)!important;line-height:1.4!important;display:-webkit-box!important;-webkit-line-clamp:3!important;-webkit-box-orient:vertical!important;overflow:hidden!important}',
            '.ir-act-when{font-size:.72em!important;color:rgba(255,255,255,.4)!important}',
            // Calendar heatmap
            '.ir-mem-heatmap{display:flex!important;flex-direction:column!important;gap:3px!important;padding:8px 0!important;overflow-x:auto!important}',
            '.ir-mem-heatmap-row{display:flex!important;align-items:center!important;gap:3px!important}',
            '.ir-mem-heatmap-rowlabel{font-size:.6em!important;color:rgba(255,255,255,.4)!important;width:28px!important;flex-shrink:0!important}',
            '.ir-mem-heatmap-cell{display:block!important;width:11px!important;height:11px!important;border-radius:2px!important;background:rgba(255,255,255,.04)!important;flex-shrink:0!important;cursor:default!important;transition:transform .1s!important}',
            '.ir-mem-heatmap-cell:hover{transform:scale(1.4)!important;outline:1px solid rgba(244,196,48,.6)!important}',
            '.ir-mem-heatmap-l1{background:rgba(244,196,48,.18)!important}',
            '.ir-mem-heatmap-l2{background:rgba(244,196,48,.4)!important}',
            '.ir-mem-heatmap-l3{background:rgba(244,196,48,.65)!important}',
            '.ir-mem-heatmap-l4{background:#f4c430!important}',
            // On this day
            '.ir-mem-otd-strip{display:flex!important;gap:10px!important;overflow-x:auto!important;padding-bottom:6px!important}',
            '.ir-mem-otd-card{flex:0 0 110px!important;display:flex!important;flex-direction:column!important;gap:4px!important;cursor:pointer!important}',
            '.ir-mem-otd-when{font-size:.7em!important;color:rgba(255,255,255,.5)!important;text-align:center!important}',
            // Most rewatched
            '.ir-mem-rewatch-strip{display:flex!important;gap:10px!important;overflow-x:auto!important;padding-bottom:6px!important}',
            '.ir-mem-rewatch-card{flex:0 0 110px!important;display:flex!important;flex-direction:column!important;gap:4px!important;cursor:pointer!important;position:relative!important}',
            '.ir-mem-rewatch-count{position:absolute!important;top:6px!important;right:6px!important;background:rgba(0,0,0,.75)!important;color:#f4c430!important;font-size:.78em!important;font-weight:800!important;padding:2px 7px!important;border-radius:4px!important;border:1px solid rgba(244,196,48,.45)!important}',
            // ── v1.5.10 additions ─────────────────────────────────────────
            // Compare button on member cards — small ghost-style next to Follow.
            // Uses neutral border + filled hover so it doesn\'t fight the white
            // primary "Follow" CTA.
            '.ir-mem-card-foot{display:flex!important;gap:8px!important;align-items:stretch!important}',
            '.ir-mem-compare-btn{flex:0 0 auto!important;background:transparent!important;color:rgba(255,255,255,.75)!important;border:1px solid rgba(255,255,255,.18)!important;border-radius:999px!important;padding:0 14px!important;min-width:42px!important;font-size:1.05em!important;font-weight:700!important;line-height:1!important;cursor:pointer!important;transition:all .15s!important;display:inline-flex!important;align-items:center!important;justify-content:center!important}',
            '.ir-mem-compare-btn:hover{background:rgba(244,196,48,.14)!important;border-color:rgba(244,196,48,.55)!important;color:#f4c430!important;transform:translateY(-1px)!important}',
            '.ir-mem-compare-btn:active{transform:translateY(0)!important}',
            // Compare view hero — big % score on left, summary on right.
            '.ir-mem-cmp-hero{display:flex!important;align-items:center!important;gap:24px!important;padding:22px 24px!important;background:linear-gradient(135deg,rgba(255,255,255,.04),rgba(255,255,255,.015))!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:14px!important;margin:18px 0 22px!important;flex-wrap:wrap!important}',
            '.ir-mem-cmp-score{display:flex!important;flex-direction:column!important;align-items:flex-start!important;gap:2px!important;line-height:1!important;flex:0 0 auto!important}',
            '.ir-mem-cmp-score-v{font-size:3.4em!important;font-weight:900!important;letter-spacing:-.04em!important;font-variant-numeric:tabular-nums!important;line-height:1!important}',
            '.ir-mem-cmp-score-v small{font-size:.45em!important;font-weight:700!important;margin-left:2px!important;opacity:.85!important}',
            '.ir-mem-cmp-score-l{font-size:.7em!important;color:rgba(255,255,255,.55)!important;text-transform:uppercase!important;letter-spacing:.08em!important;font-weight:700!important;margin-top:6px!important}',
            '.ir-mem-cmp-summary{display:flex!important;flex-direction:column!important;gap:8px!important;flex:1 1 220px!important;min-width:0!important;font-size:.95em!important;color:rgba(255,255,255,.8)!important}',
            '.ir-mem-cmp-summary b{color:#fff!important;font-weight:800!important;font-size:1.15em!important}',
            '.ir-mem-cmp-tag{display:inline-flex!important;align-self:flex-start!important;padding:5px 12px!important;border-radius:999px!important;border:1px solid!important;font-size:.7em!important;font-weight:800!important;text-transform:uppercase!important;letter-spacing:.1em!important}',
            // Compare disagreement rows.
            '.ir-mem-cmp-rows{list-style:none!important;margin:0!important;padding:0!important;display:flex!important;flex-direction:column!important;gap:8px!important}',
            '.ir-mem-cmp-row{display:grid!important;grid-template-columns:auto 1fr auto!important;align-items:center!important;gap:14px!important;padding:10px!important;border-radius:10px!important;background:rgba(255,255,255,.03)!important;border:1px solid rgba(255,255,255,.05)!important;cursor:pointer!important;transition:all .12s!important}',
            '.ir-mem-cmp-row:hover{background:rgba(255,255,255,.06)!important;border-color:rgba(244,196,48,.3)!important;transform:translateX(2px)!important}',
            '.ir-mem-cmp-row-meta{display:flex!important;flex-direction:column!important;gap:4px!important;min-width:0!important}',
            '.ir-mem-cmp-row-title{font-size:.95em!important;font-weight:700!important;color:#fff!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            '.ir-mem-cmp-row-stars{display:flex!important;align-items:center!important;gap:8px!important;font-size:.8em!important;color:rgba(255,255,255,.55)!important;flex-wrap:wrap!important}',
            '.ir-mem-cmp-row-stars b{color:#f4c430!important;font-weight:800!important;font-variant-numeric:tabular-nums!important}',
            '.ir-mem-cmp-row-vs{font-size:.7em!important;color:rgba(255,255,255,.3)!important;text-transform:uppercase!important;letter-spacing:.1em!important;font-weight:700!important}',
            '.ir-mem-cmp-row-side{display:inline-flex!important;align-items:center!important;gap:5px!important}',
            '.ir-mem-cmp-row-delta{font-size:1.05em!important;font-weight:900!important;font-variant-numeric:tabular-nums!important;letter-spacing:-.01em!important;flex-shrink:0!important;padding:6px 12px!important;border-radius:8px!important;background:rgba(0,0,0,.35)!important;border:1px solid currentColor!important}',
            '@media (max-width:520px){.ir-mem-cmp-row{grid-template-columns:auto 1fr!important}.ir-mem-cmp-row-delta{grid-column:1 / -1!important;justify-self:start!important}}',
            // Diary row v2 — three columns, stars+badge right-aligned. Overrides
            // the older flex layout above so the empty space gets used.
            '.ir-mem-diary-row{display:grid!important;grid-template-columns:auto 1fr auto!important;align-items:center!important;gap:14px!important;padding:10px 12px!important}',
            '.ir-mem-diary-actions{display:flex!important;flex-direction:column!important;align-items:flex-end!important;gap:6px!important;flex-shrink:0!important}',
            '.ir-mem-diary-rewatch-pill{display:inline-flex!important;align-items:center!important;gap:5px!important;background:rgba(96,165,250,.18)!important;color:#60a5fa!important;border:1px solid rgba(96,165,250,.45)!important;padding:3px 10px 3px 8px!important;border-radius:999px!important;font-size:.66em!important;font-weight:800!important;text-transform:uppercase!important;letter-spacing:.08em!important;line-height:1!important;flex-shrink:0!important;font-variant-numeric:tabular-nums!important}',
            '.ir-mem-diary-rewatch-pill::before{content:"\\21BB"!important;font-size:1.15em!important;font-weight:900!important;letter-spacing:0!important}',
            '.ir-mem-diary-stars-icons{font-size:.92em!important;letter-spacing:.5px!important}',
            '.ir-mem-diary-nostar{color:rgba(255,255,255,.25)!important;font-weight:700!important}',
            // ── v1.5.11 additions: Compare v2 ─────────────────────────────
            // VS header band — both avatars + names + per-side totals.
            '.ir-mem-cmp-vs{display:grid!important;grid-template-columns:1fr auto 1fr!important;align-items:center!important;gap:18px!important;padding:18px 20px!important;background:linear-gradient(135deg,rgba(96,165,250,.06),rgba(192,132,252,.06))!important;border:1px solid rgba(255,255,255,.08)!important;border-radius:14px!important;margin:18px 0 16px!important}',
            '.ir-mem-cmp-side{display:flex!important;flex-direction:column!important;align-items:center!important;gap:6px!important;min-width:0!important;text-align:center!important}',
            '.ir-mem-cmp-side-name{font-size:1.05em!important;font-weight:800!important;color:#fff!important;letter-spacing:-.01em!important;max-width:100%!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}',
            '.ir-mem-cmp-side-stat{font-size:.78em!important;color:rgba(255,255,255,.55)!important;font-variant-numeric:tabular-nums!important}',
            '.ir-mem-cmp-side-stat b{color:#fff!important;font-weight:700!important}',
            '.ir-mem-cmp-vs-pip{font-size:1.15em!important;font-weight:900!important;letter-spacing:.18em!important;color:rgba(255,255,255,.35)!important;border:1px solid rgba(255,255,255,.18)!important;border-radius:999px!important;padding:7px 14px!important;background:rgba(0,0,0,.25)!important;flex-shrink:0!important}',
            // Avatar — circle with image fallback to initial letter chip.
            '.ir-mem-cmp-avatar{position:relative!important;display:block!important;width:72px!important;height:72px!important;border-radius:50%!important;overflow:hidden!important;background:#1c1c1c!important;border:2px solid rgba(255,255,255,.12)!important;flex-shrink:0!important}',
            '.ir-mem-cmp-avatar img{display:block!important;width:100%!important;height:100%!important;object-fit:cover!important;position:relative!important;z-index:2!important}',
            '.ir-mem-cmp-avatar-letter{position:absolute!important;inset:0!important;display:flex!important;align-items:center!important;justify-content:center!important;font-size:1.6em!important;font-weight:800!important;color:rgba(255,255,255,.85)!important;background:linear-gradient(135deg,#2a2a2a,#1a1a1a)!important;z-index:1!important}',
            '.ir-mem-cmp-avatar-a{box-shadow:0 0 0 3px rgba(96,165,250,.25)!important;border-color:rgba(96,165,250,.6)!important}',
            '.ir-mem-cmp-avatar-b{box-shadow:0 0 0 3px rgba(192,132,252,.25)!important;border-color:rgba(192,132,252,.6)!important}',
            // Quick-stat tiles
            '.ir-mem-cmp-tiles{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(140px,1fr))!important;gap:1px!important;background:rgba(255,255,255,.06)!important;border:1px solid rgba(255,255,255,.06)!important;border-radius:12px!important;overflow:hidden!important;margin:0 0 22px!important}',
            '.ir-mem-cmp-tile{display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;padding:14px 12px!important;background:#161616!important;text-align:center!important;gap:4px!important}',
            '.ir-mem-cmp-tile-v{font-size:1.7em!important;font-weight:900!important;letter-spacing:-.03em!important;line-height:1!important;font-variant-numeric:tabular-nums!important}',
            '.ir-mem-cmp-tile-l{font-size:.66em!important;color:rgba(255,255,255,.55)!important;text-transform:uppercase!important;letter-spacing:.06em!important;font-weight:700!important}',
            // Mini histograms — side-by-side panels.
            '.ir-mem-cmp-hists{display:grid!important;grid-template-columns:1fr 1fr!important;gap:14px!important}',
            '@media (max-width:640px){.ir-mem-cmp-hists{grid-template-columns:1fr!important}}',
            '.ir-mem-cmp-hist-panel{display:flex!important;flex-direction:column!important;gap:8px!important;padding:14px!important;background:rgba(255,255,255,.025)!important;border:1px solid rgba(255,255,255,.05)!important;border-radius:10px!important}',
            '.ir-mem-cmp-hist-head{display:flex!important;justify-content:space-between!important;align-items:baseline!important;gap:8px!important}',
            '.ir-mem-cmp-hist-name{font-size:.92em!important;font-weight:700!important;color:#fff!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;min-width:0!important;flex:1!important}',
            '.ir-mem-cmp-hist-avg{font-size:.78em!important;color:rgba(255,255,255,.6)!important;font-variant-numeric:tabular-nums!important;flex-shrink:0!important}',
            '.ir-mem-cmp-hist-avg b{color:#f4c430!important;font-weight:800!important}',
            '.ir-mem-cmp-hist{display:flex!important;align-items:flex-end!important;gap:3px!important;height:74px!important;padding:0 2px!important}',
            '.ir-mem-cmp-hist-bar{flex:1 1 0!important;display:flex!important;align-items:flex-end!important;height:100%!important;min-width:4px!important;cursor:default!important}',
            '.ir-mem-cmp-hist-fill{display:block!important;width:100%!important;border-radius:2px 2px 0 0!important;min-height:2px!important;transition:filter .12s!important}',
            '.ir-mem-cmp-hist-fill-a{background:linear-gradient(180deg,#60a5fa,#3b82f6)!important}',
            '.ir-mem-cmp-hist-fill-b{background:linear-gradient(180deg,#c084fc,#9333ea)!important}',
            '.ir-mem-cmp-hist-bar:hover .ir-mem-cmp-hist-fill{filter:brightness(1.25)!important}',
            '.ir-mem-cmp-hist-bar-empty .ir-mem-cmp-hist-fill{background:rgba(255,255,255,.06)!important}',
            '.ir-mem-cmp-hist-axis{display:flex!important;justify-content:space-between!important;font-size:.62em!important;color:rgba(255,255,255,.4)!important;font-weight:600!important;letter-spacing:.04em!important}',
            // Empty / too-few-overlaps state.
            '.ir-mem-cmp-empty{display:flex!important;flex-direction:column!important;align-items:center!important;gap:10px!important;padding:36px 24px!important;text-align:center!important;background:rgba(255,255,255,.02)!important;border:1px dashed rgba(255,255,255,.1)!important;border-radius:14px!important;margin:0 0 18px!important}',
            '.ir-mem-cmp-empty-pip{font-size:2em!important;opacity:.4!important;line-height:1!important}',
            '.ir-mem-cmp-empty-h{font-size:1.1em!important;font-weight:800!important;color:#fff!important}',
            '.ir-mem-cmp-empty-p{font-size:.9em!important;color:rgba(255,255,255,.55)!important;max-width:480px!important;line-height:1.5!important}',
            '.ir-mem-cmp-empty-p b{color:#f4c430!important;font-weight:800!important}',
        ].join('');
        document.head.appendChild(s);
    }

    // ── Star rendering ────────────────────────────────────────────────────

    function setStarDisplay(val) {
        if (!_el) return;
        // By data-i, not position: the panel and the full-screen writer each
        // have a row of five, and both show the same rating.
        _el.querySelectorAll('.ir-sw').forEach(function (sw) {
            var i = (parseInt(sw.getAttribute('data-i'), 10) || 1) - 1;
            sw.classList.remove('ir-full', 'ir-half');
            if (val >= i + 1)     sw.classList.add('ir-full');
            else if (val >= i + 0.5) sw.classList.add('ir-half');
        });
    }

    // ── Page badge ────────────────────────────────────────────────────────

    // Text of the badge we last inserted — used to recognise attribute-stripped
    // clones (see _stripOldPageBadges) even after the value changes.
    var _lastBadgeText = null;

    // [v1.6.5] (#8, locksoft follow-up video) State for re-placing the badge.
    // He reported it "sometimes go here, sometimes it disappears... if I close
    // and open again it went back to the correct position" — that randomness is
    // a race, not a rendering quirk. See _reconcilePageBadge.
    var _lastBadgeData     = null;   // data used to build the current badge
    var _lastBadgeItemId   = null;   // item it belongs to; guards against stale re-placement
    var _badgeRetryCount   = 0;      // bounded, so an anchor-less page can't spin forever

    // The preferred anchor: Jellyfin's native community rating, so StarTrack
    // reads immediately before it. Shared by the placer and the reconciler so
    // they can never disagree about what "correct position" means.
    var _BADGE_RATING_ANCHOR =
        '.itemMiscInfo .mdblist-rating-container, .mediaInfoItems .mdblist-rating-container,' +
        '.itemMiscInfo .starRatingContainer, .mediaInfoItems .starRatingContainer';

    // Remove EVERY prior badge. v1.6.1 removed by `#ir-page-badge` only, but
    // Jellyfin clones the detail-header DOM across navigation / rating re-renders
    // and some clones drop the id+class entirely, rendering as plain, unclickable
    // text that the id-based sweep can't see — so copies kept piling up on
    // web/iPad (#8 "twice", #11 "triplicate"). Three-layer sweep: id, class,
    // data-attr; then a catch-all that deletes bare leaf nodes inside the detail
    // meta rows whose text is unmistakably ours (contains "StarTrack", or exactly
    // equals the last compact badge we wrote). Scoped to meta rows so a native
    // ★ rating is never touched.
    function _stripOldPageBadges() {
        var marked = document.querySelectorAll('#ir-page-badge, .ir-page-badge, [data-st-page-badge], .ir-detail-st');
        for (var i = 0; i < marked.length; i++) marked[i].remove();
        // [v1.6.4] (#8, locksoft) Ghost sweep for attribute-stripped clones. Jellyfin
        // duplicates the detail header across webOS/Tizen view transitions and drops
        // our id/class, so copies pile up (locksoft: "two old ghosts of buttons").
        // TWO fixes over v1.6.x:
        //   1) DON'T require a leaf node — the badge now wraps child spans
        //      (star/number/label since the white-number change), so clones have
        //      childElementCount > 0 and the old `=== 0` guard skipped every one.
        //   2) Sweep the WHOLE document, not just the desktop meta-row classes, since
        //      webOS can re-home the clone under different containers.
        // Signature kept tight (short text, leads with a star glyph and contains
        // "StarTrack", or exactly equals the last badge) so a real ★ rating is safe.
        // Only exact-match against the last badge when that text is unmistakably ours
        // (contains "StarTrack" or is the "☆ Rate" prompt) — in compact mode the badge
        // is a bare "★ 5.0" that could collide with a native rating, so we never nuke
        // by exact text there and rely on the id/class/data-attr sweep above instead.
        var lb = _lastBadgeText;
        var lbSafe = lb && (lb.indexOf('StarTrack') !== -1 || lb.charAt(0) === '☆');
        var all = document.querySelectorAll('span, div, button, a');
        for (var k = 0; k < all.length; k++) {
            var el = all[k];
            if (el.id === 'ir-page-badge') continue;
            if (el.childElementCount > 3) continue;           // never a big container
            var t = (el.textContent || '').trim();
            if (!t || t.length > 40) continue;
            var c = t.charAt(0);
            var star = (c === '★' || c === '☆');
            if ((star && t.indexOf('StarTrack') !== -1) ||
                (lbSafe && t === lb)) {
                el.remove();
            }
        }
    }

    // The SPA keeps prior detail views in the DOM (hidden). A document-wide
    // querySelector can latch onto a HIDDEN view's rating row, so the badge ends
    // up invisible on the page the user is actually looking at while orphan copies
    // linger (locksoft: "I can't see the button but see the duplicated text").
    // Scope insertion to the page that isn't .hide and is actually rendered.
    function _visiblePageScope() {
        var pages = document.querySelectorAll('.page, .mainAnimatedPage, .itemView');
        for (var i = 0; i < pages.length; i++) {
            if (!pages[i].classList.contains('hide') && pages[i].offsetParent !== null) return pages[i];
        }
        return document;
    }

    // The clickable page badge is the sole StarTrack rating owner on detail pages.
    // When the admin enables native-rating replacement, hide Jellyfin's native
    // community-rating container only while a StarTrack average exists. Toggling a
    // class instead of mutating inline styles lets Jellyfin restore its own layout.
    function _syncNativeDetailRating(scope, replace) {
        var nativeRatings = scope.querySelectorAll('.starRatingContainer');
        for (var i = 0; i < nativeRatings.length; i++) {
            nativeRatings[i].classList.toggle('ir-native-rating-hidden', !!replace);
        }
    }

    // Jellyfin can add/replace its native community-rating node several seconds
    // after StarTrack has rendered the detail badge. Re-apply the hide state from
    // the navigation heartbeat so a late native node cannot escape replacement.
    // This only manages Jellyfin's node; the canonical StarTrack badge remains
    // owned by upsertPageBadge(), avoiding the duplicate-renderer bug from #11.
    function _refreshNativeDetailRating() {
        var scope = _visiblePageScope();
        var badge = scope.querySelector('#ir-page-badge, .ir-page-badge, [data-st-page-badge]');
        var hasRatings = !!(badge && !badge.classList.contains('ir-page-badge-empty'));
        _syncNativeDetailRating(scope, hasRatings && _STARTRACK_CONFIG.replaceMediaDetailsRating);
    }

    // [v1.6.5] (#8, locksoft) Keep the badge in the RIGHT place, and present at all.
    //
    // upsertPageBadge picks an anchor once, at whatever instant it happens to
    // run. Jellyfin mounts its native community-rating node asynchronously —
    // the very reason _refreshNativeDetailRating exists — so the badge lands in
    // the preferred slot or a fallback purely depending on who won that race.
    // That is exactly the reported symptom: the position varies run to run, and
    // reopening the page "fixes" it because the second pass finds the node
    // already there. Nothing ever moved the badge afterwards.
    //
    // Separately, Jellyfin re-renders detail containers, which can destroy a
    // badge that was placed successfully. The old retry only covered "never
    // placed", so a destroyed badge stayed gone — his "sometimes it disappears".
    //
    // Runs from the navigation heartbeat, so both cases self-correct within a tick.
    function _reconcilePageBadge() {
        // Never resurrect a badge for an item the user has navigated away from.
        if (!_lastBadgeData || _lastBadgeItemId !== _curId) return;

        var existing = document.getElementById('ir-page-badge');

        // Case 1: it was placed, then Jellyfin re-rendered it away.
        if (!existing) {
            if (_badgeRetryCount++ < 5) upsertPageBadge(_lastBadgeData);
            return;
        }

        _badgeRetryCount = 0;

        // Case 2: it settled for a fallback slot because the native rating node
        // had not mounted yet, and that node exists now. Move it.
        if (existing.getAttribute('data-st-anchor') === 'fallback') {
            var scope = _visiblePageScope();
            if (scope.querySelector(_BADGE_RATING_ANCHOR)) upsertPageBadge(_lastBadgeData);
        }
    }

    // The badge's visible text for this data — computed before any DOM work so
    // an already-correct badge can be left completely alone.
    // [#19, Imgonnagitit] Optional "/10" alongside the stars.
    //
    // StarTrack rates out of 5; Trakt, Simkl and IMDb all use 10. A film he
    // scored 7 on Simkl imports correctly as 3.5 stars and then sits on the
    // detail page next to IMDb's 7, reading as a disagreement rather than the
    // same score on a different scale.
    //
    // Shown, not converted: 0.5-5 in half-steps and 1-10 in whole steps are the
    // same ten positions, so this adds no precision and loses none. The stars
    // stay the rating. Off by default.
    // Letterboxd is Cloudflare-challenging the watchlist and likes feeds — a
    // JS challenge no server can pass. The plugin used to retry every tick for
    // every user and say nothing. Now it backs off, and this says so, in the
    // one place the user is looking when they wonder why their watchlist has
    // stopped arriving. Server-wide state, so the text is the same for everyone.
    function _lbFeedsChallengedNote(a) {
        if (!a || !a.feedsChallenged) return '';
        var since = a.feedsChallengedSince ? timeAgo(a.feedsChallengedSince) : '';
        return tr(since ? 'lb.feeds_challenged_since' : 'lb.feeds_challenged', { since: since },
            since
              ? 'Letterboxd is currently blocking automated reads of the watchlist and likes feeds (since {since}, Cloudflare challenge). Diary sync still works. StarTrack will re-check every 6 hours; nothing to do on your side.'
              : 'Letterboxd is currently blocking automated reads of the watchlist and likes feeds (Cloudflare challenge). Diary sync still works. StarTrack will re-check every 6 hours; nothing to do on your side.');
    }

    // [#24] Which of the two Cloudflare lines applies is server state, and the
    // help block is built before that arrives \u2014 so both are rendered and this
    // shows the right one once the account state lands.
    function _lbApplySolverState(root, a) {
        if (!root) return;
        var on  = !!(a && a.solverConfigured);
        var yes = root.querySelector('.ir-lb-cf-solver');
        var no  = root.querySelector('.ir-lb-cf-nosolver');
        if (yes) yes.hidden = !on;
        if (no)  no.hidden  = on;
    }

    // The 1-10 form of a star value. Whole numbers print as "7", not "7.0" \u2014
    // it is an integer scale. A community AVERAGE can land between positions,
    // so 3.75 becomes "7.5"; that is honest, since the average is not a rating
    // anybody actually gave.
    function _tenOf(v) {
        var ten = v * 2;
        return ten % 1 === 0 ? ten.toFixed(0) : ten.toFixed(1);
    }

    // [#27, NSMY] "if using the 7-10 only rating in the dashboard settings,
    // its not respected & cohesive in all aspects of the plugin".
    //
    // Correct, and the reason is that the setting was only ever applied to
    // COMMUNITY AVERAGES. Every place that prints a rating SOMEONE GAVE — your
    // own score in the panel, the recent list, the cards in My Ratings, the
    // diary, the per-user breakdown — formatted it by hand as `v.toFixed(1)`,
    // so a server set to /10 still said 4.0 in all of them. A score is a score:
    // it goes through the same formatter as an average.
    //
    // _fmtScore is that formatter for a single rating. It differs from an
    // average in one way only: a rating always lands on a real position of the
    // scale, so /10 mode prints 7, never 7.5.
    function _fmtScore(v) {
        if (!(v > 0)) return '';
        switch (_STARTRACK_CONFIG.ratingDisplayMode) {
            case 'ten':  return _tenOf(v) + '/10';
            case 'both': return v.toFixed(1) + ' (' + _tenOf(v) + '/10)';
            default:     return v.toFixed(1);
        }
    }

    // The panel's "you gave it this" caption. In /10 mode the star glyph is
    // dropped and a separate phrasing used: "5/10 \u2605 selected" reads as five
    // stars, which is the confusion the mode exists to avoid.
    function _selectedCaption(v) {
        return _STARTRACK_CONFIG.ratingDisplayMode === 'ten'
            ? tr('ui.panel.score_selected', { n: _fmtScore(v) }, _fmtScore(v) + ' selected')
            : tr('ui.panel.stars_selected', { n: _fmtScore(v) }, _fmtScore(v) + ' \u2605 selected');
    }

    // A score with the star glyph after it, the way the compact readouts write
    // it. In /10 mode the star is dropped: "7/10 \u2605" reads as seven stars.
    function _fmtScoreStar(v, sep) {
        if (!(v > 0)) return '';
        var txt = _fmtScore(v);
        return _STARTRACK_CONFIG.ratingDisplayMode === 'ten' ? txt : txt + (sep || ' ') + '\u2605';
    }

    // How an average is written, per the admin's RatingDisplayMode.
    // Used by all three places that show one: the media-page badge, the poster
    // badges and the floating pill \u2014 so a server can't end up saying 7/10 in one
    // and 3.5 in another. Anything unrecognised falls back to stars, which is
    // also the default and is byte-identical to the behaviour before this
    // existed.
    function _fmtAvg(v) {
        if (!(v > 0)) return '';
        switch (_STARTRACK_CONFIG.ratingDisplayMode) {
            case 'ten':  return _tenOf(v) + '/10';
            case 'both': return v.toFixed(1) + ' (' + _tenOf(v) + '/10)';
            default:     return v.toFixed(1);
        }
    }

    function _badgeTextFor(data, hasRatings) {
        if (!hasRatings) return tr('widget.badge_rate_prompt', null, '\u2606 Rate');
        return _STARTRACK_CONFIG.compactMediaBadge
            ? '\u2605 ' + _fmtAvg(data.averageRating)
            : '\u2605 ' + _fmtAvg(data.averageRating) + '  StarTrack' +
              (data.totalRatings > 1 ? ' (' + data.totalRatings + ')' : '');
    }

    function upsertPageBadge(data) {
        var hasRatings = !!(data && data.totalRatings > 0);
        var scope = _visiblePageScope();

        // [v1.6.5] (#8, locksoft) FAST PATH — do nothing when the badge is
        // already correct.
        //
        // This function used to strip and rebuild unconditionally, which throws
        // away a DOM node the TV remote may currently have FOCUSED. A keypress
        // that lands on the detached node does nothing, and the user presses
        // again — his "click one nothing, click two it opens". It also fought
        // the heartbeat, since every refresh replaced a perfectly good badge.
        //
        // Leaving a correct badge untouched keeps focus, keeps the first press,
        // and means the reconciler can run on every tick for free.
        if (hasRatings || _ST_IS_TV) {
            var cur = document.getElementById('ir-page-badge');
            // Compare with whitespace collapsed: the rendered badge is built from
            // sibling <span>s (single spaces between them) while _badgeTextFor
            // emits a double space before the label. Comparing raw would never
            // match, silently disabling this whole fast path.
            var norm = function (t) { return (t || '').replace(/\s+/g, ' ').trim(); };
            if (cur &&
                cur.getAttribute('data-st-anchor') === 'rating' &&
                norm(cur.textContent) === norm(_badgeTextFor(data, hasRatings)) &&
                cur.classList.contains('ir-page-badge-empty') === !hasRatings) {
                _lastBadgeData   = data;
                _lastBadgeItemId = _curId;
                _syncNativeDetailRating(scope, hasRatings && _STARTRACK_CONFIG.replaceMediaDetailsRating);
                return;
            }
        }

        _stripOldPageBadges();
        _syncNativeDetailRating(scope, hasRatings && _STARTRACK_CONFIG.replaceMediaDetailsRating);
        // [v1.6.2] (#8, locksoft) On TV, ALWAYS show a focusable badge next to the
        // title (dimmed when there are no ratings yet) so the remote D-pad has a
        // rate target — the floating pill can't be reached with a remote. On
        // non-TV clients with no ratings we stay out of the way (the pill is easy
        // to click).
        if (!hasRatings && !_ST_IS_TV) { _lastBadgeText = null; _lastBadgeData = null; return; }

        // Remember what built this badge so the reconciler can rebuild or move it.
        _lastBadgeData   = data;
        _lastBadgeItemId = _curId;

        var text = _badgeTextFor(data, hasRatings);
        _lastBadgeText = text;

        // A real <button> with Jellyfin's `focusable` class so the TV remote's
        // D-pad / focus manager can reach it (a bare <span tabindex> was skipped
        // on webOS). Native buttons + `focusable` are what Jellyfin navigates.
        var badge = document.createElement('button');
        badge.type = 'button';
        badge.id = 'ir-page-badge';
        badge.className = 'ir-page-badge focusable' + (hasRatings ? '' : ' ir-page-badge-empty');
        badge.setAttribute('data-st-page-badge', '1');
        badge.title = hasRatings
            ? ('StarTrack · ' + data.totalRatings + ' rating' + (data.totalRatings !== 1 ? 's' : '') + ' · click to rate')
            : 'StarTrack · click to rate';
        if (hasRatings) {
            // [v1.6.2] (#8, locksoft) number in white (like the IMDb rating), star
            // and the StarTrack label in gold — reads clearer and more prominent.
            badge.innerHTML = '<span class="ir-pb-star">★</span> <span class="ir-pb-num">' + _fmtAvg(data.averageRating) + '</span>'
                + (_STARTRACK_CONFIG.compactMediaBadge ? ''
                    : ' <span class="ir-pb-label">StarTrack' + (data.totalRatings > 1 ? ' (' + data.totalRatings + ')' : '') + '</span>');
        } else {
            badge.textContent = text;
        }
        badge.setAttribute('tabindex', '0');
        badge.setAttribute('role', 'button');
        badge.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); badge.click(); } });
        badge.addEventListener('click', function (e) {
            // The badge lives OUTSIDE #ir-widget, so without stopPropagation this click
            // bubbles to the document outside-click handler and instantly closes the
            // panel the pill just opened — i.e. "click to rate does nothing" (#11).
            if (e && e.stopPropagation) e.stopPropagation();
            if (_el) { var p = _el.querySelector('.ir-pill'); if (p) p.click(); }
        });

        // #11 (locksoft): sit right before the native community rating so StarTrack
        // reads first. Scoped to the visible detail-header meta row so it can't latch
        // onto a rating inside a card elsewhere, or a hidden cached view. If the
        // native rating isn't found (e.g. supplied by a third-party plugin), fall through.
        // Which tier of anchor we ended up on is recorded on the element, so the
        // reconciler can tell "this is where it belongs" from "this is where it
        // landed because the native rating had not mounted yet".
        var ratingAnchor = scope.querySelector(_BADGE_RATING_ANCHOR);
        if (ratingAnchor && ratingAnchor.parentNode) {
            badge.style.cssText += ';display:inline-flex!important;margin-bottom:0!important;vertical-align:middle!important';
            badge.setAttribute('data-st-anchor', 'rating');
            ratingAnchor.parentNode.insertBefore(badge, ratingAnchor);
            return;
        }

        var placed = false;
        var anchors = ['.itemMiscInfo', '.mediaInfoItems', '.itemTags', '.externalLinks', '.itemExternalLinks', '.ratings'];
        for (var i = 0; i < anchors.length; i++) {
            var anchor = scope.querySelector(anchors[i]);
            if (anchor && anchor.parentNode) {
                badge.setAttribute('data-st-anchor', 'fallback');
                anchor.parentNode.insertBefore(badge, anchor);
                placed = true;
                break;
            }
        }
        if (!placed) setTimeout(function () { if (!document.getElementById('ir-page-badge')) upsertPageBadge(data); }, 1000);
    }

    // ── Widget DOM ────────────────────────────────────────────────────────

    var _el = null;

    // [#24, khutede] The Cloudflare fallback, explained properly.
    //
    // The old copy said only "paste your browser cookie header (must include
    // cf_clearance) and the matching User-Agent", which assumes the reader
    // already knows where a browser keeps its request headers. It also buried
    // the part that decides whether this can work at all: Cloudflare binds
    // cf_clearance to the User-Agent AND the public IP it was issued to, and it
    // is the SERVER that makes the request. Copy it from a phone on mobile data
    // or over a VPN and it is rejected no matter how carefully it was pasted —
    // which reads as "StarTrack is broken" rather than "this cannot work from
    // there".
    //
    // Rendered into both the small panel and the overlay, which carry the same
    // controls under different class prefixes.
    function buildCloudflareHelpHtml(prefix, hintClass) {
        var h = function (t) {
            return '<div class="' + hintClass + '" data-tr="' + t.replace(/"/g, '&quot;') + '">' + t + '</div>';
        };
        // [#24, khutede] Lead with the routes that work. The cookie paste is a
        // stopgap that fails for most people - Cloudflare pins the clearance to
        // the browser's IP and User-Agent and expires it within the hour - and
        // leading with it had a user paste it correctly, twice, and conclude
        // the plugin was broken. None of this is needed to IMPORT: that takes a
        // username. It is only sign-in, for pushing back, that is challenged.
        return '' +
            h('Only signing in is challenged, and only automatic push needs it. Importing from Letterboxd needs your username and nothing else.') +
            h('Sending your ratings back does not need a login either: "Download CSV for letterboxd.com/import" above works with no password, no cookies and no expiry, and it is the only route that works for accounts with two-factor authentication. If sign-in keeps failing, use it - it is the supported route, not a workaround.') +
            '<div class="ir-lb-cf-solver" hidden>' +
                h('\u2713 This server has FlareSolverr configured, which is what makes likes, Top 4 and "Sync everything" work. Try Verify login with the cookie boxes left EMPTY first - a stale cookie is worse than none.') +
            '</div>' +
            '<div class="ir-lb-cf-nosolver">' +
                h('Ask your admin to set a FlareSolverr URL (Dashboard \u2192 Plugins \u2192 StarTrack). It is what makes likes, Top 4 and "Sync everything" work, because those pages are fetched by its browser rather than by your server.') +
            '</div>' +
            h('Be warned that sign-in is the one thing no cookie reliably fixes: Cloudflare ties a clearance to the browser that earned it - its IP, its User-Agent and its TLS fingerprint - so a cookie that works in your browser can still be refused from a server, and the same goes for one FlareSolverr earned.') +
            h('No FlareSolverr? "Download CSV for letterboxd.com/import" above sends your ratings back with no password, no cookies and no expiry - and it is the only route that works for accounts with two-factor authentication.') +
            '<details class="ir-lb-cf-details"><summary data-tr="Paste browser cookies instead (stopgap)">Paste browser cookies instead (stopgap)</summary>' +
            '<ol class="ir-lb-steps">' +
                '<li data-tr="Open letterboxd.com and sign in, using a browser on the same network as this Jellyfin server.">Open letterboxd.com and sign in, using a browser on the same network as this Jellyfin server.</li>' +
                '<li data-tr="Press F12, open the Network tab, then reload the page.">Press F12, open the Network tab, then reload the page.</li>' +
                '<li data-tr="Click the first letterboxd.com request in the list.">Click the first letterboxd.com request in the list.</li>' +
                '<li data-tr="Under Request Headers, copy the whole Cookie value into the first box below.">Under Request Headers, copy the whole <code>Cookie</code> value into the first box below.</li>' +
                '<li data-tr="Copy the whole User-Agent value into the second box. It must be from the same browser.">Copy the whole <code>User-Agent</code> value into the second box. It must be from the same browser.</li>' +
                '<li data-tr="Save, then Verify login.">Save, then Verify login.</li>' +
            '</ol>' +
            '<input type="text" class="' + prefix + '-cookies" placeholder="cf_clearance=...; letterboxd.signed.in=..." />' +
            '<input type="text" class="' + prefix + '-ua" placeholder="Mozilla/5.0 ..." />' +
            h('The Cookie value must come from Request Headers, not the Cookies tab - the Cookies tab shows them one per row and pasting that back does not reconstruct the header.') +
            h('Same network matters: Cloudflare ties cf_clearance to the browser AND the public IP it was issued to, and the request is made by your server, not your browser. Cookies copied over mobile data or a VPN will be refused however carefully they are pasted.') +
            h('They also expire within the hour, so this is a stopgap rather than a setup step. If Verify login still fails with a correct paste, that is Cloudflare refusing the server rather than anything you did - use the CSV route instead.') +
            '</details>';
    }

    function buildStarInputHtml() {
        var h = '';
        for (var i = 1; i <= 5; i++) {
            // [v1.6.4] (#8, locksoft) Each whole star is focusable so a TV D-pad can
            // land on it; OK/Enter picks that many WHOLE stars (half-stars stay a
            // mouse/touch nicety). This is the "just 1–5 stars" flow he asked for.
            h += '<span class="ir-sw focusable" data-i="' + i + '" tabindex="0" role="button" aria-label="' + i + ' stars">' +
                    '<span class="ir-sl" data-v="' + (i - 0.5) + '"></span>' +
                    '<span class="ir-sr" data-v="' + i + '"></span>' +
                 '</span>';
        }
        return h;
    }

    function ensureEl() {
        if (_el && _el.isConnected) return _el;
        injectStyles();
        _el = document.createElement('div');
        _el.id = 'ir-widget';
        _el.innerHTML =
            '<div class="ir-pill focusable" tabindex="0" role="button" aria-label="Rate">' +
                '<span class="ir-star-icon">\u2606</span>' +
                '<span class="ir-avg-text" style="display:none"></span>' +
                '<span class="ir-label">Rate</span>' +
            '</div>' +
            '<div class="ir-panel">' +
                // Item rating view
                '<div class="ir-item-view">' +
                    '<div class="ir-ph">' +
                        '<span class="ir-big-star">\u2605</span>' +
                        '<span class="ir-big-avg">\u2013</span>' +
                        '<span class="ir-count">(0 ratings)</span>' +
                        // Watchlist + liked + favorite toggles live up here so
                        // they're visible even without clicking Save Rating
                        '<div class="ir-actions">' +
                            '<button class="ir-act ir-act-like" title="Like">\u2661</button>' +
                            '<button class="ir-act ir-act-watch" title="Add to watchlist">\u2606</button>' +
                            '<button class="ir-act ir-act-fav" title="Pin to Top 4 favorites">\u2605</button>' +
                            '<button class="ir-act ir-act-list" title="Add to a list">\u002b</button>' +
                        '</div>' +
                    '</div>' +
                    '<div class="ir-yr">' +
                        '<span class="ir-yl">Your rating:</span>' +
                        '<div class="ir-si">' + buildStarInputHtml() + '</div>' +
                        '<span class="ir-yc"></span>' +
                    '</div>' +
                    '<div class="ir-rev-wrap">' +
                        // The sheet is what goes full screen when the writer
                        // expands it; the wrap then becomes the dimmed backdrop.
                        '<div class="ir-rev-sheet" role="group">' +
                        '<div class="ir-rev-head">' +
                            '<img class="ir-rev-poster" alt="" style="display:none" />' +
                            '<div class="ir-rev-head-text">' +
                                '<span class="ir-rev-kicker">' + esc(tr('review.your_review', null, 'Your review')) + '</span>' +
                                '<span class="ir-rev-title"></span>' +
                                '<div class="ir-si ir-rev-si">' + buildStarInputHtml() + '</div>' +
                            '</div>' +
                            '<button type="button" class="ir-rev-close" title="' + esc(tr('review.collapse', null, 'Exit full screen')) + '" aria-label="' + esc(tr('review.collapse', null, 'Exit full screen')) + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' +
                        '</div>' +
                        // Letterboxd's formatting: the same tags its review box
                        // takes, so a review reads the same in both places.
                        '<div class="ir-rev-field">' +
                        '<div class="ir-rev-tools" role="toolbar">' +
                            '<button type="button" class="ir-rev-tool ir-rev-tool-b" data-rt="b" title="' + esc(tr('review.bold', null, 'Bold') + ' (Ctrl+B)') + '" aria-label="' + esc(tr('review.bold', null, 'Bold')) + '">B</button>' +
                            '<button type="button" class="ir-rev-tool ir-rev-tool-i" data-rt="i" title="' + esc(tr('review.italic', null, 'Italic') + ' (Ctrl+I)') + '" aria-label="' + esc(tr('review.italic', null, 'Italic')) + '">I</button>' +
                            '<button type="button" class="ir-rev-tool ir-rev-tool-q" data-rt="blockquote" title="' + esc(tr('review.quote', null, 'Quote')) + '" aria-label="' + esc(tr('review.quote', null, 'Quote')) + '">“</button>' +
                            '<button type="button" class="ir-rev-tool" data-rt="a" title="' + esc(tr('review.link', null, 'Link')) + '" aria-label="' + esc(tr('review.link', null, 'Link')) + '">' +
                                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/></svg>' +
                            '</button>' +
                            '<span class="ir-rev-tools-gap"></span>' +
                            '<button type="button" class="ir-rev-tool ir-rev-tool-pv" data-rt="preview" aria-pressed="false">' + esc(tr('review.preview', null, 'Preview')) + '</button>' +
                            '<button type="button" class="ir-rev-tool ir-rev-tool-full" data-rt="full" aria-pressed="false" title="' + esc(tr('review.expand', null, 'Write in full screen')) + '" aria-label="' + esc(tr('review.expand', null, 'Write in full screen')) + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="ir-ic-open" d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/><path class="ir-ic-close" d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg></button>' +
                        '</div>' +
                        '<div class="ir-rev-preview" style="display:none" data-empty="' + esc(tr('review.preview_empty', null, 'Nothing to preview yet.')) + '"></div>' +
                        '<textarea class="ir-rev" placeholder="' + esc(tr('ui.panel.review_placeholder', null, 'Add a review (optional)\u2026')) + '" maxlength="' + (_STARTRACK_CONFIG.maxReviewLength || 10000) + '" rows="4"></textarea>' +
                        '</div>' +
                        '<div class="ir-rev-draft" hidden>' +
                            '<span>' + esc(tr('review.draft_restored', null, 'Unsaved draft restored.')) + '</span>' +
                            '<button type="button" class="ir-rev-draft-x">' + esc(tr('review.draft_discard', null, 'Discard')) + '</button>' +
                        '</div>' +
                        '<div class="ir-rev-foot">' +
                            '<label class="ir-rev-spoil"><input type="checkbox" class="ir-rev-spoil-cb" /><span>' + esc(tr('review.contains_spoilers', null, 'Contains spoilers')) + '</span></label>' +
                            '<span class="ir-rev-hint">0 / ' + (_STARTRACK_CONFIG.maxReviewLength || 10000) + '</span>' +
                        '</div>' +
                        // Full screen only: Letterboxd's "Watched on" and one Save
                        // for the rating, the review and (when ticked) the diary.
                        '<div class="ir-rev-act">' +
                            '<label class="ir-rev-watched"><input type="checkbox" class="ir-rev-watched-cb" /><span>' + esc(tr('review.watched_on', null, 'Watched on')) + '</span></label>' +
                            '<input type="date" class="ir-rev-date" />' +
                            '<span class="ir-rev-msg" aria-live="polite"></span>' +
                            '<button type="button" class="ir-rev-save">' + esc(tr('review.save', null, 'Save')) + '</button>' +
                        '</div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="ir-submit-row">' +
                        '<button class="ir-submit">\u2605 Save Rating</button>' +
                        '<span class="ir-flash"></span>' +
                        '<button class="ir-rb" style="display:none">\u2715 <span class="ir-rb-label">Remove</span></button>' +
                    '</div>' +
                    // [v1.6.5] "Log a watch" — the verb StarTrack was missing.
                    // Rating something never created a diary entry, and the only
                    // other sources were playback completion and a Letterboxd
                    // import, so anything watched elsewhere could never be
                    // recorded. This is the manual bridge.
                    '<button class="ir-log-tb" data-tr="Log a watch">\ud83d\udcd6 Log a watch</button>' +
                    '<div class="ir-log-box" style="display:none">' +
                        '<div class="ir-log-row">' +
                            '<label class="ir-log-label" data-tr="Watched on">Watched on</label>' +
                            '<input type="date" class="ir-log-date" />' +
                        '</div>' +
                        // No rewatch checkbox: the server already knows whether
                        // this item has been logged before, so asking is both
                        // redundant and a chance for the user to get it wrong.
                        '<div class="ir-log-hint" data-tr="Rewatches are detected automatically.">Rewatches are detected automatically.</div>' +
                        '<div class="ir-log-row">' +
                            '<button class="ir-log-go" data-tr="Add to diary">Add to diary</button>' +
                            '<button type="button" class="ir-log-write">' + esc(tr('review.write_review', null, 'Write a review')) + '</button>' +
                            '<span class="ir-log-status"></span>' +
                        '</div>' +
                    '</div>' +
                    '<button class="ir-tb">Show all ratings \u25be</button>' +
                    '<div class="ir-list" style="display:none"></div>' +
                    // [#28, NSMY] Only the "recent" view could reach My Ratings, via
                    // "View all". From the rating view - where you actually are most of
                    // the time - the only way in was the sidebar link, which the newer
                    // Jellyfin layouts do not always show. So: a door on this side too.
                    '<button class="ir-myr-open-btn" title="Open My Ratings">★ <span data-tr="My Ratings">My Ratings</span></button>' +
                    '<button class="ir-lb-open-btn" title="Connect your Letterboxd account">\u2699 Letterboxd sync</button>' +
                    '<button class="ir-lang-btn" title="Change language">\ud83c\udf10 <span class="ir-lang-label">EN</span></button>' +
                    // [v1.6.2] (#8, locksoft) Rating size now lives in My Ratings -> Preferences
                    // (a single clear control matching the settings page), not a tiny footer icon.
                '</div>' +
                // Recent view
                '<div class="ir-recent-panel" style="display:none">' +
                    '<div class="ir-rec-title">' +
                        '<span>Your recent ratings</span>' +
                        '<button class="ir-rec-open-btn">View all \u2192</button>' +
                    '</div>' +
                    '<div class="ir-rec-list"></div>' +
                    '<button class="ir-lb-open-btn" title="Connect your Letterboxd account">\u2699 Letterboxd sync</button>' +
                    '<button class="ir-lang-btn" title="Change language">\ud83c\udf10 <span class="ir-lang-label">EN</span></button>' +
                '</div>' +
                // Letterboxd sync view (hidden by default, opens from gear icon)
                '<div class="ir-lb-view" style="display:none">' +
                    '<div class="ir-lb-header">' +
                        '<button class="ir-lb-back">\u2190</button>' +
                        '<span class="ir-lb-title">Letterboxd sync</span>' +
                    '</div>' +
                    '<div class="ir-lb-row">' +
                        '<label class="ir-lb-label">Your Letterboxd username</label>' +
                        '<input type="text" class="ir-lb-user" placeholder="e.g. davidehrlich" maxlength="32" />' +
                    '</div>' +
                    '<div class="ir-lb-row">' +
                        '<label class="ir-lb-check">' +
                            '<input type="checkbox" class="ir-lb-auto" />' +
                            '<span>Auto-sync new ratings hourly</span>' +
                        '</label>' +
                    '</div>' +
                    '<div class="ir-lb-btn-row">' +
                        '<button class="ir-lb-save">Save</button>' +
                        '<button class="ir-lb-sync">Sync now</button>' +
                        '<button class="ir-lb-fullsync" title="Import your entire Letterboxd history: every rating (including films rated but never logged) and every diary entry with its date, then watchlist, likes and Top 4. Safe to run again.">\u27f3 Sync everything</button>' +
                    '</div>' +
                    '<div class="ir-lb-sep"></div>' +
                    '<div class="ir-lb-csv-title">Import full history</div>' +
                    '<div class="ir-lb-csv-hint">' +
                        'Export your data from letterboxd.com \u2192 Settings \u2192 Import & Export, ' +
                        'then drop the <code>.zip</code> file here (or the <code>ratings.csv</code> from inside).' +
                    '</div>' +
                    '<div class="ir-lb-btn-row">' +
                        '<label class="ir-lb-upload">' +
                            '<input type="file" accept=".zip,.csv,application/zip,text/csv" class="ir-lb-file" />' +
                            '<span>Choose file</span>' +
                        '</label>' +
                    '</div>' +
                    '<div class="ir-lb-status"></div>' +

                    // ---- Write-back (v1.6.5) --------------------------------
                    // Import above needs only a username. Pushing back needs the
                    // account password, because Letterboxd has no public write
                    // API. The UI says so plainly rather than presenting it as a
                    // normal integration toggle.
                    '<div class="ir-lb-sep"></div>' +
                    '<div class="ir-lb-csv-title" data-tr="Send to Letterboxd">Send to Letterboxd</div>' +
                    '<div class="ir-lb-csv-hint" data-tr="Two ways to get your StarTrack ratings onto Letterboxd. The CSV needs no password and always works. Automatic push needs your Letterboxd password, because Letterboxd has no public API for writing.">' +
                        'Two ways to get your StarTrack ratings onto Letterboxd. The CSV needs no password and always works. ' +
                        'Automatic push needs your Letterboxd password, because Letterboxd has no public API for writing.' +
                    '</div>' +
                    '<div class="ir-lb-btn-row">' +
                        '<button class="ir-lb-csv" data-tr="Download CSV for letterboxd.com/import">Download CSV for letterboxd.com/import</button>' +
                    '</div>' +

                    '<div class="ir-lb-push-toggle-row">' +
                        '<label class="ir-lb-check">' +
                            '<input type="checkbox" class="ir-lb-push-on" />' +
                            '<span data-tr="Also push automatically (needs password)">Also push automatically (needs password)</span>' +
                        '</label>' +
                    '</div>' +

                    '<div class="ir-lb-push" style="display:none">' +
                        '<div class="ir-lb-warn" data-tr="StarTrack will store your Letterboxd password, encrypted, so it can sign in as you. Two-factor accounts cannot work this way - use the CSV instead.">' +
                            'StarTrack will store your Letterboxd password, encrypted, so it can sign in as you. ' +
                            'Two-factor accounts cannot work this way - use the CSV instead.' +
                        '</div>' +
                        '<div class="ir-lb-row">' +
                            '<label class="ir-lb-label" data-tr="Letterboxd password">Letterboxd password</label>' +
                            '<input type="password" class="ir-lb-pw" autocomplete="new-password" />' +
                        '</div>' +
                        '<div class="ir-lb-row">' +
                            '<label class="ir-lb-check"><input type="checkbox" class="ir-lb-p-ratings" checked /><span data-tr="Ratings">Ratings</span></label>' +
                            '<label class="ir-lb-check"><input type="checkbox" class="ir-lb-p-watched" checked /><span data-tr="Mark watched">Mark watched</span></label>' +
                            '<label class="ir-lb-check"><input type="checkbox" class="ir-lb-p-liked" checked /><span data-tr="Likes">Likes</span></label>' +
                            '<label class="ir-lb-check"><input type="checkbox" class="ir-lb-p-watchlist" /><span data-tr="Watchlist">Watchlist</span></label>' +
                            '<label class="ir-lb-check"><input type="checkbox" class="ir-lb-overwrite" /><span data-tr="Overwrite Letterboxd ratings">Overwrite Letterboxd ratings</span></label>' +
                        '</div>' +
                        '<div class="ir-lb-row">' +
                            '<label class="ir-lb-check">' +
                                '<input type="checkbox" class="ir-lb-p-diary" />' +
                                '<span data-tr="Log new watches to your diary (from now on)">Log new watches to your diary (from now on)</span>' +
                            '</label>' +
                            '<div class="ir-lb-csv-hint" data-tr="Diary entries cannot be edited by a later sync, so only films you rate from now on are logged. Your existing diary is left alone.">' +
                                'Diary entries cannot be edited by a later sync, so only films you rate from now on are logged. ' +
                                'Your existing diary is left alone.' +
                            '</div>' +
                        '</div>' +
                        '<details class="ir-lb-adv">' +
                            '<summary data-tr="Sign-in blocked by Cloudflare? Read this">Sign-in blocked by Cloudflare? Read this</summary>' +
                            buildCloudflareHelpHtml('ir-lb', 'ir-lb-csv-hint') +
                        '</details>' +
                        '<div class="ir-lb-btn-row">' +
                            '<button class="ir-lb-verify" data-tr="Verify login">Verify login</button>' +
                            '<button class="ir-lb-push-save" data-tr="Save">Save</button>' +
                            '<button class="ir-lb-push-now" data-tr="Push now">Push now</button>' +
                        '</div>' +
                        '<div class="ir-lb-push-status"></div>' +
                    '</div>' +
                '</div>' +
            '</div>';

        bindInteractions(_el);
        document.body.appendChild(_el);
        try { scrubTranslations(_el); } catch (e) {}
        try { applyConfigVisibility(); } catch (e) {}
        return _el;
    }

    // ── Overlay (My Ratings library) ──────────────────────────────────────

    var _overlay = null;
    var _overlayData = null; // merged array after metadata fetch
    var _sortKey = 'ratedAt-desc';
    var _activeTab = 'all'; // 'all' | 'Movie' | 'Series' | 'Season' | 'Episode' | 'Anime'
    var _overlayView = 'films'; // 'films' | 'watchlist' | 'liked' | 'diary' | 'reviews' | 'recs' | 'lists' | 'members' | 'member-profile'
    var _profileUserId = null;
    var _profileUserName = '';
    // Profile sub-state. _profileTab is the section being rendered inside
    // the profile view: 'overview' (default), 'followers', 'following',
    // 'all-watchlist', 'all-liked', 'all-diary'. _profileTopCat toggles the
    // Top 4 category sub-tab: 'all' | 'movies' | 'series' | 'anime'.
    var _profileTab = 'overview';
    var _profileTopCat = 'all';
    var _profileCache = null;       // last-loaded profile DTO
    var _profileMetaCache = null;   // last-built item meta map for that profile
    var _profileStatsCache = null;  // last-loaded heavy stats DTO (lazy)
    var _profileStatsForId = null;  // userId the stats cache was loaded for
    var _profileSubFilter = 'all';  // 'all' | 'movie' | 'series' | 'anime' for sub-page filters
    var _profileStarFilter = null;  // when set, sub-page shows ratings at this star value
    var _profileMediaTab = 'movie'; // active tab in the media-breakdown stats card
    var _profileSortBy = 'date-desc'; // 'date-desc' | 'date-asc' | 'year-desc' | 'year-asc' | 'stars-desc' | 'stars-asc' | 'len-desc' | 'len-asc' | 'title' for All Ratings page
    var _profileYearFilter = null;    // when set, year-detail sub-page shows that year's ratings
    var _profileYirYear = null;       // year shown on the Year in Review sub-page
    var _profileTimelineScope = 'all'; // 'all' | 'this-year' | 'last-year' | 'this-month'
    var _activityScope = 'following';  // 'following' | 'everyone'
    var _compareWith = null;           // userId we're comparing the viewer against
    var _compareData = null;           // last-loaded compare bundle
    var _profileExpandedYear = null;   // year number whose card is currently expanded
    var _membersSearchQ = '';       // current Members tab search query
    var _membersCache = [];         // last-loaded members list (for client-side search)
    var _searchQuery = '';
    var _starFilter = 'all'; // 'all' | '5' | '4.5' | ... | '0.5'
    var _favItemIds = [];
    var _recsPool = null;
    var _currentListId = null;
    var _watchlistScope = 'mine'; // 'mine' | 'everyone'
    var _watchlistUserFilter = ''; // empty = all users; otherwise the userName to show only
    var _everyoneUsers = []; // populated from /EveryonesWatchlist response

    // Defensive: every comparator returns a real number even for null/NaN
    // inputs, and falls back to a stable secondary sort by name so ties
    // never result in random ordering. The original ratedAt sort returned
    // NaN when ratedAt was null which made the whole sort look random.
    function tsOf(v) {
        if (!v) return 0;
        var d = new Date(v).getTime();
        return isNaN(d) ? 0 : d;
    }
    function nameCmp(a, b) {
        return (a.name || '').localeCompare(b.name || '');
    }
    var _sortFns = {
        'ratedAt-desc':   function (a, b) { return (tsOf(b.ratedAt) - tsOf(a.ratedAt)) || nameCmp(a, b); },
        'ratedAt-asc':    function (a, b) { return (tsOf(a.ratedAt) - tsOf(b.ratedAt)) || nameCmp(a, b); },
        'year-desc':      function (a, b) { return ((b.year || 0) - (a.year || 0)) || nameCmp(a, b); },
        'year-asc':       function (a, b) { return ((a.year || 0) - (b.year || 0)) || nameCmp(a, b); },
        'stars-desc':     function (a, b) { return ((b.stars || 0) - (a.stars || 0)) || nameCmp(a, b); },
        'stars-asc':      function (a, b) { return ((a.stars || 0) - (b.stars || 0)) || nameCmp(a, b); },
        'community-desc': function (a, b) { return ((b.communityRating || 0) - (a.communityRating || 0)) || nameCmp(a, b); },
        'community-asc':  function (a, b) { return ((a.communityRating || 0) - (b.communityRating || 0)) || nameCmp(a, b); },
        'runtime-desc':   function (a, b) { return ((b.runtime || 0) - (a.runtime || 0)) || nameCmp(a, b); },
        'runtime-asc':    function (a, b) { return ((a.runtime || 0) - (b.runtime || 0)) || nameCmp(a, b); }
    };

    function ensureOverlay() {
        if (_overlay && _overlay.isConnected) return _overlay;
        _overlay = document.createElement('div');
        _overlay.id = 'ir-overlay';
        _overlay.innerHTML =
            '<div class="ir-ov-topbar">' +
                '<div class="ir-ov-header">' +
                    '<h2 class="ir-ov-title"><span class="ir-ov-title-star">\u2605</span>My Ratings</h2>' +
                    '<span class="ir-ov-count"></span>' +
                    '<select class="ir-ov-sort">' +
                        '<option value="ratedAt-desc">Newest rated</option>' +
                        '<option value="ratedAt-asc">Oldest rated</option>' +
                        '<option value="year-desc">Film year \u2193</option>' +
                        '<option value="year-asc">Film year \u2191</option>' +
                        '<option value="stars-desc">My rating \u2193</option>' +
                        '<option value="stars-asc">My rating \u2191</option>' +
                        '<option value="community-desc">Avg rating \u2193</option>' +
                        '<option value="community-asc">Avg rating \u2191</option>' +
                        '<option value="runtime-desc">Length \u2193</option>' +
                        '<option value="runtime-asc">Length \u2191</option>' +
                    '</select>' +
                    '<select class="ir-ov-starfilter">' +
                        '<option value="all">All ratings</option>' +
                        '<option value="5">5\u2605 only</option>' +
                        '<option value="4.5">4.5\u2605 only</option>' +
                        '<option value="4">4\u2605 only</option>' +
                        '<option value="3.5">3.5\u2605 only</option>' +
                        '<option value="3">3\u2605 only</option>' +
                        '<option value="2.5">2.5\u2605 only</option>' +
                        '<option value="2">2\u2605 only</option>' +
                        '<option value="1.5">1.5\u2605 only</option>' +
                        '<option value="1">1\u2605 only</option>' +
                        '<option value="0.5">0.5\u2605 only</option>' +
                    '</select>' +
                    '<input type="text" class="ir-ov-search" placeholder="' + esc(tr('overlay.search_titles', null, 'Search titles\u2026')) + '" />' +
                    '<button class="ir-ov-export" title="Export ratings as Letterboxd-compatible CSV">\u21E9 Export</button>' +
                    '<button class="ir-ov-lb">\u2699 Letterboxd</button>' +
                    '<button class="ir-ov-szd" title="Push TV ratings to Serializd">\u2699 Serializd</button>' +
                    '<button class="ir-ov-es">⇄ External Sync</button>' +
                    '<button class="ir-ov-prefs" title="User preferences">\u2699 Preferences</button>' +
                    '<button class="ir-ov-close">\u2715 Close</button>' +
                '</div>' +
                // External Sync panel (collapsible, mirrors Letterboxd panel pattern)
                '<div class="ir-ov-es-panel" style="display:none">' +
                    '<div class="ir-ov-es-providers">' +
                        '<div class="ir-ov-es-provider" data-es-provider="Trakt">' +
                            '<div class="ir-ov-es-provider-head">' +
                                '<span class="ir-ov-es-provider-name">Trakt</span>' +
                                '<span class="ir-ov-es-badge ir-ov-es-badge-disconnected">Not connected</span>' +
                            '</div>' +
                            '<div class="ir-ov-es-meta"></div>' +
                            '<div class="ir-ov-es-error" style="display:none"></div>' +
                            '<div class="ir-ov-es-auth-box" style="display:none">' +
                                'Go to <a class="ir-ov-es-auth-link" href="#" target="_blank" rel="noopener"></a> and enter:<br>' +
                                '<span class="ir-ov-es-auth-code"></span>' +
                            '</div>' +
                            '<div class="ir-ov-es-controls">' +
                                '<select class="ir-ov-es-dir" title="Sync direction" style="display:none">' +
                                    '<option value="Off">Off</option>' +
                                    '<option value="ExportOnly">Export only</option>' +
                                    '<option value="ImportOnly">Import only</option>' +
                                    '<option value="TwoWay">Two-way</option>' +
                                '</select>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-sync" style="display:none">⇄ Sync now</button>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-backfill" style="display:none" title="Mark everything you have already watched in Jellyfin as watched on Trakt (one-off)">▣ Backfill watched</button>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-disc" style="display:none">Disconnect</button>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-conn">Connect Trakt</button>' +
                            '</div>' +
                            '<div class="ir-ov-es-status"></div>' +
                        '</div>' +
                        '<div class="ir-ov-es-provider" data-es-provider="Simkl">' +
                            '<div class="ir-ov-es-provider-head">' +
                                '<span class="ir-ov-es-provider-name">Simkl</span>' +
                                '<span class="ir-ov-es-badge ir-ov-es-badge-disconnected">Not connected</span>' +
                            '</div>' +
                            '<div class="ir-ov-es-meta"></div>' +
                            '<div class="ir-ov-es-error" style="display:none"></div>' +
                            '<div class="ir-ov-es-auth-box" style="display:none">' +
                                'Go to <a class="ir-ov-es-auth-link" href="#" target="_blank" rel="noopener"></a> and enter:<br>' +
                                '<span class="ir-ov-es-auth-code"></span>' +
                            '</div>' +
                            '<div class="ir-ov-es-controls">' +
                                '<select class="ir-ov-es-dir" title="Sync direction" style="display:none">' +
                                    '<option value="Off">Off</option>' +
                                    '<option value="ExportOnly">Export only</option>' +
                                    '<option value="ImportOnly">Import only</option>' +
                                    '<option value="TwoWay">Two-way</option>' +
                                '</select>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-sync" style="display:none">⇄ Sync now</button>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-backfill" style="display:none" title="Rebuild your Simkl history & ratings from Jellyfin with correct dates (one-off)">▣ Backfill watched</button>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-disc" style="display:none">Disconnect</button>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-conn">Connect Simkl</button>' +
                            '</div>' +
                            '<div class="ir-ov-es-status"></div>' +
                        '</div>' +
                        '<div class="ir-ov-es-provider" data-es-provider="Yamtrack">' +
                            '<div class="ir-ov-es-provider-head">' +
                                '<span class="ir-ov-es-provider-name">Yamtrack <span class="ir-ov-es-exp-tag">experimental</span></span>' +
                                '<span class="ir-ov-es-badge ir-ov-es-badge-disconnected">Not connected</span>' +
                            '</div>' +
                            '<div class="ir-ov-es-exp-note">Direct sync needs Yamtrack’s REST API (still in development). For now, use “⇩ Yamtrack CSV” below and import it in Yamtrack (Import → IMDb), or just import from your connected Trakt/Simkl.</div>' +
                            '<div class="ir-ov-es-meta"></div>' +
                            '<div class="ir-ov-es-error" style="display:none"></div>' +
                            '<div class="ir-ov-es-yamtrack-form" style="display:none">' +
                                '<input type="url" class="ir-ov-es-yamtrack-input ir-ov-es-yamtrack-url" placeholder="' + esc(tr('external_sync.yamtrack_baseurl_ph', null, 'Base URL (e.g. https://yamtrack.example.com)')) + '" />' +
                                '<input type="text" class="ir-ov-es-yamtrack-input ir-ov-es-yamtrack-token" placeholder="' + esc(tr('external_sync.yamtrack_token_ph', null, 'API token')) + '" autocomplete="off" />' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-conn ir-ov-es-ym-form-conn">Connect</button>' +
                            '</div>' +
                            '<div class="ir-ov-es-controls">' +
                                '<select class="ir-ov-es-dir" title="Sync direction" style="display:none">' +
                                    '<option value="Off">Off</option>' +
                                    '<option value="ExportOnly">Export only</option>' +
                                    '<option value="ImportOnly">Import only</option>' +
                                    '<option value="TwoWay">Two-way</option>' +
                                '</select>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-sync" style="display:none">⇄ Sync now</button>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-disc" style="display:none">Disconnect</button>' +
                                '<button class="ir-ov-es-btn ir-ov-es-btn-conn ir-ov-es-ym-main-conn" style="display:none">Connect Yamtrack</button>' +
                            '</div>' +
                            '<div class="ir-ov-es-status"></div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="ir-ov-es-io-row">' +
                        '<span class="ir-ov-es-io-label">Export / Import</span>' +
                        '<button class="ir-ov-es-btn ir-ov-es-btn-export-csv">⇩ CSV</button>' +
                        '<button class="ir-ov-es-btn ir-ov-es-btn-export-json">⇩ JSON</button>' +
                        '<button class="ir-ov-es-btn ir-ov-es-btn-export-imdb" title="IMDb-format CSV — import it into Yamtrack via &quot;Import from IMDb&quot;. Episodes and items with no IMDb id cannot be written to this format; you will be told how many were left out.">⇩ Yamtrack CSV</button>' +
                        '<label class="ir-ov-es-import-label" title="Accepts a StarTrack CSV or JSON export, or an IMDb ratings export (imdb.com → Your Ratings → Export). The format is detected from the file.">' +
                            '<input type="file" accept=".csv,.json,text/csv,application/json" class="ir-ov-es-import-file" />' +
                            '⇧ Import file' +
                        '</label>' +
                        '<span class="ir-ov-es-status ir-ov-es-io-status"></span>' +
                    '</div>' +
                '</div>' +
                // v1.2.0 — view selector (what kind of data to show)
                '<div class="ir-ov-views">' +
                    '<button class="ir-ov-view ir-ov-view-active" data-view="films">\u2605 Media</button>' +
                    '<button class="ir-ov-view" data-view="watchlist">\u2606 Watchlist</button>' +
                    '<button class="ir-ov-view" data-view="liked">\u2661 Liked</button>' +
                    '<button class="ir-ov-view" data-view="diary">\ud83d\udcd6 Diary</button>' +
                    '<button class="ir-ov-view" data-view="reviews">\u270d Reviews</button>' +
                    '<button class="ir-ov-view" data-view="activity">\ud83d\udce1 Activity</button>' +
                    '<button class="ir-ov-view" data-view="recs">\u2728 For you</button>' +
                    '<button class="ir-ov-view" data-view="lists">\ud83d\udcc3 Lists</button>' +
                    '<button class="ir-ov-view" data-view="members">\ud83d\udc65 Members</button>' +
                '</div>' +
                // Existing type tabs — still work as a sub-filter within each view
                '<div class="ir-ov-tabs">' +
                    '<button class="ir-ov-tab ir-ov-tab-active" data-tab="all">All</button>' +
                    '<button class="ir-ov-tab" data-tab="Movie">Movies</button>' +
                    '<button class="ir-ov-tab" data-tab="Series">TV Shows</button>' +
                    '<button class="ir-ov-tab" data-tab="Season">Seasons</button>' +
                    '<button class="ir-ov-tab" data-tab="Episode">Episodes</button>' +
                    '<button class="ir-ov-tab" data-tab="Anime">Anime</button>' +
                '</div>' +
                // Collapsible Letterboxd sync panel (inside the overlay topbar,
                // so it has its own styling separate from the small widget panel)
                '<div class="ir-ov-lb-panel" style="display:none">' +
                    '<div class="ir-ov-lb-row">' +
                        '<label class="ir-ov-lb-label">Letterboxd username</label>' +
                        '<input type="text" class="ir-ov-lb-user" placeholder="e.g. davidehrlich" maxlength="32" />' +
                        '<label class="ir-ov-lb-check"><input type="checkbox" class="ir-ov-lb-auto" /> Auto-sync hourly</label>' +
                        '<button class="ir-ov-lb-save">Save</button>' +
                        '<button class="ir-ov-lb-sync">Sync now</button>' +
                        '<button class="ir-ov-lb-fullsync" title="Import your entire Letterboxd history: every rating (including films rated but never logged) and every diary entry with its date, then watchlist, likes and Top 4. Safe to run again.">\u27f3 Sync everything</button>' +
                        '<button class="ir-ov-lb-diag">\ud83d\udd0d Diagnose</button>' +
                        '<button class="ir-ov-lb-scrapefav" title="Pull your Letterboxd Top 4 from your public profile page">\u2b50 Import Top 4</button>' +
                        '<button class="ir-ov-lb-clean">\ud83d\uddd1 Clean dead ratings</button>' +
                    '</div>' +
                    '<div class="ir-ov-lb-row">' +
                        '<label class="ir-ov-lb-upload">' +
                            '<input type="file" accept=".zip,.csv,application/zip,text/csv" class="ir-ov-lb-file" />' +
                            '<span>\u21E7 Upload Letterboxd export (ZIP or ratings.csv)</span>' +
                        '</label>' +
                        '<span class="ir-ov-lb-hint">Download your data from letterboxd.com \u2192 Settings \u2192 Import &amp; Export, then drop the ZIP here.</span>' +
                    '</div>' +
                    '<div class="ir-ov-lb-sep"></div>' +
                    '<div class="ir-ov-lb-row">' +
                        '<label class="ir-ov-lb-label" data-tr="Send to Letterboxd">Send to Letterboxd</label>' +
                        '<button class="ir-ov-lb-csv" data-tr="Download CSV for letterboxd.com/import">\u2b07 Download CSV for letterboxd.com/import</button>' +
                        '<label class="ir-ov-lb-check">' +
                            '<input type="checkbox" class="ir-ov-lb-push-on" /> ' +
                            '<span data-tr="Also push automatically (needs password)">Also push automatically (needs password)</span>' +
                        '</label>' +
                        '<span class="ir-ov-lb-hint" data-tr="The CSV needs no password and always works.">The CSV needs no password and always works.</span>' +
                    '</div>' +
                    '<div class="ir-ov-lb-push" style="display:none">' +
                        '<div class="ir-ov-lb-warn" data-tr="StarTrack will store your Letterboxd password, encrypted, so it can sign in as you. Two-factor accounts cannot work this way - use the CSV instead.">' +
                            'StarTrack will store your Letterboxd password, encrypted, so it can sign in as you. ' +
                            'Two-factor accounts cannot work this way - use the CSV instead.' +
                        '</div>' +
                        '<div class="ir-ov-lb-row">' +
                            '<label class="ir-ov-lb-label" data-tr="Letterboxd password">Letterboxd password</label>' +
                            '<input type="password" class="ir-ov-lb-pw" autocomplete="new-password" />' +
                            '<button class="ir-ov-lb-verify" data-tr="Verify login">Verify login</button>' +
                            '<button class="ir-ov-lb-push-save" data-tr="Save">Save</button>' +
                            '<button class="ir-ov-lb-push-now" data-tr="Push now">Push now</button>' +
                        '</div>' +
                        '<div class="ir-ov-lb-row">' +
                            '<label class="ir-ov-lb-check"><input type="checkbox" class="ir-ov-lb-p-ratings" checked /> <span data-tr="Ratings">Ratings</span></label>' +
                            '<label class="ir-ov-lb-check"><input type="checkbox" class="ir-ov-lb-p-watched" checked /> <span data-tr="Mark watched">Mark watched</span></label>' +
                            '<label class="ir-ov-lb-check"><input type="checkbox" class="ir-ov-lb-p-liked" checked /> <span data-tr="Likes">Likes</span></label>' +
                            '<label class="ir-ov-lb-check"><input type="checkbox" class="ir-ov-lb-p-watchlist" /> <span data-tr="Watchlist">Watchlist</span></label>' +
                            '<label class="ir-ov-lb-check"><input type="checkbox" class="ir-ov-lb-overwrite" /> <span data-tr="Overwrite Letterboxd ratings">Overwrite Letterboxd ratings</span></label>' +
                            '<label class="ir-ov-lb-check"><input type="checkbox" class="ir-ov-lb-p-diary" /> <span data-tr="Log new watches to your diary (from now on)">Log new watches to your diary (from now on)</span></label>' +
                            '<span class="ir-ov-lb-hint" data-tr="Diary entries cannot be edited by a later sync, so only films you rate from now on are logged. Your existing diary is left alone.">Diary entries cannot be edited by a later sync, so only films you rate from now on are logged. Your existing diary is left alone.</span>' +
                        '</div>' +
                        '<details class="ir-ov-lb-adv">' +
                            '<summary data-tr="Sign-in blocked by Cloudflare? Read this">Sign-in blocked by Cloudflare? Read this</summary>' +
                            buildCloudflareHelpHtml('ir-ov-lb', 'ir-ov-lb-hint') +
                        '</details>' +
                        '<div class="ir-ov-lb-push-status"></div>' +
                    '</div>' +
                    '<div class="ir-ov-lb-status"></div>' +
                '</div>' +
                '<div class="ir-ov-szd-panel" style="display:none">' +
                    '<div class="ir-ov-szd-warn">' + esc(tr('szd.intro', null,
                        'Serializd is television only, so this covers series, seasons and episodes. Films stay with Letterboxd.')) + '</div>' +
                    // Import first, and on its own row, because it is the half
                    // that needs no password. Burying it under the credentials
                    // would imply a password is required to use Serializd at all.
                    '<div class="ir-ov-szd-row">' +
                        '<label class="ir-ov-szd-label">' + esc(tr('szd.username', null, 'Serializd username')) + '</label>' +
                        '<input type="text" class="ir-ov-szd-username" autocomplete="off" maxlength="64" ' +
                            'name="startrack-serializd-username" data-lpignore="true" data-1p-ignore data-bwignore="true" ' +
                            'placeholder="e.g. yourname" />' +
                        '<label class="ir-ov-szd-check"><input type="checkbox" class="ir-ov-szd-import" /> <span>' + esc(tr('szd.import_enable', null, 'Import my diary hourly')) + '</span></label>' +
                        '<button class="ir-ov-szd-sync">' + esc(tr('szd.sync_btn', null, 'Sync now')) + '</button>' +
                    '</div>' +
                    '<div class="ir-ov-szd-row">' +
                        '<span class="ir-ov-szd-hint">' + esc(tr('szd.import_hint', null,
                            'Your diary is public, so importing needs your username only \u2014 no password.')) + '</span>' +
                    '</div>' +
                    '<div class="ir-ov-szd-sep"></div>' +
                    '<div class="ir-ov-szd-row">' +
                        '<label class="ir-ov-szd-check"><input type="checkbox" class="ir-ov-szd-on" /> <span>' + esc(tr('szd.enable', null, 'Also push my TV ratings to Serializd (needs password)')) + '</span></label>' +
                    '</div>' +
                    '<div class="ir-ov-szd-push" style="display:none">' +
                        '<div class="ir-ov-szd-warn">' + esc(tr('szd.push_warn', null,
                            'StarTrack will store your Serializd password, encrypted, so it can sign in as you. Serializd has no public API tokens, so there is no token-based alternative.')) + '</div>' +
                        '<div class="ir-ov-szd-row">' +
                            '<label class="ir-ov-szd-label">' + esc(tr('szd.email', null, 'Serializd email')) + '</label>' +
                            '<input type="email" class="ir-ov-szd-email" autocomplete="off" placeholder="you@example.com" />' +
                            '<input type="password" class="ir-ov-szd-pw" autocomplete="new-password" placeholder="' + esc(tr('szd.password', null, 'Serializd password')) + '" />' +
                            '<button class="ir-ov-szd-verify">' + esc(tr('lb.verify_btn', null, 'Verify login')) + '</button>' +
                            '<button class="ir-ov-szd-now">' + esc(tr('szd.push_btn', null, 'Push now')) + '</button>' +
                        '</div>' +
                        '<div class="ir-ov-szd-row">' +
                            '<label class="ir-ov-szd-check"><input type="checkbox" class="ir-ov-szd-series" checked /> <span>' + esc(tr('szd.series', null, 'Series ratings')) + '</span></label>' +
                            '<label class="ir-ov-szd-check"><input type="checkbox" class="ir-ov-szd-seasons" checked /> <span>' + esc(tr('szd.seasons', null, 'Season ratings')) + '</span></label>' +
                            '<label class="ir-ov-szd-check"><input type="checkbox" class="ir-ov-szd-episodes" /> <span>' + esc(tr('szd.episodes', null, 'Episode ratings')) + '</span></label>' +
                            '<label class="ir-ov-szd-check"><input type="checkbox" class="ir-ov-szd-reviews" /> <span>' + esc(tr('szd.reviews', null, 'Include written reviews')) + '</span></label>' +
                        '</div>' +
                        '<div class="ir-ov-szd-row">' +
                            '<span class="ir-ov-szd-hint">' + esc(tr('szd.reviews_hint', null,
                                'Serializd only keeps review text on a log entry, so a rating with a review becomes a log rather than a bare rating.')) + '</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="ir-ov-szd-row">' +
                        '<button class="ir-ov-szd-save">' + esc(tr('lb.save_btn', null, 'Save')) + '</button>' +
                    '</div>' +
                    '<div class="ir-ov-szd-status"></div>' +
                '</div>' +
            '</div>' +
            '<div class="ir-ov-inner">' +
                '<div class="ir-ov-body">' +
                    '<div class="ir-ov-favs" style="display:none">' +
                        '<div class="ir-ov-favs-title">\u2605 Your Top 4</div>' +
                        '<div class="ir-ov-favs-grid"></div>' +
                    '</div>' +
                    '<div class="ir-ov-grid-wrap"><div class="ir-ov-loading">Loading\u2026</div></div>' +
                '</div>' +
            '</div>';

        _overlay.querySelector('.ir-ov-close').addEventListener('click', function () { closeOverlay(); });
        var prefsBtn = _overlay.querySelector('.ir-ov-prefs');
        if (prefsBtn) prefsBtn.addEventListener('click', openUserPreferences);
        _overlay.querySelector('.ir-ov-sort').addEventListener('change', function (e) {
            _sortKey = e.target.value;
            if (_overlayData) renderOverlayGrid();
        });

        // v1.2.0 — search input
        var searchEl = _overlay.querySelector('.ir-ov-search');
        if (searchEl) {
            var searchDebounce;
            searchEl.addEventListener('input', function (e) {
                clearTimeout(searchDebounce);
                searchDebounce = setTimeout(function () {
                    _searchQuery = (e.target.value || '').trim();
                    if (_overlayData) renderOverlayGrid();
                }, 150);
            });
        }

        // v1.2.0 — view switcher
        _overlay.querySelectorAll('.ir-ov-view').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var v = btn.dataset.view;
                if (v === _overlayView) return;
                _overlayView = v;
                _currentListId = null; // leaving lists detail if we were in it
                _overlay.querySelectorAll('.ir-ov-view').forEach(function (b) { b.classList.remove('ir-ov-view-active'); });
                btn.classList.add('ir-ov-view-active');
                loadOverlayView();
            });
        });

        // v1.3.0 — star filter dropdown
        var starFilterEl = _overlay.querySelector('.ir-ov-starfilter');
        if (starFilterEl) {
            starFilterEl.addEventListener('change', function (e) {
                _starFilter = e.target.value;
                if (_overlayData) renderOverlayGrid();
            });
        }

        // v1.3.0 — export CSV
        var exportEl = _overlay.querySelector('.ir-ov-export');
        if (exportEl) {
            exportEl.addEventListener('click', function () {
                var auth = getAuth(); if (!auth) return;
                // Fetch with auth header, convert to blob, trigger download
                fetch(_ST_BASE + '/Plugins/StarTrack/ExportCsv', { headers: { Authorization: auth } })
                    .then(function (r) { return r.ok ? r.blob() : null; })
                    .then(function (blob) {
                        if (!blob) { alert('Export failed.'); return; }
                        var a = document.createElement('a');
                        var url = URL.createObjectURL(blob);
                        a.href = url;
                        a.download = 'startrack-ratings.csv';
                        document.body.appendChild(a);
                        a.click();
                        setTimeout(function () {
                            document.body.removeChild(a);
                            URL.revokeObjectURL(url);
                        }, 0);
                    });
            });
        }

        // ── Overlay Letterboxd panel wiring ─────────────────────────────
        var ovLbBtn    = _overlay.querySelector('.ir-ov-lb');
        var ovLbPanel  = _overlay.querySelector('.ir-ov-lb-panel');
        var ovLbUser   = _overlay.querySelector('.ir-ov-lb-user');
        var ovLbAuto   = _overlay.querySelector('.ir-ov-lb-auto');
        var ovLbSave   = _overlay.querySelector('.ir-ov-lb-save');
        var ovLbSync   = _overlay.querySelector('.ir-ov-lb-sync');
        var ovLbDiag   = _overlay.querySelector('.ir-ov-lb-diag');
        var ovLbClean  = _overlay.querySelector('.ir-ov-lb-clean');
        var ovLbScrape = _overlay.querySelector('.ir-ov-lb-scrapefav');
        var ovLbFile   = _overlay.querySelector('.ir-ov-lb-file');
        var ovLbStatus = _overlay.querySelector('.ir-ov-lb-status');

        // ---- write-back controls (v1.6.5) ----
        // Same endpoints as the popover copy; this panel is full width so the
        // controls sit on rows instead of stacking in a 320px column.
        var ovPushOn   = _overlay.querySelector('.ir-ov-lb-push-on');
        var ovPushBox  = _overlay.querySelector('.ir-ov-lb-push');
        var ovPushPw   = _overlay.querySelector('.ir-ov-lb-pw');
        var ovPushRat  = _overlay.querySelector('.ir-ov-lb-p-ratings');
        var ovPushWat  = _overlay.querySelector('.ir-ov-lb-p-watched');
        var ovPushLik  = _overlay.querySelector('.ir-ov-lb-p-liked');
        var ovPushDia  = _overlay.querySelector('.ir-ov-lb-p-diary');
        var ovPushWl   = _overlay.querySelector('.ir-ov-lb-p-watchlist');
        var ovPushOw   = _overlay.querySelector('.ir-ov-lb-overwrite');
        var ovPushCk   = _overlay.querySelector('.ir-ov-lb-cookies');
        var ovPushUa   = _overlay.querySelector('.ir-ov-lb-ua');
        var ovPushVer  = _overlay.querySelector('.ir-ov-lb-verify');
        var ovPushSave = _overlay.querySelector('.ir-ov-lb-push-save');
        var ovPushNow  = _overlay.querySelector('.ir-ov-lb-push-now');
        var ovPushStat = _overlay.querySelector('.ir-ov-lb-push-status');
        var ovPushCsv  = _overlay.querySelector('.ir-ov-lb-csv');

        function ovPushStatus(text, kind) {
            if (!ovPushStat) return;
            ovPushStat.textContent = text;
            ovPushStat.style.color = kind === 'ok' ? '#52b54b' : kind === 'err' ? '#ff8080' : 'rgba(255,255,255,.6)';
        }

        function ovPushDirection() {
            var importing = !!(ovLbAuto && ovLbAuto.checked);
            var pushing   = !!(ovPushOn && ovPushOn.checked);
            if (importing && pushing) return 3;
            if (pushing)              return 2;
            return 1;
        }

        function ovPushLoad() {
            apiLbGetAccount().then(function (a) {
                // A failed fetch used to fall through to a panel full of unticked
                // boxes, which reads as "my settings were wiped". They were not: the
                // server was busy or restarting and this one request did not get
                // through. Say that, instead of presenting blanks as the truth.
                if (!a) { ovLbShowStatus(tr('lb.load_failed', null, 'Could not load your Letterboxd settings just now (server busy?). Reload the page to try again.'), 'err', null); return; }
                if (ovPushOn)  ovPushOn.checked  = (a.direction === 2 || a.direction === 3);
                if (ovPushBox) ovPushBox.style.display = ovPushOn && ovPushOn.checked ? '' : 'none';
                if (ovPushRat) ovPushRat.checked = !!a.pushRatings;
                if (ovPushWat) ovPushWat.checked = !!a.pushWatched;
                if (ovPushLik) ovPushLik.checked = !!a.pushLiked;
                if (ovPushDia) ovPushDia.checked = !!a.pushDiary;
                if (ovPushWl)  ovPushWl.checked  = !!a.pushWatchlist;
                if (ovPushOw)  ovPushOw.checked  = !!a.overwriteRatings;
                if (ovPushUa)  ovPushUa.value    = a.userAgent || '';
                if (ovPushPw)  ovPushPw.placeholder = a.hasPassword
                    ? tr('lb.pw_saved', null, 'Saved - leave blank to keep') : '';
                if (a.lastPushError) ovPushStatus('\u2717 ' + a.lastPushError, 'err');
                else if (a.lastPushedAt) ovPushStatus(
                    tr('lb.last_pushed', null, 'Last pushed') + ' ' + timeAgo(a.lastPushedAt) +
                    (a.lastPushedCount ? ' \u2014 ' + a.lastPushedCount : ''), '');
                _lbApplySolverState(ovLbStatus && ovLbStatus.closest ? ovLbStatus.closest('.ir-ov-lb, .ir-ov-panel, .ir-ov') : null, a);
                var ovNote = _lbFeedsChallengedNote(a);
                if (ovNote && ovLbStatus) { ovLbStatus.textContent = '⚠ ' + ovNote; ovLbStatus.className = 'ir-ov-lb-status'; }
            });
        }

        function ovPushPayload() {
            var b = {
                direction:   ovPushDirection(),
                pushRatings: !!(ovPushRat && ovPushRat.checked),
                pushWatched: !!(ovPushWat && ovPushWat.checked),
                pushLiked:   !!(ovPushLik && ovPushLik.checked),
                pushDiary:     !!(ovPushDia && ovPushDia.checked),
                pushWatchlist:    !!(ovPushWl && ovPushWl.checked),
                overwriteRatings: !!(ovPushOw && ovPushOw.checked),
                pushReviews: false
            };
            if (ovPushPw && ovPushPw.value) b.password   = ovPushPw.value;
            if (ovPushCk && ovPushCk.value) b.rawCookies = ovPushCk.value;
            if (ovPushUa)                   b.userAgent  = ovPushUa.value || null;
            return b;
        }

        if (ovPushOn) ovPushOn.addEventListener('change', function () {
            if (ovPushBox) ovPushBox.style.display = ovPushOn.checked ? '' : 'none';
        });

        if (ovPushCsv) ovPushCsv.addEventListener('click', function () {
            var auth = getAuth(); if (!auth) return;
            ovPushStatus(tr('lb.building_csv', null, 'Building CSV\u2026'), '');
            fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/ExportCsv', { headers: { Authorization: auth } })
                .then(function (r) { return r.ok ? r.blob() : null; })
                .then(function (b) {
                    if (!b) { ovPushStatus('\u2717 ' + tr('lb.csv_failed', null, 'Could not build the CSV.'), 'err'); return; }
                    var url = URL.createObjectURL(b);
                    var a = document.createElement('a');
                    a.href = url; a.download = 'startrack-letterboxd.csv';
                    document.body.appendChild(a); a.click(); document.body.removeChild(a);
                    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
                    ovPushStatus('\u2713 ' + tr('lb.csv_ready', null, 'Downloaded - upload it at letterboxd.com/import'), 'ok');
                })
                .catch(function () { ovPushStatus('\u2717 ' + tr('lb.csv_failed', null, 'Could not build the CSV.'), 'err'); });
        });

        if (ovPushVer) ovPushVer.addEventListener('click', function () {
            ovPushVer.disabled = true;
            ovPushStatus(tr('lb.verifying', null, 'Checking sign-in\u2026'), '');
            apiLbVerify({
                username:   ovLbUser ? ovLbUser.value.trim() : '',
                password:   ovPushPw ? ovPushPw.value : '',
                rawCookies: ovPushCk ? ovPushCk.value : '',
                userAgent:  ovPushUa ? ovPushUa.value : ''
            }).then(function (r) {
                if (!r)        ovPushStatus('\u2717 ' + tr('lb.verify_failed', null, 'Could not reach Letterboxd.'), 'err');
                else if (r.ok) ovPushStatus('\u2713 ' + tr('lb.verify_ok', null, 'Signed in successfully.'), 'ok');
                else           ovPushStatus('\u2717 ' + (r.message || r.status), 'err');
            }).finally(function () { ovPushVer.disabled = false; });
        });

        if (ovPushSave) ovPushSave.addEventListener('click', function () {
            ovPushSave.disabled = true;
            ovPushStatus(tr('lb.saving', null, 'Saving\u2026'), '');
            apiLbSaveAccount(ovPushPayload()).then(function (r) {
                if (r.ok) {
                    ovPushStatus('\u2713 ' + tr('lb.saved', null, 'Saved'), 'ok');
                    if (ovPushPw) ovPushPw.value = '';
                    if (ovPushCk) ovPushCk.value = '';
                    ovPushLoad();
                } else {
                    ovPushStatus('\u2717 ' + (r.message || tr('lb.save_failed', null, 'Could not save.')), 'err');
                }
            }).finally(function () { ovPushSave.disabled = false; });
        });

        if (ovPushNow) ovPushNow.addEventListener('click', function () {
            ovPushNow.disabled = true;
            ovPushStatus(tr('lb.pushing', null, 'Pushing to Letterboxd\u2026'), '');
            apiLbPushNow().then(function (r) {
                if (!r) { ovPushStatus('\u2717 ' + tr('lb.push_failed', null, 'Push failed.'), 'err'); return; }
                if (r.error) { ovPushStatus('\u2717 ' + r.error, 'err'); return; }
                var parts = [];
                if (r.rated)        parts.push(r.rated + ' ' + tr('lb.n_rated', null, 'rated'));
                if (r.watched)      parts.push(r.watched + ' ' + tr('lb.n_watched', null, 'watched'));
                if (r.liked)        parts.push(r.liked + ' ' + tr('lb.n_liked', null, 'liked'));
                if (r.diaryEntries) parts.push(r.diaryEntries + ' ' + tr('lb.n_diary', null, 'diary'));
                if (r.watchlisted)  parts.push(r.watchlisted + ' ' + tr('lb.n_watchlisted', null, 'watchlisted'));
                if (r.keptRemote)   parts.push(r.keptRemote + ' ' + tr('lb.n_kept', null, 'kept from Letterboxd'));
                if (r.unmatched)    parts.push(r.unmatched + ' ' + tr('lb.n_unmatched', null, 'not on Letterboxd'));
                var msg = parts.length ? parts.join(', ') : tr('lb.nothing_to_push', null, 'Nothing new to push');
                if (r.remaining) msg += ' \u2014 ' + r.remaining + ' ' + tr('lb.n_remaining', null, 'left, continuing automatically');
                ovPushStatus('\u2713 ' + msg, 'ok');
            }).finally(function () { ovPushNow.disabled = false; });
        });

        // v1.5.13: Cleanup is admin-only on the server side (returns 403 to
        // non-admins). Hide the button for non-admins so they don't see a
        // broken control. Best-effort — defaults to hidden if the admin
        // query fails, since false-hiding is harmless and false-showing
        // produces a confusing 403.
        if (ovLbClean) {
            ovLbClean.style.display = 'none';
            try {
                if (window.ApiClient && typeof window.ApiClient.getCurrentUser === 'function') {
                    window.ApiClient.getCurrentUser().then(function (u) {
                        if (u && u.Policy && u.Policy.IsAdministrator) ovLbClean.style.display = '';
                    }).catch(function () { /* keep hidden */ });
                }
            } catch (e) { /* keep hidden */ }
        }

        function ovLbShowStatus(text, kind, unmatched) {
            if (!ovLbStatus) return;
            ovLbStatus.classList.remove('ir-ov-lb-ok', 'ir-ov-lb-err');
            var html = esc(text);
            if (unmatched && unmatched.length) {
                html += '<div class="ir-ov-lb-unmatched">' +
                        '<div class="ir-ov-lb-unmatched-title">' + unmatched.length + ' not in library (showing first ' + Math.min(unmatched.length, 100) + '):</div>' +
                        unmatched.slice(0, 100).map(function (t) { return esc(t); }).join('<br>') +
                        '</div>';
            }
            ovLbStatus.innerHTML = html;
            if (kind === 'ok')  ovLbStatus.classList.add('ir-ov-lb-ok');
            if (kind === 'err') ovLbStatus.classList.add('ir-ov-lb-err');
        }

        ovLbBtn.addEventListener('click', function () {
            var opening = ovLbPanel.style.display === 'none';
            ovLbPanel.style.display = opening ? 'block' : 'none';
            ovLbBtn.classList.toggle('ir-ov-lb-active', opening);
            if (opening) {
                ovLbShowStatus('', '', null);
                apiLbGetSettings().then(function (s) {
                    // A failed fetch used to fall through to blank boxes, which
                    // reads as "my settings were wiped". They were not — the
                    // server was busy or restarting. Say so, in the status line
                    // that is always visible, not one inside a collapsed section.
                    if (!s) { ovLbShowStatus(tr('lb.load_failed', null, 'Could not load your Letterboxd settings just now (server busy?). Reload the page to try again.'), 'err', null); return; }
                    ovLbUser.value = s.username || '';
                    ovLbAuto.checked = !!s.enableAutoSync;
                    if (s.lastSyncedAt) {
                        ovLbShowStatus(tr('lb.last_synced', null, 'Last synced') + ' ' + timeAgo(s.lastSyncedAt) +
                            (s.lastImportedCount ? ' \u2014 ' + s.lastImportedCount + ' ' + tr('lb.n_imported', null, 'imported') : '') +
                            (s.lastUnmatchedCount ? ', ' + s.lastUnmatchedCount + ' ' + tr('lb.n_not_in_library', null, 'not in library') : ''), '', null);
                    }
                });
                ovPushLoad();
            }
        });

        // ── Overlay Serializd panel wiring ──────────────────────────────
        // Deliberately a separate panel from Letterboxd's: the two cover
        // different halves of a library and sharing one panel would mean one
        // set of toggles that silently apply to only some of the items.
        var ovSzdBtn      = _overlay.querySelector('.ir-ov-szd');
        var ovSzdPanel    = _overlay.querySelector('.ir-ov-szd-panel');
        var ovSzdEmail    = _overlay.querySelector('.ir-ov-szd-email');
        var ovSzdUser     = _overlay.querySelector('.ir-ov-szd-username');
        var ovSzdImport   = _overlay.querySelector('.ir-ov-szd-import');
        var ovSzdSync     = _overlay.querySelector('.ir-ov-szd-sync');
        var ovSzdPushBox  = _overlay.querySelector('.ir-ov-szd-push');
        var ovSzdSeasons  = _overlay.querySelector('.ir-ov-szd-seasons');
        var ovSzdPw       = _overlay.querySelector('.ir-ov-szd-pw');
        var ovSzdOn       = _overlay.querySelector('.ir-ov-szd-on');
        var ovSzdSeries   = _overlay.querySelector('.ir-ov-szd-series');
        var ovSzdEpisodes = _overlay.querySelector('.ir-ov-szd-episodes');
        var ovSzdReviews  = _overlay.querySelector('.ir-ov-szd-reviews');
        var ovSzdVerify   = _overlay.querySelector('.ir-ov-szd-verify');
        var ovSzdSave     = _overlay.querySelector('.ir-ov-szd-save');
        var ovSzdNow      = _overlay.querySelector('.ir-ov-szd-now');
        var ovSzdStat     = _overlay.querySelector('.ir-ov-szd-status');

        function ovSzdStatus(text, kind) {
            if (!ovSzdStat) return;
            ovSzdStat.textContent = text;
            ovSzdStat.style.color = kind === 'ok' ? '#52b54b' : kind === 'err' ? '#ff8080' : 'rgba(255,255,255,.6)';
        }

        function ovSzdLoad() {
            return apiSzdGetAccount().then(function (a) {
                if (!a) return;
                if (ovSzdEmail)    ovSzdEmail.value      = a.email || '';
                if (ovSzdUser)     ovSzdUser.value       = a.username || '';
                if (ovSzdImport)   ovSzdImport.checked   = (a.direction === 1 || a.direction === 3);
                if (ovSzdOn)       ovSzdOn.checked       = (a.direction === 2 || a.direction === 3);
                if (ovSzdPushBox)  ovSzdPushBox.style.display = (ovSzdOn && ovSzdOn.checked) ? '' : 'none';
                if (ovSzdSeries)   ovSzdSeries.checked   = !!a.pushSeries;
                if (ovSzdSeasons)  ovSzdSeasons.checked  = !!a.pushSeasons;
                if (ovSzdEpisodes) ovSzdEpisodes.checked = !!a.pushEpisodes;
                if (ovSzdReviews)  ovSzdReviews.checked  = !!a.pushReviews;
                if (ovSzdPw)       ovSzdPw.placeholder   = a.hasPassword
                    ? tr('lb.pw_saved', null, 'Saved - leave blank to keep')
                    : tr('szd.password', null, 'Serializd password');

                // Only report on directions that are actually armed. A push
                // error left over from before the user switched to import-only
                // would otherwise sit there for good: there is no next push to
                // clear it.
                var imp = (a.direction === 1 || a.direction === 3);
                var exp = (a.direction === 2 || a.direction === 3);

                if (imp && a.lastSyncError)      ovSzdStatus('\u2717 ' + a.lastSyncError, 'err');
                else if (exp && a.lastPushError) ovSzdStatus('\u2717 ' + a.lastPushError, 'err');
                else {
                    var bits = [];
                    if (imp && a.lastSyncedAt) bits.push(tr('szd.last_imported', null, 'Last imported') + ' ' +
                        timeAgo(a.lastSyncedAt) + (a.lastImportedCount ? ' \u2014 ' + a.lastImportedCount : ''));
                    if (exp && a.lastPushedAt) bits.push(tr('lb.last_pushed', null, 'Last pushed') + ' ' +
                        timeAgo(a.lastPushedAt) + (a.lastPushedCount ? ' \u2014 ' + a.lastPushedCount : ''));
                    ovSzdStatus(bits.join('   \u00b7   '), '');
                }
            });
        }

        // 0 off, 1 import, 2 export, 3 both - the same numbering as the
        // Letterboxd panel so the two cannot drift apart.
        function ovSzdDirection() {
            var imp = !!(ovSzdImport && ovSzdImport.checked);
            var exp = !!(ovSzdOn && ovSzdOn.checked);
            if (imp && exp) return 3;
            if (exp)        return 2;
            if (imp)        return 1;
            return 0;
        }

        function ovSzdPayload() {
            var b = {
                email:        ovSzdEmail ? ovSzdEmail.value.trim() : '',
                username:     ovSzdUser ? ovSzdUser.value.trim() : '',
                direction:    ovSzdDirection(),
                pushSeries:   !!(ovSzdSeries && ovSzdSeries.checked),
                pushSeasons:  !!(ovSzdSeasons && ovSzdSeasons.checked),
                pushEpisodes: !!(ovSzdEpisodes && ovSzdEpisodes.checked),
                pushReviews:  !!(ovSzdReviews && ovSzdReviews.checked)
            };
            // Omitted rather than sent empty: an empty string CLEARS the
            // stored password, which is not what "save my toggles" means.
            if (ovSzdPw && ovSzdPw.value) b.password = ovSzdPw.value;
            return b;
        }

        if (ovSzdBtn && ovSzdPanel) ovSzdBtn.addEventListener('click', function () {
            var opening = ovSzdPanel.style.display === 'none';
            ovSzdPanel.style.display = opening ? 'block' : 'none';
            ovSzdBtn.classList.toggle('ir-ov-lb-active', opening);
            if (opening) ovSzdLoad();
        });

        if (ovSzdOn) ovSzdOn.addEventListener('change', function () {
            if (ovSzdPushBox) ovSzdPushBox.style.display = ovSzdOn.checked ? '' : 'none';
        });

        if (ovSzdSync) ovSzdSync.addEventListener('click', function () {
            ovSzdSync.disabled = true;
            ovSzdStatus(tr('szd.syncing', null, 'Reading your Serializd diary\u2026'), '');
            apiSzdSyncNow().then(function (r) {
                if (!r) { ovSzdStatus('\u2717 ' + tr('szd.sync_failed', null, 'Import failed.'), 'err'); return; }
                if (r.error) { ovSzdStatus('\u2717 ' + r.error, 'err'); return; }
                var parts = [];
                if (r.imported)  parts.push(r.imported + ' ' + tr('szd.n_imported', null, 'imported'));
                if (r.updated)   parts.push(r.updated + ' ' + tr('szd.n_updated', null, 'updated'));
                if (r.unmatched) parts.push(r.unmatched + ' ' + tr('szd.n_not_in_library', null, 'not in library'));
                // A tick means something was written. A run where every entry
                // was unmatched wrote nothing, and showing it as a success is
                // how "the import works" and "the import did nothing" end up
                // looking identical.
                var wrote = (r.imported || 0) + (r.updated || 0) > 0;
                ovSzdStatus((wrote ? '\u2713 ' : '') + (parts.length ? parts.join(', ')
                    : tr('szd.nothing_imported', null, 'Nothing new to import')), wrote ? 'ok' : '');
            }).finally(function () { ovSzdSync.disabled = false; });
        });

        if (ovSzdVerify) ovSzdVerify.addEventListener('click', function () {
            ovSzdVerify.disabled = true;
            ovSzdStatus(tr('lb.verifying', null, 'Checking sign-in\u2026'), '');
            apiSzdVerify({
                email:    ovSzdEmail ? ovSzdEmail.value.trim() : '',
                password: ovSzdPw ? ovSzdPw.value : ''
            }).then(function (r) {
                if (!r)        ovSzdStatus('\u2717 ' + tr('szd.verify_failed', null, 'Could not reach Serializd.'), 'err');
                else if (r.ok) ovSzdStatus('\u2713 ' + tr('lb.verify_ok', null, 'Signed in successfully.') +
                                           (r.username ? ' (' + r.username + ')' : ''), 'ok');
                else           ovSzdStatus('\u2717 ' + (r.message || r.status), 'err');
            }).finally(function () { ovSzdVerify.disabled = false; });
        });

        if (ovSzdSave) ovSzdSave.addEventListener('click', function () {
            ovSzdSave.disabled = true;
            ovSzdStatus(tr('lb.saving', null, 'Saving\u2026'), '');
            apiSzdSaveAccount(ovSzdPayload()).then(function (r) {
                if (r.ok) {
                    if (ovSzdPw) ovSzdPw.value = '';
                    // Confirm AFTER the reload, not before: ovSzdLoad paints the
                    // stored state over whatever is showing, so setting the
                    // message first meant it was never actually seen.
                    ovSzdLoad().then(function () {
                        ovSzdStatus('\u2713 ' + tr('lb.saved', null, 'Saved'), 'ok');
                    });
                } else {
                    ovSzdStatus('\u2717 ' + (r.message || tr('lb.save_failed', null, 'Could not save.')), 'err');
                }
            }).finally(function () { ovSzdSave.disabled = false; });
        });

        if (ovSzdNow) ovSzdNow.addEventListener('click', function () {
            ovSzdNow.disabled = true;
            ovSzdStatus(tr('szd.pushing', null, 'Pushing to Serializd\u2026'), '');
            apiSzdPushNow().then(function (r) {
                if (!r) { ovSzdStatus('\u2717 ' + tr('szd.push_failed', null, 'Push failed.'), 'err'); return; }
                if (r.error) { ovSzdStatus('\u2717 ' + r.error, 'err'); return; }
                var parts = [];
                if (r.series)    parts.push(r.series + ' ' + tr('szd.n_series', null, 'series'));
                if (r.seasons)   parts.push(r.seasons + ' ' + tr('szd.n_seasons', null, 'seasons'));
                if (r.episodes)  parts.push(r.episodes + ' ' + tr('szd.n_episodes', null, 'episodes'));
                if (r.unmatched) parts.push(r.unmatched + ' ' + tr('szd.n_unmatched', null, 'not on Serializd'));
                var msg = parts.length ? parts.join(', ') : tr('szd.nothing_to_push', null, 'Nothing new to push');
                if (r.remaining) msg += ' \u2014 ' + r.remaining + ' ' +
                    tr('lb.n_remaining', null, 'left, continuing automatically');
                ovSzdStatus('\u2713 ' + msg, 'ok');
            }).finally(function () { ovSzdNow.disabled = false; });
        });

        ovLbSave.addEventListener('click', function () {
            var u = (ovLbUser.value || '').trim();
            var auto = !!ovLbAuto.checked;
            if (auto && !u) { ovLbShowStatus('Enter your Letterboxd username first.', 'err', null); return; }
            ovLbSave.disabled = true;
            apiLbSaveSettings(u, auto).then(function (ok) {
                ovLbSave.disabled = false;
                ovLbShowStatus(ok ? 'Saved.' : 'Save failed.', ok ? 'ok' : 'err', null);
            });
        });

        // Defensive accessor: Jellyfin's JSON naming policy may be either
        // camelCase or PascalCase — handle both.
        function lbPick(o, cc, pc) {
            if (!o) return undefined;
            if (o[cc] !== undefined) return o[cc];
            if (o[pc] !== undefined) return o[pc];
            return undefined;
        }

        function lbResultMsg(r, verb) {
            var imported  = lbPick(r, 'imported', 'Imported') || 0;
            var updated   = lbPick(r, 'updated', 'Updated') || 0;
            var unmatched = lbPick(r, 'unmatched', 'Unmatched') || 0;
            var ambiguous = lbPick(r, 'ambiguous', 'Ambiguous') || 0;
            var libCount  = lbPick(r, 'libraryMovieCount', 'LibraryMovieCount');

            var resolved  = lbPick(r, 'pendingResolved', 'PendingResolved') || 0;

            var parts = ['Imported ' + imported];
            if (updated)   parts.push('updated ' + updated);
            if (resolved)  parts.push('applied ' + resolved + ' now in library');
            if (unmatched) parts.push(unmatched + ' not in library');
            if (ambiguous) parts.push(ambiguous + ' ambiguous');
            var libPart = libCount != null
                ? ' (library has ' + libCount + ' movie' + (libCount !== 1 ? 's' : '') + ')'
                : '';
            return parts.join(', ') + '.' + libPart;
        }

        var ovLbFull = _overlay.querySelector('.ir-ov-lb-fullsync');
        if (ovLbFull) ovLbFull.addEventListener('click', function () { runLbFullSync(ovLbFull, function (t, k) { ovLbShowStatus(t, k, null); }); });
        ovLbSync.addEventListener('click', function () {
            if (!(ovLbUser.value || '').trim()) {
                ovLbShowStatus('Save a Letterboxd username first.', 'err', null); return;
            }
            ovLbSync.disabled = true;
            ovLbShowStatus('Syncing from Letterboxd\u2026', '', null);
            apiLbSyncNow().then(function (r) {
                ovLbSync.disabled = false;
                if (!r) { ovLbShowStatus('Sync failed.', 'err', null); return; }
                var err = lbPick(r, 'error', 'Error');
                if (err) { ovLbShowStatus(err, 'err', null); return; }
                var imported = lbPick(r, 'imported', 'Imported') || 0;
                var updated  = lbPick(r, 'updated', 'Updated') || 0;
                // [#25] Rows the retry applied count as "something happened" too.
                // The feed can be idle while films arriving in the library resolve
                // a backlog, and reporting "nothing new" over the top of ratings
                // that just landed reads as a failure.
                var total = imported + updated + (lbPick(r, 'pendingResolved', 'PendingResolved') || 0);
                var msg = total > 0 ? lbResultMsg(r, 'sync') : 'Nothing new on Letterboxd right now.';
                ovLbShowStatus(msg, 'ok', lbPick(r, 'unmatchedTitles', 'UnmatchedTitles'));
                if (_overlay.classList.contains('ir-ov-open')) loadMyRatings();
            });
        });

        if (ovLbScrape) {
            ovLbScrape.addEventListener('click', function () {
                if (!(ovLbUser.value || '').trim()) {
                    ovLbShowStatus('Save a Letterboxd username first.', 'err', null); return;
                }
                ovLbScrape.disabled = true;
                ovLbShowStatus('Fetching your Letterboxd profile\u2026', '', null);
                apiScrapeFavorites().then(function (r) {
                    ovLbScrape.disabled = false;
                    if (!r) { ovLbShowStatus('Could not reach Letterboxd.', 'err', null); return; }
                    if (r.error) { ovLbShowStatus(r.error, 'err', null); return; }
                    var n = r.imported || 0;
                    if (n === 0) {
                        ovLbShowStatus('No favorites found on your profile, or none of them matched your library.', 'err', null);
                    } else {
                        ovLbShowStatus('Set ' + n + ' favorite' + (n !== 1 ? 's' : '') + ' from your Letterboxd profile.', 'ok', null);
                    }
                    if (_overlay.classList.contains('ir-ov-open') && _overlayView === 'films') refreshFavoritesRow();
                });
            });
        }

        if (ovLbClean) {
            ovLbClean.addEventListener('click', function () {
                if (!window.confirm(
                    'Clean dead ratings?\n\n' +
                    'This deletes any StarTrack rating whose underlying library item ' +
                    'no longer has a valid file on disk (zombie entries left over from ' +
                    'dead hard drives). Existing ratings that still resolve to a real ' +
                    'file are untouched. This cannot be undone.')) return;
                ovLbClean.disabled = true;
                ovLbShowStatus('Scanning ratings for dead items\u2026', '', null);
                apiLbCleanup().then(function (r) {
                    ovLbClean.disabled = false;
                    if (!r) { ovLbShowStatus('Cleanup failed.', 'err', null); return; }
                    var err = lbPick(r, 'error', 'Error');
                    if (err) { ovLbShowStatus('Cleanup error: ' + err, 'err', null); return; }
                    var delItems  = lbPick(r, 'deletedItems', 'DeletedItems') || 0;
                    var delRow    = lbPick(r, 'deletedRatings', 'DeletedRatings') || 0;
                    var totalItem = lbPick(r, 'totalItems', 'TotalItems') || 0;
                    var msg = delItems > 0
                        ? 'Cleaned up ' + delRow + ' rating' + (delRow !== 1 ? 's' : '') +
                          ' across ' + delItems + ' dead item' + (delItems !== 1 ? 's' : '') +
                          ' (out of ' + totalItem + ' rated items).'
                        : 'No dead ratings found. All ' + totalItem + ' rated items resolve to living library entries.';
                    ovLbShowStatus(msg, 'ok', null);
                    if (_overlay.classList.contains('ir-ov-open')) loadMyRatings();
                });
            });
        }

        if (ovLbDiag) {
            // Defensive accessor: Jellyfin may serialize our DTO in either
            // camelCase or PascalCase depending on host config. Try both.
            function pick(obj, camel, pascal) {
                if (!obj) return undefined;
                if (obj[camel]  !== undefined) return obj[camel];
                if (obj[pascal] !== undefined) return obj[pascal];
                return undefined;
            }

            ovLbDiag.addEventListener('click', function () {
                ovLbDiag.disabled = true;
                ovLbShowStatus('Running library diagnostic\u2026', '', null);
                apiLbDiagnose().then(function (d) {
                    ovLbDiag.disabled = false;
                    if (!d) { ovLbShowStatus('Diagnose failed — check server logs for StarTrack errors.', 'err', null); return; }
                    var err = pick(d, 'error', 'Error');
                    if (err) { ovLbShowStatus('Diagnose error: ' + err, 'err', null); return; }

                    var count     = pick(d, 'libraryMovieCount', 'LibraryMovieCount') || 0;
                    var unique    = pick(d, 'uniqueNormalizedTitles', 'UniqueNormalizedTitles') || 0;
                    var zombies   = pick(d, 'zombiesFiltered', 'ZombiesFiltered') || 0;
                    var fallback  = pick(d, 'usedFallbackQuery', 'UsedFallbackQuery') || false;
                    var samples   = pick(d, 'sampleMovies', 'SampleMovies') || [];

                    var msg = 'Library query returned ' + count + ' living movie' + (count !== 1 ? 's' : '') + '.';
                    if (zombies > 0) {
                        msg += ' Filtered out ' + zombies + ' zombie item' + (zombies !== 1 ? 's' : '') +
                               ' with missing files (dead drive leftovers).';
                    }
                    if (unique && unique !== count) {
                        var dup = count - unique;
                        msg += ' ' + unique + ' unique normalized titles (' + dup + ' duplicate copies remain).';
                    }
                    if (fallback) msg += ' (Used fallback query path.)';
                    if (count === 0) {
                        msg += ' The library query is returning zero movies — StarTrack cannot see your library.' +
                               ' Check that your library folders have the "Movies" content type and a completed scan.';
                    }

                    var sampleText = samples.map(function (m) {
                        var orig = pick(m, 'originalTitle', 'OriginalTitle') || '';
                        var norm = pick(m, 'normalizedTitle', 'NormalizedTitle') || '(empty)';
                        var yr   = pick(m, 'year', 'Year');
                        return orig + (yr ? ' (' + yr + ')' : '') + '  →  ' + norm;
                    });
                    var html = esc(msg);
                    if (sampleText.length) {
                        html += '<div class="ir-ov-lb-unmatched">' +
                                '<div class="ir-ov-lb-unmatched-title">First ' + sampleText.length + ' library movies (original → normalized):</div>' +
                                sampleText.map(function (t) { return esc(t); }).join('<br>') +
                                '</div>';
                    }
                    ovLbStatus.classList.remove('ir-ov-lb-ok', 'ir-ov-lb-err');
                    if (count > 0) ovLbStatus.classList.add('ir-ov-lb-ok');
                    else           ovLbStatus.classList.add('ir-ov-lb-err');
                    ovLbStatus.innerHTML = html;
                });
            });
        }

        ovLbFile.addEventListener('change', function () {
            var file = ovLbFile.files && ovLbFile.files[0];
            if (!file) return;
            if (file.size > 5 * 1024 * 1024) {
                ovLbShowStatus('File is too large (max 5 MB).', 'err', null);
                ovLbFile.value = ''; return;
            }
            ovLbShowStatus('Importing ' + file.name + '\u2026', '', null);
            var reader = new FileReader();
            reader.onload = function () {
                apiLbImportBytes(reader.result, file.name).then(function (r) {
                    ovLbFile.value = '';
                    if (!r) { ovLbShowStatus('Import failed.', 'err', null); return; }
                    var err = lbPick(r, 'error', 'Error');
                    var unmatched = lbPick(r, 'unmatchedTitles', 'UnmatchedTitles');
                    if (err) { ovLbShowStatus(err, 'err', unmatched); return; }
                    ovLbShowStatus(lbResultMsg(r, 'import'), 'ok', unmatched);
                    if (_overlay.classList.contains('ir-ov-open')) loadMyRatings();
                });
            };
            reader.onerror = function () { ovLbShowStatus('Could not read file.', 'err', null); };
            reader.readAsArrayBuffer(file);
        });
        // ── Overlay External Sync panel wiring ──────────────────────────
        (function () {
            var esBtn   = _overlay.querySelector('.ir-ov-es');
            var esPanel = _overlay.querySelector('.ir-ov-es-panel');
            if (!esBtn || !esPanel) return;

            // Provider cards — keyed by data-es-provider
            var _esStatus = {};       // { provider: { connected, direction, lastSyncedAt, lastError, ... } }
            var _esPollTimers = {};   // device-auth polling timers

            function esPick(o, cc, pc) {
                if (!o) return undefined;
                if (o[cc] !== undefined) return o[cc];
                if (o[pc] !== undefined) return o[pc];
                return undefined;
            }

            function esDirLabel(dir) {
                switch (dir) {
                    case 'TwoWay':     return tr('external_sync.dir_two_way', null, 'Two-way');
                    case 'ExportOnly': return tr('external_sync.dir_export_only', null, 'Export only');
                    case 'ImportOnly': return tr('external_sync.dir_import_only', null, 'Import only');
                    default:           return tr('external_sync.dir_off', null, 'Off');
                }
            }

            function esFormatMeta(s) {
                var parts = [];
                var dir = esPick(s, 'direction', 'Direction') || 'Off';
                if (dir && dir !== 'Off') parts.push(tr('external_sync.meta_direction', null, 'Direction:') + ' ' + esDirLabel(dir));
                var last = esPick(s, 'lastSyncedAt', 'LastSyncedAt');
                if (last) parts.push(tr('external_sync.meta_last_sync', null, 'Last sync:') + ' ' + timeAgo(last));
                var pushed = esPick(s, 'lastPushed', 'LastPushed');
                var pulled = esPick(s, 'lastPulled', 'LastPulled');
                if (pushed != null || pulled != null) {
                    var io = [];
                    if (pushed != null) io.push(tr('external_sync.meta_pushed', { n: pushed }, 'pushed {n}'));
                    if (pulled != null) io.push(tr('external_sync.meta_pulled', { n: pulled }, 'pulled {n}'));
                    parts.push(io.join(', '));
                }
                return parts.join(' · ');
            }

            function esRenderCard(card, s) {
                var provider  = card.getAttribute('data-es-provider');
                var connected = esPick(s, 'connected', 'Connected') || false;
                var dir       = esPick(s, 'direction', 'Direction') || 'Off';
                var lastErr   = esPick(s, 'lastError', 'LastError') || '';

                var badge    = card.querySelector('.ir-ov-es-badge');
                var metaEl   = card.querySelector('.ir-ov-es-meta');
                var errEl    = card.querySelector('.ir-ov-es-error');
                var authBox  = card.querySelector('.ir-ov-es-auth-box');
                var dirSel   = card.querySelector('.ir-ov-es-dir');
                var syncBtn  = card.querySelector('.ir-ov-es-btn-sync');
                var backfillBtn = card.querySelector('.ir-ov-es-btn-backfill');
                var discBtn  = card.querySelector('.ir-ov-es-btn-disc');
                var connBtn  = card.querySelector('.ir-ov-es-btn-conn:not(.ir-ov-es-ym-form-conn):not(.ir-ov-es-ym-main-conn),.ir-ov-es-btn-conn.ir-ov-es-ym-main-conn');
                var ymForm   = card.querySelector('.ir-ov-es-yamtrack-form');
                var statusEl = card.querySelector('.ir-ov-es-status');

                // Badge
                if (badge) {
                    badge.textContent = connected ? tr('external_sync.badge_connected', null, 'Connected') : tr('external_sync.badge_disconnected', null, 'Not connected');
                    badge.className = 'ir-ov-es-badge ' + (connected ? 'ir-ov-es-badge-connected' : 'ir-ov-es-badge-disconnected');
                }

                // Meta info
                if (metaEl) metaEl.innerHTML = connected ? esc(esFormatMeta(s)) : '';

                // Error
                if (errEl) {
                    errEl.textContent = lastErr || '';
                    errEl.style.display = lastErr ? '' : 'none';
                }

                // Auth box — hide when rendering status (only shown during active auth flow)
                if (authBox) authBox.style.display = 'none';

                // Direction dropdown — only when connected
                if (dirSel) {
                    dirSel.style.display = connected ? '' : 'none';
                    if (connected) {
                        for (var i = 0; i < dirSel.options.length; i++) {
                            dirSel.options[i].selected = (dirSel.options[i].value === dir);
                        }
                    }
                }

                // Sync / Disconnect — only when connected
                if (syncBtn) syncBtn.style.display = connected ? '' : 'none';
                if (backfillBtn) backfillBtn.style.display = connected ? '' : 'none';
                if (discBtn) discBtn.style.display = connected ? '' : 'none';

                // Connect button / Yamtrack form — only when NOT connected
                if (provider === 'Yamtrack') {
                    if (ymForm) ymForm.style.display = connected ? 'none' : '';
                    var ymMainConn = card.querySelector('.ir-ov-es-ym-main-conn');
                    if (ymMainConn) ymMainConn.style.display = 'none'; // form-conn is the entry point
                    var ymFormConn = card.querySelector('.ir-ov-es-ym-form-conn');
                    if (ymFormConn) ymFormConn.style.display = connected ? 'none' : '';
                } else {
                    var mainConn = card.querySelector('.ir-ov-es-btn-conn:not(.ir-ov-es-ym-form-conn):not(.ir-ov-es-ym-main-conn)');
                    if (mainConn) mainConn.style.display = connected ? 'none' : '';
                }

                // Clear status
                if (statusEl) {
                    statusEl.className = 'ir-ov-es-status';
                    statusEl.textContent = '';
                }
            }

            function esShowStatus(card, text, kind) {
                var el = card.querySelector('.ir-ov-es-status');
                if (!el) return;
                el.className = 'ir-ov-es-status ir-ov-es-vis' + (kind === 'ok' ? ' ir-ov-es-ok' : kind === 'err' ? ' ir-ov-es-err' : '');
                el.textContent = text;
            }

            function esLoadStatus() {
                apiEsGetStatus().then(function (arr) {
                    if (!arr) return;
                    arr.forEach(function (s) {
                        var p = esPick(s, 'provider', 'Provider') || '';
                        // The Status API returns lowercase provider names ("trakt"),
                        // but the cards use capitalized data-es-provider ("Trakt").
                        // Match case-insensitively, then key the cache by the card's
                        // own provider name so downstream lookups stay consistent.
                        var card = esPanel.querySelector('[data-es-provider="' + p + '"]');
                        if (!card) {
                            var cards = esPanel.querySelectorAll('[data-es-provider]');
                            for (var i = 0; i < cards.length; i++) {
                                if ((cards[i].getAttribute('data-es-provider') || '').toLowerCase() === p.toLowerCase()) { card = cards[i]; break; }
                            }
                        }
                        _esStatus[card ? card.getAttribute('data-es-provider') : p] = s;
                        if (card) esRenderCard(card, s);
                    });
                });
            }

            // Toggle panel open/close
            esBtn.addEventListener('click', function () {
                var opening = esPanel.style.display === 'none';
                esPanel.style.display = opening ? 'block' : 'none';
                esBtn.classList.toggle('ir-ov-es-active', opening);
                if (opening) esLoadStatus();
            });

            // Wire up each provider card
            esPanel.querySelectorAll('.ir-ov-es-provider').forEach(function (card) {
                var provider = card.getAttribute('data-es-provider');
                var authBox  = card.querySelector('.ir-ov-es-auth-box');
                var authLink = card.querySelector('.ir-ov-es-auth-link');
                var authCode = card.querySelector('.ir-ov-es-auth-code');
                var dirSel   = card.querySelector('.ir-ov-es-dir');
                var syncBtn  = card.querySelector('.ir-ov-es-btn-sync');
                var backfillBtn = card.querySelector('.ir-ov-es-btn-backfill');
                var discBtn  = card.querySelector('.ir-ov-es-btn-disc');

                // Direction change
                if (dirSel) {
                    dirSel.addEventListener('change', function () {
                        var dir = dirSel.value;
                        apiEsSetDirection(provider, dir).then(function (ok) {
                            esShowStatus(card, ok ? 'Direction saved.' : 'Failed to save direction.', ok ? 'ok' : 'err');
                        });
                    });
                }

                // Sync now
                if (syncBtn) {
                    syncBtn.addEventListener('click', function () {
                        syncBtn.disabled = true;
                        esShowStatus(card, 'Syncing…', '');
                        apiEsSync(provider).then(function (r) {
                            syncBtn.disabled = false;
                            if (!r) { esShowStatus(card, 'Sync failed.', 'err'); return; }
                            var err = esPick(r, 'error', 'Error');
                            if (err) { esShowStatus(card, err, 'err'); return; }
                            var pushed  = esPick(r, 'pushed', 'Pushed') || 0;
                            var pulled  = esPick(r, 'pulled', 'Pulled') || 0;
                            var skipped = esPick(r, 'skipped', 'Skipped') || 0;
                            esShowStatus(card, 'Done: pushed ' + pushed + ', pulled ' + pulled + ', skipped ' + skipped + '.', 'ok');
                            esLoadStatus();
                        });
                    });
                }

                // Backfill watched (one-off: push Jellyfin played-state to the service)
                if (backfillBtn) {
                    backfillBtn.addEventListener('click', function () {
                        if (!window.confirm(tr('external_sync.backfill_confirm', null,
                            'Mark everything you have already watched in Jellyfin as watched on Trakt? This is a one-off backfill.'))) return;
                        backfillBtn.disabled = true;
                        esShowStatus(card, tr('external_sync.backfill_running', null, 'Backfilling watched history…'), '');
                        apiEsBackfill(provider).then(function (r) {
                            backfillBtn.disabled = false;
                            if (!r) { esShowStatus(card, 'Backfill failed.', 'err'); return; }
                            var err = esPick(r, 'error', 'Error');
                            if (err) { esShowStatus(card, err, 'err'); return; }
                            var marked = esPick(r, 'marked', 'Marked') || 0;
                            var played = esPick(r, 'played', 'Played') || 0;
                            esShowStatus(card, tr('external_sync.backfill_done', { marked: marked, played: played },
                                'Backfilled: {marked} newly marked watched ({played} played in Jellyfin).'), 'ok');
                            esLoadStatus();
                        });
                    });
                }

                // Disconnect
                if (discBtn) {
                    discBtn.addEventListener('click', function () {
                        if (!window.confirm('Disconnect ' + provider + '?')) return;
                        discBtn.disabled = true;
                        apiEsDisconnect(provider).then(function (ok) {
                            discBtn.disabled = false;
                            if (ok) {
                                esLoadStatus();
                            } else {
                                esShowStatus(card, 'Disconnect failed.', 'err');
                            }
                        });
                    });
                }

                // Provider-specific connect flows
                if (provider === 'Trakt' || provider === 'Simkl') {
                    var connBtn = card.querySelector('.ir-ov-es-btn-conn:not(.ir-ov-es-ym-form-conn):not(.ir-ov-es-ym-main-conn)');
                    if (connBtn) {
                        connBtn.addEventListener('click', function () {
                            connBtn.disabled = true;
                            esShowStatus(card, 'Starting auth…', '');
                            apiEsStartAuth(provider).then(function (data) {
                                if (!data || esPick(data, 'error', 'Error')) {
                                    connBtn.disabled = false;
                                    var errMsg = (data && (esPick(data, 'error', 'Error'))) || 'Could not start auth.';
                                    esShowStatus(card, errMsg, 'err');
                                    return;
                                }
                                var userCode  = esPick(data, 'userCode', 'UserCode') || '';
                                var verifyUrl = esPick(data, 'verificationUrl', 'VerificationUrl') || '';
                                var interval  = esPick(data, 'interval', 'Interval') || 5;

                                // Show auth box
                                if (authCode) authCode.textContent = userCode;
                                if (authLink) { authLink.href = verifyUrl; authLink.textContent = verifyUrl; }
                                if (authBox) authBox.style.display = 'block';
                                esShowStatus(card, 'Enter the code above at the link, then wait…', '');

                                // Poll until connected
                                var ttl = esPick(data, 'expiresIn', 'ExpiresIn') || 600;
                                var attempts = 0;
                                var maxAttempts = Math.floor(ttl / Math.max(interval, 1));
                                var tid = setInterval(function () {
                                    attempts++;
                                    if (attempts > maxAttempts) {
                                        clearInterval(tid);
                                        delete _esPollTimers[provider];
                                        connBtn.disabled = false;
                                        if (authBox) authBox.style.display = 'none';
                                        esShowStatus(card, 'Auth timed out. Try again.', 'err');
                                        return;
                                    }
                                    apiEsPollAuth(provider).then(function (res) {
                                        if (!res) return;
                                        var status = esPick(res, 'status', 'Status') || '';
                                        if (status === 'connected') {
                                            clearInterval(tid);
                                            delete _esPollTimers[provider];
                                            connBtn.disabled = false;
                                            if (authBox) authBox.style.display = 'none';
                                            esShowStatus(card, 'Connected!', 'ok');
                                            esLoadStatus();
                                        }
                                    });
                                }, interval * 1000);
                                _esPollTimers[provider] = tid;
                            });
                        });
                    }
                }

                if (provider === 'Yamtrack') {
                    var ymFormConn = card.querySelector('.ir-ov-es-ym-form-conn');
                    if (ymFormConn) {
                        ymFormConn.addEventListener('click', function () {
                            var urlEl   = card.querySelector('.ir-ov-es-yamtrack-url');
                            var tokenEl = card.querySelector('.ir-ov-es-yamtrack-token');
                            var baseUrl = (urlEl ? urlEl.value : '').trim();
                            var apiToken = (tokenEl ? tokenEl.value : '').trim();
                            if (!baseUrl || !apiToken) {
                                esShowStatus(card, 'Enter both a base URL and an API token.', 'err');
                                return;
                            }
                            ymFormConn.disabled = true;
                            esShowStatus(card, 'Connecting…', '');
                            apiEsYamtrackConnect(baseUrl, apiToken).then(function (ok) {
                                ymFormConn.disabled = false;
                                if (ok) {
                                    esShowStatus(card, 'Connected!', 'ok');
                                    esLoadStatus();
                                } else {
                                    esShowStatus(card, 'Connection failed. Check URL and token.', 'err');
                                }
                            });
                        });
                    }
                }
            });

            // Export buttons
            var exportCsvBtn  = esPanel.querySelector('.ir-ov-es-btn-export-csv');
            var exportJsonBtn = esPanel.querySelector('.ir-ov-es-btn-export-json');
            var exportImdbBtn = esPanel.querySelector('.ir-ov-es-btn-export-imdb');
            var importFile    = esPanel.querySelector('.ir-ov-es-import-file');
            var ioStatus      = esPanel.querySelector('.ir-ov-es-io-status');

            function esIoStatus(text, kind) {
                if (!ioStatus) return;
                ioStatus.className = 'ir-ov-es-status ir-ov-es-io-status ir-ov-es-vis' + (kind === 'ok' ? ' ir-ov-es-ok' : kind === 'err' ? ' ir-ov-es-err' : '');
                ioStatus.textContent = text;
            }

            function triggerEsDownload(format) {
                var auth = getAuth(); if (!auth) return;
                var skipNote = '';
                fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/Export?format=' + format, { headers: { Authorization: auth } })
                    .then(function (r) {
                        if (!r.ok) { esIoStatus('Export failed.', 'err'); return null; }
                        // The IMDb format cannot carry episodes, or anything with
                        // no IMDb id. Both are correct and both used to be silent,
                        // so a 900-rating library could produce a 400-row file
                        // with nothing anywhere saying why. The server counts
                        // them; say so rather than hand back a shorter file.
                        var num = function (h) { var n = parseInt(r.headers.get(h), 10); return isNaN(n) ? 0 : n; };
                        var wrote = num('X-StarTrack-Exported');
                        var noId  = num('X-StarTrack-Skipped-NoImdbId');
                        var eps   = num('X-StarTrack-Skipped-Episodes');
                        if (noId || eps) {
                            var bits = [];
                            if (eps)  bits.push(eps + ' episode' + (eps === 1 ? '' : 's'));
                            if (noId) bits.push(noId + ' with no IMDb id');
                            skipNote = ' ' + wrote + ' rating' + (wrote === 1 ? '' : 's') +
                                       ' written; ' + bits.join(' and ') +
                                       ' could not be (this format has no row for them).';
                        }
                        return r.blob();
                    })
                    .then(function (blob) {
                        if (!blob) return;
                        var a = document.createElement('a');
                        var url = URL.createObjectURL(blob);
                        a.href = url;
                        a.download = 'startrack-export.' + (format === 'json' ? 'json' : 'csv');
                        document.body.appendChild(a);
                        a.click();
                        setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 0);
                        esIoStatus('Export downloaded.' + skipNote, skipNote ? '' : 'ok');
                    })
                    .catch(function () { esIoStatus('Export failed.', 'err'); });
            }

            if (exportCsvBtn)  exportCsvBtn.addEventListener('click',  function () { triggerEsDownload('csv'); });
            if (exportJsonBtn) exportJsonBtn.addEventListener('click', function () { triggerEsDownload('json'); });
            if (exportImdbBtn) exportImdbBtn.addEventListener('click', function () { triggerEsDownload('yamtrack'); });

            if (importFile) {
                importFile.addEventListener('change', function () {
                    var file = importFile.files && importFile.files[0];
                    if (!file) return;
                    if (file.size > 10 * 1024 * 1024) {
                        esIoStatus('File too large (max 10 MB).', 'err');
                        importFile.value = '';
                        return;
                    }
                    esIoStatus('Importing ' + file.name + '…', '');
                    var auth = getAuth(); if (!auth) return;
                    var isJson = /\.json$/i.test(file.name);
                    var ct = isJson ? 'application/json' : 'text/csv';
                    file.text().then(function (text) {
                    return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/Import?format=' + (isJson ? 'json' : 'csv'), {
                        method: 'POST',
                        headers: { Authorization: auth, 'Content-Type': ct },
                        body: text
                    }); }).then(function (r) { return r && r.ok ? r.json() : null; })
                      .then(function (res) {
                          importFile.value = '';
                          if (!res) { esIoStatus('Import failed.', 'err'); return; }
                          var err = esPick(res, 'error', 'Error');
                          if (err) { esIoStatus(err, 'err'); return; }
                          var pushed  = esPick(res, 'pushed', 'Pushed') || 0;
                          var pulled  = esPick(res, 'pulled', 'Pulled') || 0;
                          var skipped = esPick(res, 'skipped', 'Skipped') || 0;
                          esIoStatus('Imported: pushed ' + pushed + ', pulled ' + pulled + ', skipped ' + skipped + '.', 'ok');
                      })
                      .catch(function () { importFile.value = ''; esIoStatus('Import failed.', 'err'); });
                });
            }
        })();

        _overlay.querySelectorAll('.ir-ov-tab').forEach(function (tab) {
            tab.addEventListener('click', function () {
                _activeTab = tab.dataset.tab;
                _overlay.querySelectorAll('.ir-ov-tab').forEach(function (t) { t.classList.remove('ir-ov-tab-active'); });
                tab.classList.add('ir-ov-tab-active');
                if (_overlayData) renderOverlayGrid();
                // Type tab also drives which Top 4 row(s) show
                if (_overlayView === 'films') refreshFavoritesRow();
            });
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && _overlay && _overlay.classList.contains('ir-ov-open')) closeOverlay();
        });

        document.body.appendChild(_overlay);
        applyOverlayViewVisibility();
        return _overlay;
    }

    // Admin can hide specific My Ratings views (watchlist, liked, diary,
    // reviews, recs, lists) via PluginConfiguration.HiddenOverlayViews.
    // 'films' / Media is always available.
    function applyOverlayViewVisibility() {
        if (!_overlay) return;
        var hidden = _STARTRACK_CONFIG.hiddenOverlayViews || [];
        var hiddenSet = {};
        (Array.isArray(hidden) ? hidden : []).forEach(function (v) {
            hiddenSet[String(v).toLowerCase()] = true;
        });
        _overlay.querySelectorAll('.ir-ov-view').forEach(function (btn) {
            var v = (btn.getAttribute('data-view') || '').toLowerCase();
            if (v === 'films') { btn.style.display = ''; return; }
            btn.style.display = hiddenSet[v] ? 'none' : '';
        });
        // If the user is currently on a hidden view (admin just toggled
        // mid-session), bounce them back to Media.
        if (_overlayView && _overlayView !== 'films' && hiddenSet[_overlayView]) {
            _overlayView = 'films';
            _overlay.querySelectorAll('.ir-ov-view').forEach(function (b) { b.classList.remove('ir-ov-view-active'); });
            var filmsBtn = _overlay.querySelector('.ir-ov-view[data-view="films"]');
            if (filmsBtn) filmsBtn.classList.add('ir-ov-view-active');
            try { loadOverlayView(); } catch (e) {}
        }
    }

    // Maps a star rating to a CSS tier class so the badge color reflects
    // how strongly the user rated the film. Five distinct tiers feels
    // about right — finer than 3 (good/mid/bad) but not so granular it's
    // 10 colors.
    function starTierClass(stars) {
        if (stars >= 4.5) return 'ir-tier-5';   // gold + glow
        if (stars >= 4)   return 'ir-tier-4';   // gold
        if (stars >= 3)   return 'ir-tier-3';   // silver
        if (stars >= 2)   return 'ir-tier-2';   // bronze
        return 'ir-tier-1';                      // muted red
    }

    function buildOverlayCard(item, opts) {
        opts = opts || {};
        var card = document.createElement('div');
        card.className = 'ir-ov-card';
        card.dataset.id = item.itemId;

        var posterSrc = item.imageTag
            ? _ST_BASE + '/Items/' + item.itemId + '/Images/Primary?fillHeight=450&fillWidth=300&quality=90&tag=' + item.imageTag
            : '';

        var metaParts = [];
        if (item.year)            metaParts.push(item.year);
        if (item.runtime)         metaParts.push(formatRuntime(item.runtime));
        if (item.communityRating) metaParts.push('\u2605' + item.communityRating.toFixed(1));

        // Badge changes depending on view — stars (with tier color) for films,
        // text label for the other views.
        var badge = '';
        if (opts.showStars && typeof item.stars === 'number' && item.stars > 0) {
            var tier = starTierClass(item.stars);
            badge = '<div class="ir-ov-card-stars-badge ' + tier + '">' +
                    (_STARTRACK_CONFIG.ratingDisplayMode === 'ten' ? '' : '\u2605 ') + _fmtScore(item.stars) + '</div>';
        } else if (opts.badge) {
            badge = '<div class="ir-ov-card-stars-badge">' + esc(opts.badge) + '</div>';
        }

        // Hover action buttons (top-right of the card). The set of actions
        // depends on the context — favorites slot has just an X to remove,
        // every other card has favorite-pin + add-to-list.
        var actionsHtml = '';
        if (opts.favSlotIndex != null) {
            actionsHtml = '<div class="ir-ov-card-actions">' +
                '<button class="ir-ov-card-act ir-ov-card-act-x" title="Remove from Top 4">\u2715</button>' +
                '</div>';
        } else if (opts.cardActions !== false) {
            // [#28, NSMY] Taking a film OFF your watchlist meant opening it and
            // using the panel — the one list where "I am done with this" is the
            // obvious thing to want. It sits with the other card actions, and
            // only on your own watchlist: it would be meaningless on the
            // combined everyone-scope view, where the entry is not yours.
            actionsHtml = '<div class="ir-ov-card-actions">' +
                (opts.showUnwatchlist
                    ? '<button class="ir-ov-card-act ir-ov-card-act-unwl" title="Remove from watchlist">\u2715</button>'
                    : '') +
                (opts.showUnlike
                    ? '<button class="ir-ov-card-act ir-ov-card-act-unlike" title="Remove from liked">\u2715</button>'
                    : '') +
                (opts.showRemoveFromList
                    ? '<button class="ir-ov-card-act ir-ov-card-act-unlist" title="Remove from this list">\u2715</button>'
                    : '') +
                '<button class="ir-ov-card-act ir-ov-card-act-fav" title="Pin to Top 4 favorites">\u2605</button>' +
                '<button class="ir-ov-card-act ir-ov-card-act-list" title="Add to a list">\u002b</button>' +
                '</div>';
        }

        // Wanted-by line — only set on "Everyone's watchlist" view
        var wantedByLine = '';
        if (opts.showWantedBy && item.wantedBy && item.wantedBy.length) {
            var n = item.wantedBy.length;
            var label = n + ' user' + (n !== 1 ? 's' : '') + ': ' + item.wantedBy.slice(0, 3).join(', ') + (n > 3 ? ' +' + (n - 3) : '');
            wantedByLine = '<div class="ir-ov-card-wantedby">' + esc(label) + '</div>';
        }

        card.innerHTML =
            (posterSrc
                ? '<img class="ir-ov-poster" src="' + esc(posterSrc) + '" loading="lazy" alt="">'
                : '<div class="ir-ov-poster-ph">\u2605</div>') +
            '<div class="ir-ov-card-gradient"></div>' +
            actionsHtml +
            '<div class="ir-ov-card-overlay"><div class="ir-ov-card-play">\u25b6\ufe0e</div></div>' +
            '<div class="ir-ov-card-info">' +
                badge +
                '<div class="ir-ov-card-name" title="' + esc(item.name || '') + '">' + esc(item.name || item.itemId) + '</div>' +
                (metaParts.length ? '<div class="ir-ov-card-meta">' + esc(metaParts.join(' \u00b7 ')) + '</div>' : '') +
                wantedByLine +
                (item.review && opts.showReview ? reviewBlock('div', 'ir-ov-card-rev', item.review, item.containsSpoilers, !item.userId || _isMe(item.userId), 'line') : '') +
            '</div>';

        // Wire the hover action buttons. We stop propagation so clicking an
        // action doesn't also navigate to the item detail page.
        var xBtn = card.querySelector('.ir-ov-card-act-x');
        if (xBtn) xBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            removeFromFavorites(item.itemId);
        });
        var favBtn = card.querySelector('.ir-ov-card-act-fav');
        if (favBtn) favBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            addCurrentToFavorites(item.itemId);
        });
        var listBtn = card.querySelector('.ir-ov-card-act-list');
        if (listBtn) listBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            addToListPrompt(item.itemId);
        });
        // [#29] Liked and list membership drop the card the same way the
        // watchlist does: optimistically, and put it back if the server says no.
        function wireCardRemoval(btn, call) {
            if (!btn) return;
            btn.addEventListener('click', function (e) {
                e.stopPropagation();
                btn.disabled = true;
                card.style.transition = 'opacity .15s, transform .15s';
                card.style.opacity = '0';
                card.style.transform = 'scale(.94)';
                call().then(function (ok) {
                    if (ok === false) {
                        card.style.opacity = ''; card.style.transform = ''; btn.disabled = false;
                        return;
                    }
                    card.remove();
                    if (_overlayData && _overlayData.items) {
                        _overlayData.items = _overlayData.items.filter(function (x) { return x.itemId !== item.itemId; });
                    }
                }).catch(function () {
                    card.style.opacity = ''; card.style.transform = ''; btn.disabled = false;
                });
            });
        }
        wireCardRemoval(card.querySelector('.ir-ov-card-act-unlike'),
                        function () { return apiLikeRemove(item.itemId); });
        wireCardRemoval(card.querySelector('.ir-ov-card-act-unlist'),
                        function () { return apiRemoveFromList(opts.listId, item.itemId); });

        var unwlBtn = card.querySelector('.ir-ov-card-act-unwl');
        if (unwlBtn) unwlBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            unwlBtn.disabled = true;
            // Drop the card immediately — the list is the only thing on screen
            // and waiting on a round-trip to redraw it reads as a dead button.
            card.style.transition = 'opacity .15s, transform .15s';
            card.style.opacity = '0';
            card.style.transform = 'scale(.94)';
            apiWatchlistRemove(item.itemId).then(function (ok) {
                if (ok === false) {          // put it back rather than lie
                    card.style.opacity = ''; card.style.transform = ''; unwlBtn.disabled = false;
                    return;
                }
                card.remove();
                if (_overlayData && _overlayData.items) {
                    _overlayData.items = _overlayData.items.filter(function (x) { return x.itemId !== item.itemId; });
                }
            }).catch(function () {
                card.style.opacity = ''; card.style.transform = ''; unwlBtn.disabled = false;
            });
        });

        card.addEventListener('click', function () { navigateToItem(item.itemId); });
        return card;
    }

    // Navigates to a Jellyfin item detail page in a way that doesn't
    // accidentally toggle the nav drawer open. Setting window.location.hash
    // directly while the overlay is closing seems to confuse Jellyfin's
    // router into popping the side menu, so we:
    //   1. Close the overlay first
    //   2. Wait one tick for the overlay close to settle
    //   3. Use Jellyfin's own router API if available (appRouter.show or
    //      Emby.Page.show), otherwise fall back to a hash assignment
    //   4. Pull focus away from anything that could be a menu trigger
    function navigateToItem(itemId) {
        closeOverlay(true);
        try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {}

        setTimeout(function () {
            var detailPath = '/details?id=' + itemId;
            // Try Jellyfin / Emby router APIs first — they navigate without
            // touching the nav drawer.
            try {
                if (window.appRouter && typeof window.appRouter.show === 'function') {
                    window.appRouter.show(detailPath);
                    return;
                }
            } catch (e) {}
            try {
                if (window.Emby && window.Emby.Page && typeof window.Emby.Page.show === 'function') {
                    window.Emby.Page.show(detailPath);
                    return;
                }
            } catch (e) {}
            // Fallback — direct hash assignment
            window.location.hash = '#!' + detailPath;
        }, 60);
    }

    // ── Hover action handlers ─────────────────────────────────────────────

    function addCurrentToFavorites(itemId) {
        // Resolve the item type once so we can enforce the per-type cap.
        // The Top 4 is per-type now: 4 movies, 4 series, 4 episodes (max 12 total).
        getItemsMeta([itemId]).then(function (meta) {
            var newType = (meta[itemId] && meta[itemId].type) || 'Movie';
            apiMyFavorites().then(function (favs) {
                favs = favs || [];
                if (favs.indexOf(itemId) >= 0) {
                    flashFeedback('Already pinned');
                    return;
                }
                // Need to know existing favorites' types to enforce the cap
                var existing = favs.filter(function (x) { return !!x; });
                if (existing.length === 0) {
                    favs.push(itemId);
                    apiSetFavorites(favs).then(function (ok) {
                        if (ok) { flashFeedback('Pinned to Top 4'); if (_overlayView === 'films') refreshFavoritesRow(); }
                    });
                    return;
                }
                getItemsMeta(existing).then(function (existingMeta) {
                    var sameType = existing.filter(function (id) {
                        return ((existingMeta[id] && existingMeta[id].type) || 'Movie') === newType;
                    });
                    if (sameType.length >= 4) {
                        var typeName = newType === 'Series'  ? 'series'
                                     : newType === 'Season'  ? 'seasons'
                                     : newType === 'Episode' ? 'episodes' : 'films';
                        if (!window.confirm('You already have 4 ' + typeName + ' pinned. Replace the oldest one?')) return;
                        // Drop the oldest one of that type
                        var dropId = sameType[0];
                        favs = favs.filter(function (x) { return x !== dropId; });
                    }
                    favs.push(itemId);
                    apiSetFavorites(favs).then(function (ok) {
                        if (ok) { flashFeedback('Pinned to Top 4'); if (_overlayView === 'films') refreshFavoritesRow(); }
                    });
                });
            });
        });
    }

    function removeFromFavorites(itemId) {
        apiMyFavorites().then(function (favs) {
            favs = (favs || []).filter(function (x) { return x !== itemId; });
            apiSetFavorites(favs).then(function (ok) {
                if (ok && _overlayView === 'films') refreshFavoritesRow();
            });
        });
    }

    function addToListPrompt(itemId) {
        apiGetLists().then(function (lists) {
            lists = lists || [];
            openListsModal(itemId, lists);
        });
    }

    function openListsModal(itemId, lists) {
        // Remove any existing modal first
        var prev = document.getElementById('ir-list-modal');
        if (prev) prev.remove();

        var modal = document.createElement('div');
        modal.id = 'ir-list-modal';
        modal.className = 'ir-modal-backdrop';
        modal.innerHTML =
            '<div class="ir-modal">' +
                '<div class="ir-modal-head">' +
                    '<h3 class="ir-modal-title">Add to list</h3>' +
                    '<button class="ir-modal-close">\u2715</button>' +
                '</div>' +
                '<div class="ir-modal-body">' +
                    '<div class="ir-modal-listrows"></div>' +
                    '<div class="ir-modal-divider">or create a new list</div>' +
                    '<div class="ir-modal-newrow">' +
                        '<input type="text" class="ir-modal-name" placeholder="List name (e.g. Best horror)" maxlength="80" />' +
                        '<button class="ir-modal-create">+ Create &amp; add</button>' +
                    '</div>' +
                '</div>' +
            '</div>';

        var rowsHost = modal.querySelector('.ir-modal-listrows');
        if (lists.length === 0) {
            rowsHost.innerHTML = '<div class="ir-modal-empty">No lists yet. Create one below.</div>';
        } else {
            lists.forEach(function (l) {
                var row = document.createElement('button');
                row.className = 'ir-modal-listrow';
                row.innerHTML =
                    '<div class="ir-modal-listrow-name">' + esc(l.name) + '</div>' +
                    '<div class="ir-modal-listrow-meta">by ' + esc(l.ownerName) + ' \u00b7 ' +
                        l.items.length + ' film' + (l.items.length !== 1 ? 's' : '') + ' \u00b7 ' +
                        (l.collaborative ? 'collaborative' : 'private') + '</div>';
                row.addEventListener('click', function () {
                    apiAddToList(l.id, itemId).then(function () {
                        flashFeedback('Added to "' + l.name + '"');
                        closeListsModal();
                    });
                });
                rowsHost.appendChild(row);
            });
        }

        var nameInput = modal.querySelector('.ir-modal-name');
        modal.querySelector('.ir-modal-create').addEventListener('click', function () {
            var name = (nameInput.value || '').trim();
            if (!name) { nameInput.focus(); return; }
            apiCreateList(name, '', true).then(function (created) {
                if (!created) return;
                apiAddToList(created.id, itemId).then(function () {
                    flashFeedback('Created "' + name + '" and added film');
                    closeListsModal();
                });
            });
        });
        nameInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') modal.querySelector('.ir-modal-create').click();
        });

        modal.querySelector('.ir-modal-close').addEventListener('click', closeListsModal);
        modal.addEventListener('click', function (e) {
            if (e.target === modal) closeListsModal();
        });
        document.body.appendChild(modal);
        setTimeout(function () { nameInput.focus(); }, 50);
    }

    function closeListsModal() {
        var m = document.getElementById('ir-list-modal');
        if (m) m.remove();
    }

    // Standalone "create new list" modal — used by the Lists view's
    // "+ New list" button. Distinct from openListsModal because here
    // there's no item to add, just collect name + description + collab.
    function openCreateListModal(onCreated) {
        var prev = document.getElementById('ir-list-create-modal');
        if (prev) prev.remove();

        var modal = document.createElement('div');
        modal.id = 'ir-list-create-modal';
        modal.className = 'ir-modal-backdrop';
        modal.innerHTML =
            '<div class="ir-modal">' +
                '<div class="ir-modal-head">' +
                    '<h3 class="ir-modal-title">Create a new list</h3>' +
                    '<button class="ir-modal-close">\u2715</button>' +
                '</div>' +
                '<div class="ir-modal-body">' +
                    '<label class="ir-modal-label">List name</label>' +
                    '<input type="text" class="ir-modal-name ir-modal-cl-name" placeholder="e.g. Best horror of the 2010s" maxlength="80" />' +
                    '<label class="ir-modal-label">Description (optional)</label>' +
                    '<textarea class="ir-modal-desc" rows="3" maxlength="300" placeholder="What\u2019s this list about?"></textarea>' +
                    '<label class="ir-modal-check">' +
                        '<input type="checkbox" class="ir-modal-collab" checked /> ' +
                        'Collaborative \u2014 other users on this server can add films to it' +
                    '</label>' +
                    '<div class="ir-modal-newrow" style="margin-top:6px">' +
                        '<button class="ir-modal-cancel">Cancel</button>' +
                        '<button class="ir-modal-create">Create list</button>' +
                    '</div>' +
                '</div>' +
            '</div>';

        var close = function () { modal.remove(); };
        modal.querySelector('.ir-modal-close').addEventListener('click', close);
        modal.querySelector('.ir-modal-cancel').addEventListener('click', close);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });

        var nameInput = modal.querySelector('.ir-modal-cl-name');
        var descInput = modal.querySelector('.ir-modal-desc');
        var collabInput = modal.querySelector('.ir-modal-collab');
        var createBtn = modal.querySelector('.ir-modal-create');

        var doCreate = function () {
            var name = (nameInput.value || '').trim();
            if (!name) { nameInput.focus(); return; }
            createBtn.disabled = true;
            apiCreateList(name, (descInput.value || '').trim(), collabInput.checked).then(function (created) {
                createBtn.disabled = false;
                if (!created) { flashFeedback('Failed to create list'); return; }
                close();
                flashFeedback('Created "' + name + '"');
                if (typeof onCreated === 'function') onCreated(created);
            });
        };
        createBtn.addEventListener('click', doCreate);
        nameInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') doCreate(); });

        document.body.appendChild(modal);
        setTimeout(function () { nameInput.focus(); }, 50);
    }

    // Toast-style flash feedback for modal/action confirmations
    function flashFeedback(text) {
        var t = document.createElement('div');
        t.className = 'ir-flash-toast';
        t.textContent = text;
        document.body.appendChild(t);
        setTimeout(function () { t.classList.add('ir-flash-toast-show'); }, 10);
        setTimeout(function () {
            t.classList.remove('ir-flash-toast-show');
            setTimeout(function () { t.remove(); }, 300);
        }, 2200);
    }

    function applyStarFilter(list) {
        if (_starFilter === 'all') return list;
        // Discrete filter — exact star value match. We compare with a 0.05
        // tolerance because the stored value can have floating-point drift.
        var target = parseFloat(_starFilter);
        if (isNaN(target)) return list;
        return list.filter(function (i) {
            return typeof i.stars === 'number' && Math.abs(i.stars - target) < 0.05;
        });
    }

    // Renders a 5-star visual bar where stars are filled left-to-right
    // based on the rating. Half-star values use a half-filled glyph.
    // Returns an HTML string ready to drop into innerHTML.
    function renderStarBar(stars) {
        if (typeof stars !== 'number' || stars <= 0) {
            return '<span class="ir-starbar ir-starbar-empty">' +
                   '\u2606\u2606\u2606\u2606\u2606</span>';
        }
        var html = '<span class="ir-starbar">';
        for (var i = 1; i <= 5; i++) {
            if (stars >= i) {
                html += '<span class="ir-starbar-full">\u2605</span>';
            } else if (stars >= i - 0.5) {
                // Half-filled — render two overlapping glyphs via a span
                html += '<span class="ir-starbar-half">\u2605</span>';
            } else {
                html += '<span class="ir-starbar-empty">\u2606</span>';
            }
        }
        html += '</span>';
        return html;
    }

    function renderDiaryList(gridWrap, items) {
        // Diary list — one row per watch, grouped by month, shows dates
        var container = document.createElement('div');
        container.className = 'ir-ov-diary-list';
        var lastMonth = '';
        items.forEach(function (item) {
            var d = item.ratedAt ? new Date(item.ratedAt) : null;
            var monthKey = d ? d.toLocaleString('en-US', { year: 'numeric', month: 'long' }) : 'Undated';
            if (monthKey !== lastMonth) {
                var hdr = document.createElement('div');
                hdr.className = 'ir-ov-diary-month';
                hdr.textContent = monthKey;
                container.appendChild(hdr);
                lastMonth = monthKey;
            }

            var row = document.createElement('div');
            row.className = 'ir-ov-diary-row';
            var poster = item.imageTag
                ? '<img class="ir-ov-diary-poster" src="' + esc(_ST_BASE + '/Items/' + item.itemId + '/Images/Primary?fillHeight=135&fillWidth=90&quality=90&tag=' + item.imageTag) + '" loading="lazy" alt="">'
                : '<div class="ir-ov-diary-poster"></div>';

            var dateStr = d ? d.toLocaleDateString('en-US', { day: 'numeric', month: 'short' }) : '';
            var hasRating = typeof item.stars === 'number' && item.stars > 0;
            var starBar = renderStarBar(item.stars);

            var metaParts = [];
            if (dateStr) metaParts.push(dateStr);
            if (hasRating) metaParts.push(starBar + ' <span class="ir-ov-diary-stars-num">' + _fmtScore(item.stars) + '</span>');
            else           metaParts.push(starBar + ' <span style="color:rgba(255,255,255,.35)">unrated</span>');

            row.innerHTML =
                poster +
                '<div class="ir-ov-diary-main">' +
                    '<div class="ir-ov-diary-head">' +
                        '<span class="ir-ov-diary-title">' + esc(item.name) + '</span>' +
                        (item.year ? '<span class="ir-ov-diary-year">' + item.year + '</span>' : '') +
                        (item.rewatch ? '<span class="ir-ov-diary-rewatch">Rewatch</span>' : '') +
                    '</div>' +
                    '<div class="ir-ov-diary-meta">' + metaParts.join(' \u00b7 ') + '</div>' +
                    (item.review ? reviewBlock('div', 'ir-ov-diary-review', item.review, item.containsSpoilers, !item.userId || _isMe(item.userId), true) : '') +
                '</div>';
            row.addEventListener('click', function () { navigateToItem(item.itemId); });
            container.appendChild(row);
        });

        gridWrap.innerHTML = '';
        gridWrap.appendChild(container);
        try { if (_overlay) scrubTranslations(_overlay); } catch (e) {}
    }

    function renderOverlayGrid() {
        var gridWrap = _overlay.querySelector('.ir-ov-grid-wrap');
        var countEl  = _overlay.querySelector('.ir-ov-count');
        var favsEl   = _overlay.querySelector('.ir-ov-favs');

        // Favorites row is only shown in Films view — always visible even
        // when empty, so users can see the feature and pin their first film.
        // Uses a class toggle because the base rule is `display:flex!important`
        // and a plain inline style won't override it.
        if (favsEl) favsEl.classList.toggle('ir-ov-favs-hidden', _overlayView !== 'films');

        // Lists view has its own renderer
        if (_overlayView === 'lists') { renderListsView(gridWrap); if (countEl) countEl.textContent = ''; return; }
        // Reviews view has its own renderer too
        if (_overlayView === 'reviews') { renderReviewsView(gridWrap); if (countEl) countEl.textContent = ''; return; }

        var source = _overlayData || [];

        // 1. Filter by type tab. Anime isn't a Jellyfin type — it's a
        //    Movie or Series with the 'Anime' genre/tag — so it gets its
        //    own branch that filters on the isAnime flag we computed at
        //    metadata-fetch time.
        var filtered;
        if (_activeTab === 'all') {
            filtered = source;
        } else if (_activeTab === 'Anime') {
            filtered = source.filter(function (i) { return i.isAnime; });
        } else {
            filtered = source.filter(function (i) { return i.type === _activeTab; });
        }

        // 2. Filter by search query
        if (_searchQuery) {
            var q = _searchQuery.toLowerCase();
            filtered = filtered.filter(function (i) {
                return (i.name || '').toLowerCase().indexOf(q) !== -1;
            });
        }

        // 3. Star filter (only applies to views with stars)
        if (_overlayView === 'films' || _overlayView === 'diary') {
            filtered = applyStarFilter(filtered);
        }

        // 4. Per-view empty state text
        var emptyText;
        if (_overlayView === 'watchlist')      emptyText = 'Your watchlist is empty. Add films via the bookmark button on the rating panel, or import your Letterboxd watchlist.csv.';
        else if (_overlayView === 'liked')     emptyText = 'No liked films yet. Tap the heart on the rating panel to like a film.';
        else if (_overlayView === 'diary')     emptyText = 'Your diary is empty. Rate some films or import your Letterboxd diary.csv to see rewatches show up here.';
        else if (_overlayView === 'recs')      emptyText = 'No recommendations yet. Rate a handful of films (especially 4-5 stars) and StarTrack will suggest new titles from genres you love.';
        else                                    emptyText = source.length ? 'No titles match.' : 'You haven\'t rated anything yet.';

        if (!filtered.length) {
            gridWrap.innerHTML = '<div class="ir-ov-empty">' + esc(emptyText) + '</div>';
            if (countEl) countEl.textContent = '';
            return;
        }

        if (countEl) {
            var labelWord = _overlayView === 'watchlist' ? tr('count.on_watchlist', null, 'on watchlist')
                           : _overlayView === 'liked'     ? tr('count.liked', null, 'liked')
                           : _overlayView === 'recs'      ? tr('count.suggested', null, 'suggested')
                           : _overlayView === 'diary'     ? tr('count.diary_entries', null, 'diary entries')
                           : tr('count.rated', null, 'rated');
            countEl.textContent = filtered.length + ' ' + labelWord;
        }

        // 5. Sort. Diary view forces watchedAt desc. Recs view forces community rating desc.
        var sortFn;
        if (_overlayView === 'diary')      sortFn = _sortFns['ratedAt-desc'];
        else if (_overlayView === 'recs')  sortFn = _sortFns['community-desc'];
        else                               sortFn = _sortFns[_sortKey] || _sortFns['ratedAt-desc'];
        var sorted = filtered.slice().sort(sortFn);

        // 6. Diary view renders as a chronological list, not a grid
        if (_overlayView === 'diary') {
            renderDiaryList(gridWrap, sorted);
            return;
        }

        // 7. Recs view shows a reshuffle button at the top
        gridWrap.innerHTML = '';
        if (_overlayView === 'recs') {
            var btn = document.createElement('button');
            btn.className = 'ir-ov-reshuffle';
            btn.textContent = '\ud83c\udfb2 Reshuffle recommendations';
            btn.addEventListener('click', function () { reshuffleRecs(); });
            gridWrap.appendChild(btn);
        }

        // Watchlist view shows a "mine vs everyone" scope toggle pill row,
        // plus a user dropdown when on the everyone scope so the user can
        // filter the aggregated view down to a specific other user's
        // watchlist (e.g. "show me Adam's watchlist").
        if (_overlayView === 'watchlist') {
            var scope = document.createElement('div');
            scope.className = 'ir-ov-scope';

            var userOptions = '<option value="">All users</option>';
            _everyoneUsers.forEach(function (n) {
                var sel = (n === _watchlistUserFilter) ? ' selected' : '';
                userOptions += '<option value="' + esc(n) + '"' + sel + '>' + esc(n) + '</option>';
            });

            scope.innerHTML =
                '<button class="ir-ov-scope-btn ' + (_watchlistScope === 'mine' ? 'ir-ov-scope-active' : '') + '" data-scope="mine">My watchlist</button>' +
                '<button class="ir-ov-scope-btn ' + (_watchlistScope === 'everyone' ? 'ir-ov-scope-active' : '') + '" data-scope="everyone">\ud83d\udc65 Everyone\u2019s watchlist</button>' +
                (_watchlistScope === 'everyone'
                    ? '<select class="ir-ov-scope-user">' + userOptions + '</select>'
                    : '');

            scope.querySelectorAll('.ir-ov-scope-btn').forEach(function (b) {
                b.addEventListener('click', function () {
                    var s = b.dataset.scope;
                    if (s === _watchlistScope) return;
                    _watchlistScope = s;
                    _watchlistUserFilter = '';
                    loadOverlayView();
                });
            });
            var userSel = scope.querySelector('.ir-ov-scope-user');
            if (userSel) {
                userSel.addEventListener('change', function (e) {
                    _watchlistUserFilter = e.target.value || '';
                    loadOverlayView();
                });
            }
            gridWrap.appendChild(scope);
        }

        var grid = document.createElement('div');
        grid.className = 'ir-ov-grid';
        var opts = {
            showStars:  _overlayView === 'films',
            showReview: _overlayView === 'films'
        };
        if (_overlayView === 'watchlist') {
            opts.badge = (_watchlistScope === 'everyone') ? '\ud83d\udc65 Wanted' : '\u2606 Watchlist';
            opts.showUnwatchlist = (_watchlistScope !== 'everyone');
            // For everyone-scope, the card builder will use item.wantedBy
            // to render the per-item user list as a sub-line.
            opts.showWantedBy = (_watchlistScope === 'everyone');
        }
        if (_overlayView === 'liked')   { opts.badge = '\u2665 Liked'; opts.showUnlike = true; }
        if (_overlayView === 'recs')      opts.badge = '\u2728 For you';

        sorted.forEach(function (item) { grid.appendChild(buildOverlayCard(item, opts)); });
        gridWrap.appendChild(grid);
        try { if (_overlay) scrubTranslations(_overlay); } catch (e) {}
    }

    function reshuffleRecs() {
        if (!_recsPool || _recsPool.length === 0) return;
        // Shuffle a copy of the pool and take a fresh 30 items
        var shuffled = _recsPool.slice();
        for (var i = shuffled.length - 1; i > 0; i--) {
            var j = Math.floor(Math.random() * (i + 1));
            var tmp = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = tmp;
        }
        var picks = shuffled.slice(0, 30);
        hydrateAndRender(picks.map(function (r) { return { itemId: r.itemId }; }));
    }

    // Reviews feed — fetches recent ratings server-wide, filters to ones
    // with non-empty review text, renders as a vertical feed.
    function renderReviewsView(gridWrap) {
        gridWrap.innerHTML = '<div class="ir-ov-loading">Loading reviews\u2026</div>';
        apiRecent(100).then(function (recents) {
            var withReviews = (recents || []).filter(function (r) {
                return r.review && r.review.trim().length > 0;
            });
            if (withReviews.length === 0) {
                gridWrap.innerHTML = '<div class="ir-ov-empty">No reviews on this server yet. Add one when you rate a film via the rating pill on a detail page.</div>';
                return;
            }

            var ids = [];
            var seen = {};
            withReviews.forEach(function (r) { if (!seen[r.itemId]) { seen[r.itemId] = 1; ids.push(r.itemId); } });
            getItemsMeta(ids).then(function (meta) {
                // Apply the active filters/sort so this view respects the
                // topbar controls just like every other view does.
                var q = (_searchQuery || '').toLowerCase();
                var filtered = withReviews.filter(function (r) {
                    var m = meta[r.itemId] || {};
                    // Type tab
                    if (_activeTab && _activeTab !== 'all') {
                        if (_activeTab === 'Anime') {
                            if (!m.isAnime) return false;
                        } else if ((m.type || '') !== _activeTab) {
                            return false;
                        }
                    }
                    // Search
                    if (q && (m.name || '').toLowerCase().indexOf(q) === -1) return false;
                    // Star filter
                    if (_starFilter && _starFilter !== 'all') {
                        var target = parseFloat(_starFilter);
                        if (!isNaN(target) && Math.abs((r.stars || 0) - target) > 0.001) return false;
                    }
                    return true;
                });

                // Sort. Most of the sort keys care about item metadata,
                // not the review itself — we look them up in the meta map.
                var sortKey = _sortKey || 'ratedAt-desc';
                filtered.sort(function (a, b) {
                    var ma = meta[a.itemId] || {}, mb = meta[b.itemId] || {};
                    switch (sortKey) {
                        case 'ratedAt-asc':    return new Date(a.ratedAt) - new Date(b.ratedAt);
                        case 'year-desc':      return (mb.year || 0) - (ma.year || 0);
                        case 'year-asc':       return (ma.year || 0) - (mb.year || 0);
                        case 'mine-desc':      return (b.stars || 0) - (a.stars || 0);
                        case 'mine-asc':       return (a.stars || 0) - (b.stars || 0);
                        case 'community-desc': return (mb.communityRating || 0) - (ma.communityRating || 0);
                        case 'community-asc':  return (ma.communityRating || 0) - (mb.communityRating || 0);
                        case 'runtime-desc':   return (mb.runtime || 0) - (ma.runtime || 0);
                        case 'runtime-asc':    return (ma.runtime || 0) - (mb.runtime || 0);
                        case 'ratedAt-desc':
                        default:               return new Date(b.ratedAt) - new Date(a.ratedAt);
                    }
                });

                if (filtered.length === 0) {
                    gridWrap.innerHTML = '<div class="ir-ov-empty">No reviews match your filters.</div>';
                    return;
                }

                // Update the count pill in the topbar so users see how
                // many reviews match.
                var countEl = _overlay.querySelector('.ir-ov-count');
                if (countEl) countEl.textContent = filtered.length + ' review' + (filtered.length !== 1 ? 's' : '');

                var feed = document.createElement('div');
                feed.className = 'ir-ov-reviews-feed';
                filtered.forEach(function (r) {
                    var m = meta[r.itemId] || {};
                    var d = r.ratedAt ? new Date(r.ratedAt) : null;
                    var dateStr = d ? d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
                    var posterSrc = m.imageTag
                        ? _ST_BASE + '/Items/' + r.itemId + '/Images/Primary?fillHeight=180&fillWidth=120&quality=90&tag=' + m.imageTag
                        : '';
                    var stars = renderStarBar(r.stars);

                    var item = document.createElement('div');
                    item.className = 'ir-ov-review';
                    item.innerHTML =
                        (posterSrc
                            ? '<img class="ir-ov-review-poster" src="' + esc(posterSrc) + '" loading="lazy" alt="">'
                            : '<div class="ir-ov-review-poster"></div>') +
                        '<div class="ir-ov-review-body">' +
                            '<div class="ir-ov-review-head">' +
                                '<span class="ir-ov-review-title">' + esc(m.name || r.itemId) + '</span>' +
                                (m.year ? '<span class="ir-ov-review-year">' + m.year + '</span>' : '') +
                            '</div>' +
                            '<div class="ir-ov-review-meta">' +
                                '<span class="ir-ov-review-user">' + esc(r.userName) + '</span> \u00b7 ' +
                                stars + ' ' +
                                '<span class="ir-ov-review-date">' + esc(dateStr) + '</span>' +
                            '</div>' +
                            reviewBlock('div', 'ir-ov-review-text', r.review, r.containsSpoilers, _isMe(r.userId), true) +
                        '</div>';
                    item.addEventListener('click', function () { navigateToItem(r.itemId); });
                    feed.appendChild(item);
                });
                gridWrap.innerHTML = '';
                gridWrap.appendChild(feed);
                try { if (_overlay) scrubTranslations(_overlay); } catch (e) {}
            });
        });
    }

    function renderListsView(gridWrap) {
        // If a specific list is selected, show its contents. Otherwise, list index.
        if (_currentListId) {
            apiGetLists().then(function (all) {
                var list = (all || []).find(function (l) { return l.id === _currentListId; });
                if (!list) {
                    _currentListId = null;
                    renderListsView(gridWrap);
                    return;
                }
                // Detect ownership so we can show the Delete button only
                // for lists the current user actually owns.
                var myUserId = (getUserId() || '').replace(/-/g, '').toLowerCase();
                var isOwner = (list.ownerId || '').toLowerCase() === myUserId;

                var detail = document.createElement('div');
                detail.className = 'ir-ov-list-detail';
                detail.innerHTML =
                    '<div class="ir-ov-list-detail-actions">' +
                        '<button class="ir-ov-list-back">\u2190 All lists</button>' +
                        (isOwner ? '<button class="ir-ov-list-delete">\ud83d\uddd1 Delete list</button>' : '') +
                    '</div>' +
                    '<div class="ir-ov-list-title">' + esc(list.name) + '</div>' +
                    '<div class="ir-ov-list-byline">by ' + esc(list.ownerName) + ' \u00b7 ' +
                        (list.collaborative ? 'collaborative' : 'private') + ' \u00b7 ' +
                        list.items.length + ' film' + (list.items.length !== 1 ? 's' : '') + '</div>' +
                    (list.description ? '<div class="ir-ov-list-desc">' + esc(list.description) + '</div>' : '');

                gridWrap.innerHTML = '';
                gridWrap.appendChild(detail);
                detail.querySelector('.ir-ov-list-back').addEventListener('click', function () {
                    _currentListId = null;
                    renderListsView(gridWrap);
                });
                var deleteBtn = detail.querySelector('.ir-ov-list-delete');
                if (deleteBtn) {
                    deleteBtn.addEventListener('click', function () {
                        if (!window.confirm('Delete the list "' + list.name + '"? This cannot be undone.')) return;
                        apiDeleteList(list.id).then(function (ok) {
                            if (ok) {
                                _currentListId = null;
                                flashFeedback('List deleted');
                                renderListsView(gridWrap);
                            } else {
                                flashFeedback('Could not delete list');
                            }
                        });
                    });
                }

                if (list.items.length === 0) {
                    var empty = document.createElement('div');
                    empty.className = 'ir-ov-empty';
                    empty.textContent = 'This list is empty. Click a film on a detail page and use the "Add to list" action to populate it.';
                    gridWrap.appendChild(empty);
                    return;
                }

                var ids = list.items.map(function (i) { return i.itemId; });
                getItemsMeta(ids).then(function (meta) {
                    var grid = document.createElement('div');
                    grid.className = 'ir-ov-grid';
                    list.items.forEach(function (li) {
                        var m = meta[li.itemId] || {};
                        grid.appendChild(buildOverlayCard({
                            itemId: li.itemId,
                            name: m.name || li.itemId,
                            year: m.year || 0,
                            runtime: m.runtime || 0,
                            communityRating: m.communityRating || 0,
                            imageTag: m.imageTag || null,
                            type: m.type || 'Unknown'
                        }, { badge: tr('overlay.by', null, 'by') + ' ' + li.addedByName,
                             // Only the people who can edit the list get the X.
                             showRemoveFromList: (isOwner || list.collaborative),
                             listId: list.id }));
                    });
                    gridWrap.appendChild(grid);
                });
            });
            return;
        }

        // Lists index
        apiGetLists().then(function (lists) {
            gridWrap.innerHTML = '';
            var header = document.createElement('div');
            header.className = 'ir-ov-lists-header';
            header.innerHTML = '<button class="ir-ov-lists-new">+ New list</button>' +
                               '<span style="color:rgba(255,255,255,.5);font-size:.85em">' +
                               (((lists||[]).length) !== 1 ? tr('overlay.lists_on_server_many', {n:(lists||[]).length}, '{n} lists on this server') : tr('overlay.lists_on_server_one', {n:(lists||[]).length}, '{n} list on this server')) +
                               '</span>';
            gridWrap.appendChild(header);
            header.querySelector('.ir-ov-lists-new').addEventListener('click', function () {
                openCreateListModal(function (created) {
                    _currentListId = created.id;
                    renderListsView(gridWrap);
                });
            });

            if (!lists || lists.length === 0) {
                var empty = document.createElement('div');
                empty.className = 'ir-ov-empty';
                empty.textContent = 'No lists on this server yet. Click "+ New list" to create one. Lists are collaborative by default — any user on your server can add films to them.';
                gridWrap.appendChild(empty);
                return;
            }

            var myUserId = (getUserId() || '').replace(/-/g, '').toLowerCase();
            var grid = document.createElement('div');
            grid.className = 'ir-ov-lists-grid';
            lists.forEach(function (l) {
                var isOwner = (l.ownerId || '').toLowerCase() === myUserId;
                var card = document.createElement('div');
                card.className = 'ir-ov-list-card';
                card.innerHTML =
                    (isOwner
                        ? '<div class="ir-ov-list-card-actions"><button class="ir-ov-list-card-del" title="Delete list">\u2715</button></div>'
                        : '') +
                    '<div class="ir-ov-list-name">' + esc(l.name) + '</div>' +
                    '<div class="ir-ov-list-owner">' + tr('overlay.by', null, 'by') + ' ' + esc(l.ownerName) + '</div>' +
                    (l.description ? '<div class="ir-ov-list-desc">' + esc(l.description) + '</div>' : '') +
                    '<div class="ir-ov-list-stats">' +
                        '<span>' + (l.items.length !== 1 ? tr('lists.film_count_many', {n:l.items.length}, '{n} films') : tr('lists.film_count_one', {n:l.items.length}, '{n} film')) + '</span>' +
                        (l.collaborative ? '<span class="ir-ov-list-collab">\u2731 collaborative</span>' : '<span>private</span>') +
                    '</div>';
                card.addEventListener('click', function () {
                    _currentListId = l.id;
                    renderListsView(gridWrap);
                });
                var delBtn = card.querySelector('.ir-ov-list-card-del');
                if (delBtn) {
                    delBtn.addEventListener('click', function (e) {
                        e.stopPropagation();
                        if (!window.confirm('Delete "' + l.name + '"? This cannot be undone.')) return;
                        apiDeleteList(l.id).then(function (ok) {
                            if (ok) { flashFeedback('List deleted'); renderListsView(gridWrap); }
                            else    { flashFeedback('Could not delete list'); }
                        });
                    });
                }
                grid.appendChild(card);
            });
            gridWrap.appendChild(grid);
            try { if (_overlay) scrubTranslations(_overlay); } catch (e) {}
        });
    }

    // Takes an array of entries with at least { itemId } and fetches metadata
    // for each, building the normalised _overlayData structure used by render.
    // Note: unlike a ratings list, a diary list can have the same itemId
    // multiple times (rewatches). We keep the original entries 1:1 and just
    // look up metadata once per unique id.
    function hydrateAndRender(entries) {
        if (!entries || !entries.length) {
            _overlayData = [];
            renderOverlayGrid();
            return;
        }
        var uniqueIds = [];
        var seen = {};
        entries.forEach(function (e) {
            if (!seen[e.itemId]) { seen[e.itemId] = 1; uniqueIds.push(e.itemId); }
        });
        getItemsMeta(uniqueIds).then(function (meta) {
            _overlayData = entries.map(function (e) {
                var m = meta[e.itemId] || {};
                return {
                    itemId: e.itemId,
                    stars: (typeof e.stars === 'number') ? e.stars : 0,
                    review: e.review || null,
                    containsSpoilers: !!e.containsSpoilers,
                    ratedAt: e.ratedAt || e.watchedAt || e.addedAt || e.likedAt || null,
                    rewatch: e.rewatch || false,
                    wantedBy: e.wantedBy || null,
                    name: m.name || e.itemId,
                    year: m.year || 0,
                    runtime: m.runtime || 0,
                    communityRating: m.communityRating || 0,
                    imageTag: m.imageTag || null,
                    type: m.type || 'Unknown',
                    isAnime: !!m.isAnime
                };
            });
            renderOverlayGrid();
        });
    }

    function loadOverlayView() {
        var gridWrap = _overlay.querySelector('.ir-ov-grid-wrap');
        gridWrap.innerHTML = '<div class="ir-ov-loading">Loading\u2026</div>';

        // Always refresh the favorites strip when any view loads
        refreshFavoritesRow();

        if (_overlayView === 'films') {
            apiMyRatings().then(function (ratings) { hydrateAndRender(ratings || []); });
        } else if (_overlayView === 'watchlist') {
            // Watchlist view supports a "mine vs everyone" scope toggle.
            // Default is "mine"; the user can flip to see what every other
            // user on the server has on their watchlist.
            if (_watchlistScope === 'everyone') {
                apiEveryonesWatchlist().then(function (rows) {
                    rows = rows || [];
                    // Build a unique sorted list of usernames for the dropdown.
                    var userSet = {};
                    rows.forEach(function (e) {
                        (e.userNames || []).forEach(function (n) { userSet[n] = 1; });
                    });
                    _everyoneUsers = Object.keys(userSet).sort(function (a, b) { return a.localeCompare(b); });

                    // Apply optional per-user filter
                    var filtered = rows;
                    if (_watchlistUserFilter) {
                        filtered = rows.filter(function (e) {
                            return (e.userNames || []).indexOf(_watchlistUserFilter) !== -1;
                        });
                    }

                    hydrateAndRender(filtered.map(function (e) {
                        return {
                            itemId:  e.itemId,
                            ratedAt: e.firstAddedAt,
                            wantedBy: e.userNames || []
                        };
                    }));
                });
            } else {
                apiMyWatchlist().then(function (rows) {
                    hydrateAndRender((rows || []).map(function (w) {
                        return { itemId: w.itemId, ratedAt: w.addedAt };
                    }));
                });
            }
        } else if (_overlayView === 'liked') {
            apiMyLikes().then(function (rows) {
                hydrateAndRender((rows || []).map(function (l) {
                    return { itemId: l.itemId, ratedAt: l.likedAt };
                }));
            });
        } else if (_overlayView === 'diary') {
            // Proper diary source now — allows rewatch duplicates
            apiMyDiary().then(function (rows) {
                hydrateAndRender((rows || []).map(function (d) {
                    return {
                        itemId: d.itemId,
                        stars: d.stars,
                        review: d.review,
                        containsSpoilers: !!d.containsSpoilers,
                        ratedAt: d.watchedAt,
                        rewatch: d.rewatch
                    };
                }));
            });
        } else if (_overlayView === 'recs') {
            apiRecommendations(60).then(function (rows) {
                _recsPool = rows || [];
                // Initial render picks the first 30 by community rating;
                // the "Reshuffle" button rerolls from the full pool.
                var first = _recsPool.slice(0, 30).map(function (r) { return { itemId: r.itemId }; });
                hydrateAndRender(first);
            });
        } else if (_overlayView === 'lists') {
            _overlayData = [];
            renderOverlayGrid();
        } else if (_overlayView === 'reviews') {
            _overlayData = [];
            renderOverlayGrid();
        } else if (_overlayView === 'members') {
            apiListMembers().then(function (rows) { renderMembersGrid(rows || []); });
        } else if (_overlayView === 'member-profile') {
            if (!_profileUserId) { _overlayView = 'members'; loadOverlayView(); return; }
            apiMemberProfile(_profileUserId).then(function (p) { renderMemberProfile(p); });
        } else if (_overlayView === 'activity') {
            apiActivityFeed(150).then(function (rows) { renderActivityFeed(rows || []); });
        } else if (_overlayView === 'compare') {
            if (!_compareWith) { _overlayView = 'members'; loadOverlayView(); return; }
            apiCompare(getUserId(), _compareWith).then(function (d) { _compareData = d; renderCompareView(d); });
        }
    }

    // ── Members grid + profile view ───────────────────────────────────────
    //
    // Members tab shows a compact card per Jellyfin user (avatar, name,
    // followers/following counts, Follow/Unfollow button, click-through to
    // profile). Profile view shows a Letterboxd-flavored bento: avatar +
    // follow chrome, stats row, Top 4 with category tabs (Movies/Series/
    // Anime/All), recent ratings strip, capped recent diary, watchlist +
    // likes strips, "view all" buttons, redesigned histogram, Letterboxd-
    // style aggregate stats panel. View-all sub-pages and follower/following
    // lists reuse the same profile chrome.

    function renderMembersGrid(members) {
        var gridWrap = _overlay.querySelector('.ir-ov-grid-wrap');
        _membersCache = members || [];
        // Apply search filter client-side; fast and avoids server round-trips
        // every keystroke. The MembersSearch endpoint is still available for
        // future server-side filtering if the user list ever grows large.
        var q = (_membersSearchQ || '').trim().toLowerCase();
        var filtered = q
            ? _membersCache.filter(function (m) { return (m.name || '').toLowerCase().indexOf(q) !== -1; })
            : _membersCache;

        var searchHtml =
            '<div class="ir-mem-search-row">' +
                '<input class="ir-mem-search" type="text" placeholder="' + esc(tr('members.search_members', null, 'Search members…')) + '" value="' + esc(_membersSearchQ) + '" />' +
                (q ? '<button class="ir-mem-search-clear" type="button" title="Clear">✕</button>' : '') +
            '</div>';

        if (filtered.length === 0) {
            gridWrap.innerHTML = searchHtml +
                (q
                    ? '<div class="ir-ov-empty">No members match “' + esc(q) + '”.</div>'
                    : '<div class="ir-ov-empty">No members on this server yet.</div>');
            wireMembersSearch(gridWrap);
            return;
        }

        // Members cards v5 — large Letterboxd-style profile cell:
        //   row 1: avatar | name + handle row + stats grid (rated / avg / followers / following)
        //   row 2: Top 4 thumbnails strip
        //   row 3: full-width Follow button
        // Thumbnail posters are hydrated lazily after render via getItemsMeta.
        var html = searchHtml + '<div class="ir-mem-grid ir-mem-grid-v5">';
        // Collect every Top4 itemId across visible cards so we hydrate once.
        var allTopIds = {};
        filtered.forEach(function (m) {
            (m.top4Ids || []).forEach(function (id) { if (id) allTopIds[id] = 1; });
        });

        filtered.forEach(function (m) {
            var img = m.hasImage
                ? _ST_BASE + '/Users/' + encodeURIComponent(m.id) + '/Images/Primary?fillHeight=200&fillWidth=200&quality=90'
                : null;
            var avatar = img
                ? '<img class="ir-mem-avatar-img" src="' + esc(img) + '" alt="" loading="lazy" />'
                : '<span class="ir-mem-avatar-fallback">' + esc((m.name || '?').charAt(0).toUpperCase()) + '</span>';
            var followBtn;
            if (m.isSelf) {
                followBtn = '<span class="ir-mem-card-self">your profile</span>';
            } else {
                followBtn =
                    '<button class="ir-mem-follow-btn ' + (m.isFollowing ? 'ir-mem-follow-on' : '') + '" data-uid="' + esc(m.id) + '" type="button">' +
                        (m.isFollowing
                            ? '<span class="ir-follow-text-following">Following</span>'
                            : 'Follow') +
                    '</button>' +
                    '<button class="ir-mem-compare-btn" data-uid="' + esc(m.id) + '" type="button" title="Compare taste with ' + esc(m.name || '') + '">⇄</button>';
            }

            // Top 4 thumbnail slots — actual <img> tags so we can react to
            // load failures (Person items without primary images, etc) by
            // swapping to the title-initial fallback. We always set a src
            // even before the meta hydrate so Jellyfin's tagless URL works.
            var topSlots = '';
            for (var ti = 0; ti < 4; ti++) {
                var iid = (m.top4Ids || [])[ti];
                if (iid) {
                    var initialSrc = _ST_BASE + '/Items/' + iid + '/Images/Primary?fillHeight=180&fillWidth=120&quality=90';
                    topSlots +=
                        '<span class="ir-mem-card-top4-slot" data-iid="' + esc(iid) + '">' +
                            '<img class="ir-mem-card-top4-img" src="' + esc(initialSrc) + '" loading="lazy" alt="" ' +
                            'onerror="this.classList.add(\'ir-mem-card-top4-failed\')" />' +
                        '</span>';
                } else {
                    topSlots += '<span class="ir-mem-card-top4-slot ir-mem-card-top4-empty"></span>';
                }
            }

            var avgStr = m.avgRating > 0 ? m.avgRating.toFixed(2) + '★' : '—';

            html +=
                '<div class="ir-mem-card ir-mem-card-v5">' +
                    '<button class="ir-mem-card-body" data-uid="' + esc(m.id) + '" data-uname="' + esc(m.name) + '" type="button">' +
                        '<div class="ir-mem-card-row1">' +
                            '<span class="ir-mem-avatar">' + avatar + '</span>' +
                            '<div class="ir-mem-card-meta">' +
                                '<div class="ir-mem-card-name-row">' +
                                    '<span class="ir-mem-name">' + esc(m.name) + '</span>' +
                                    (m.isSelf ? '<span class="ir-mem-you-pill">YOU</span>' : '') +
                                '</div>' +
                                '<div class="ir-mem-card-statgrid">' +
                                    '<span><b>' + (m.ratingsCount|0) + '</b> ' + tr('count.rated', null, 'rated') + '</span>' +
                                    '<span><b>' + esc(avgStr) + '</b> avg</span>' +
                                    '<span><b>' + (m.watchlistCount|0) + '</b> watchlist</span>' +
                                    '<span><b>' + (m.likesCount|0) + '</b> liked</span>' +
                                    '<span><b>' + (m.followersCount|0) + '</b> followers</span>' +
                                    '<span><b>' + (m.followingCount|0) + '</b> following</span>' +
                                '</div>' +
                            '</div>' +
                        '</div>' +
                        '<div class="ir-mem-card-top4">' + topSlots + '</div>' +
                    '</button>' +
                    '<div class="ir-mem-card-foot">' + followBtn + '</div>' +
                '</div>';
        });
        html += '</div>';
        gridWrap.innerHTML = html;
        gridWrap.querySelectorAll('.ir-mem-card-body').forEach(function (btn) {
            btn.addEventListener('click', function () {
                _profileUserId = btn.getAttribute('data-uid');
                _profileUserName = btn.getAttribute('data-uname') || '';
                _profileTab = 'overview';
                _profileTopCat = 'all';
                _overlayView = 'member-profile';
                loadOverlayView();
            });
        });
        gridWrap.querySelectorAll('.ir-mem-follow-btn').forEach(function (btn) {
            btn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var uid = btn.getAttribute('data-uid');
                var on = btn.classList.contains('ir-mem-follow-on');
                btn.disabled = true;
                (on ? apiUnfollow(uid) : apiFollow(uid)).finally(function () {
                    btn.disabled = false;
                    apiListMembers().then(function (rows) { renderMembersGrid(rows || []); });
                });
            });
        });
        // Compare button on each member card
        gridWrap.querySelectorAll('.ir-mem-compare-btn').forEach(function (btn) {
            btn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                _compareWith = btn.getAttribute('data-uid');
                _compareData = null;
                _overlayView = 'compare';
                loadOverlayView();
            });
        });
        wireMembersSearch(gridWrap);
        // Top 4 thumbnails are <img> tags now with src set inline at render
        // time — no hydration pass needed. The onerror handler in the
        // markup tags failures so CSS can show a fallback.
        try { if (_overlay) scrubTranslations(_overlay); } catch (e) {}
    }

    // Activity feed — chronological list of recent ratings + diary entries +
    // reviews from the users you follow (or everyone on the server).
    function renderActivityFeed(entries) {
        var gridWrap = _overlay.querySelector('.ir-ov-grid-wrap');
        var scopeChips =
            '<div class="ir-act-scope">' +
                '<button class="ir-act-scope-btn ' + (_activityScope === 'following' ? 'ir-act-scope-on' : '') + '" data-scope="following" type="button">From people I follow</button>' +
                '<button class="ir-act-scope-btn ' + (_activityScope === 'everyone'  ? 'ir-act-scope-on' : '') + '" data-scope="everyone" type="button">Everyone</button>' +
            '</div>';
        if (!entries.length) {
            gridWrap.innerHTML = scopeChips + '<div class="ir-ov-empty">No activity yet.</div>';
            wireActivityScope(gridWrap);
            return;
        }
        // Hydrate posters once via getItemsMeta.
        var ids = {};
        entries.forEach(function (e) { if (e.itemId) ids[e.itemId] = 1; });
        getItemsMeta(Object.keys(ids)).then(function (meta) {
            function poster(itemId) {
                var m = meta[itemId];
                if (m && m.imageTag) {
                    return '<img class="ir-act-poster-img" loading="lazy" src="' +
                        esc(_ST_BASE + '/Items/' + itemId + '/Images/Primary?fillHeight=180&fillWidth=120&quality=90&tag=' + m.imageTag) +
                        '" alt="" />';
                }
                return '<span class="ir-mem-poster-empty">' + esc((m && m.name) ? m.name.charAt(0) : '?') + '</span>';
            }
            function titleOf(id) { var m = meta[id]; return m && m.name ? m.name : '—'; }
            function userAvatar(e) {
                if (e.hasImage) {
                    return '<img class="ir-act-avatar-img" src="' + esc(_ST_BASE + '/Users/' + encodeURIComponent(e.userId) + '/Images/Primary?fillHeight=120&fillWidth=120&quality=90') + '" alt="" />';
                }
                return '<span class="ir-mem-avatar-fallback">' + esc((e.userName || '?').charAt(0).toUpperCase()) + '</span>';
            }
            function starRowHtml(stars) {
                if (stars == null) return '';
                var out = '<span class="ir-mem-stars">';
                var s = Math.round(stars * 2) / 2;
                for (var i = 1; i <= 5; i++) {
                    var v = s - (i - 1);
                    if (v >= 1)        out += '<span class="ir-mem-star ir-mem-star-full">★</span>';
                    else if (v >= 0.5) out += '<span class="ir-mem-star ir-mem-star-half">★</span>';
                    else               out += '<span class="ir-mem-star">★</span>';
                }
                return out + '</span>';
            }
            function fmtDate(t) { try { return new Date(t).toLocaleDateString(undefined, { day:'numeric', month:'short' }); } catch (e) { return ''; } }
            function actionLabel(e) {
                if (e.kind === 'review') return 'reviewed';
                if (e.kind === 'rating') return 'rated';
                return e.rewatch ? 'rewatched' : 'watched';
            }
            var html = scopeChips + '<ul class="ir-act-list">' + entries.map(function (e) {
                return '<li class="ir-act-row" data-iid="' + esc(e.itemId) + '">' +
                    '<button class="ir-act-user" data-uid="' + esc(e.userId) + '" type="button">' +
                        '<span class="ir-mem-avatar ir-act-avatar">' + userAvatar(e) + '</span>' +
                    '</button>' +
                    '<span class="ir-act-poster" data-iid="' + esc(e.itemId) + '">' + poster(e.itemId) + '</span>' +
                    '<span class="ir-act-meta">' +
                        '<span class="ir-act-line">' +
                            '<b>' + esc(e.userName || '') + '</b> ' + actionLabel(e) +
                            ' <span class="ir-act-title">' + esc(titleOf(e.itemId)) + '</span>' +
                            (e.stars != null ? ' ' + starRowHtml(e.stars) : '') +
                            (e.rewatch && e.kind !== 'rating' ? ' <span class="ir-act-rewatch">rewatch</span>' : '') +
                        '</span>' +
                        (e.review ? reviewBlock('span', 'ir-act-review', e.review, e.containsSpoilers, _isMe(e.userId), 'line') : '') +
                        '<span class="ir-act-when">' + esc(fmtDate(e.when)) + '</span>' +
                    '</span>' +
                '</li>';
            }).join('') + '</ul>';
            gridWrap.innerHTML = html;
            wireActivityScope(gridWrap);
            // Click avatar → open profile; click poster/row → open item.
            gridWrap.querySelectorAll('.ir-act-user').forEach(function (btn) {
                btn.addEventListener('click', function (ev) {
                    ev.stopPropagation();
                    _profileUserId = btn.getAttribute('data-uid');
                    _profileTab = 'overview';
                    _overlayView = 'member-profile';
                    loadOverlayView();
                });
            });
            gridWrap.querySelectorAll('.ir-act-row[data-iid]').forEach(function (row) {
                row.addEventListener('click', function (ev) {
                    if (ev.target.closest('button,a')) return;
                    try { closeOverlay(true); } catch (e) {}
                    location.hash = '#!/details?id=' + encodeURIComponent(row.getAttribute('data-iid'));
                });
            });
            try { if (_overlay) scrubTranslations(_overlay); } catch (e) {}
        });
    }

    // Compare view — side-by-side: similarity score, biggest disagreements,
    // films one user loved that the other hasn't seen.
    function renderCompareView(d) {
        var gridWrap = _overlay.querySelector('.ir-ov-grid-wrap');
        if (!d) {
            gridWrap.innerHTML =
                '<div class="ir-mem-prof-head"><button class="ir-mem-back" type="button">← Back</button></div>' +
                '<div class="ir-ov-empty">Could not load comparison.</div>';
            wireProfileBack(gridWrap);
            return;
        }
        var ids = {};
        (d.rows || []).forEach(function (r) { ids[r.itemId] = 1; });
        (d.aOnlyTop || []).forEach(function (id) { ids[id] = 1; });
        (d.bOnlyTop || []).forEach(function (id) { ids[id] = 1; });
        getItemsMeta(Object.keys(ids)).then(function (meta) {
            function poster(itemId, h, w) {
                var m = meta[itemId];
                h = h || 180; w = w || 120;
                if (m && m.imageTag) {
                    return '<img class="ir-mem-poster-img" loading="lazy" src="' +
                        esc(_ST_BASE + '/Items/' + itemId + '/Images/Primary?fillHeight=' + h + '&fillWidth=' + w + '&quality=90&tag=' + m.imageTag) +
                        '" alt="" />';
                }
                return '<span class="ir-mem-poster-empty">' + esc((m && m.name) ? m.name.charAt(0) : '?') + '</span>';
            }
            function titleOf(id) { var m = meta[id]; return m && m.name ? m.name : '—'; }

            var simPct = (d.similarity != null ? Math.round(((d.similarity + 1) / 2) * 100) : 0); // map -1..+1 -> 0..100
            var simLabel = d.overlapCount < 3 ? 'too few overlaps' :
                           d.similarity >= 0.7 ? 'twins'    :
                           d.similarity >= 0.4 ? 'aligned'  :
                           d.similarity >= 0.1 ? 'somewhat' :
                           d.similarity >= -0.2 ? 'mixed'   : 'opposites';
            var simHue = d.similarity >= 0.4 ? '#4cd96b' : d.similarity >= 0.1 ? '#f4c430' : '#cc2020';

            // Avatar urls — Jellyfin user image, falls back to initial chip on error.
            function userAvatar(uid, name, side) {
                var initial = (name || '?').charAt(0).toUpperCase();
                return '<span class="ir-mem-cmp-avatar ir-mem-cmp-avatar-' + side + '">' +
                    '<img loading="lazy" src="' + _ST_BASE + '/Users/' + encodeURIComponent(uid) + '/Images/Primary?fillHeight=120&fillWidth=120&quality=90" alt="" onerror="this.remove()" />' +
                    '<span class="ir-mem-cmp-avatar-letter">' + esc(initial) + '</span>' +
                '</span>';
            }

            var head = '<div class="ir-mem-prof-head">' +
                '<button class="ir-mem-back" type="button">← Back</button>' +
                '<span class="ir-mem-prof-name">Compare</span>' +
            '</div>';

            // VS header — both avatars + names + totals in a nice big band.
            var vsHead =
                '<div class="ir-mem-cmp-vs">' +
                    '<div class="ir-mem-cmp-side ir-mem-cmp-side-a">' +
                        userAvatar(d.a, d.aName, 'a') +
                        '<div class="ir-mem-cmp-side-name">' + esc(d.aName || '') + '</div>' +
                        '<div class="ir-mem-cmp-side-stat"><b>' + (d.aTotalRated|0) + '</b> rated · avg <b>' + (d.aAvg||0).toFixed(2) + '★</b></div>' +
                    '</div>' +
                    '<div class="ir-mem-cmp-vs-pip">VS</div>' +
                    '<div class="ir-mem-cmp-side ir-mem-cmp-side-b">' +
                        userAvatar(d.b, d.bName, 'b') +
                        '<div class="ir-mem-cmp-side-name">' + esc(d.bName || '') + '</div>' +
                        '<div class="ir-mem-cmp-side-stat"><b>' + (d.bTotalRated|0) + '</b> rated · avg <b>' + (d.bAvg||0).toFixed(2) + '★</b></div>' +
                    '</div>' +
                '</div>';

            var simBlock =
                '<div class="ir-mem-cmp-hero" style="border-color:' + simHue + '40">' +
                    '<div class="ir-mem-cmp-score" style="color:' + simHue + '">' +
                        '<span class="ir-mem-cmp-score-v">' + simPct + '<small>%</small></span>' +
                        '<span class="ir-mem-cmp-score-l">taste similarity</span>' +
                    '</div>' +
                    '<div class="ir-mem-cmp-summary">' +
                        '<div><b>' + (d.overlapCount|0) + '</b> films you both rated</div>' +
                        '<div class="ir-mem-cmp-tag" style="background:' + simHue + '22;color:' + simHue + ';border-color:' + simHue + '55">' + esc(simLabel) + '</div>' +
                    '</div>' +
                '</div>';

            // Quick stats tile-grid
            var statTiles =
                '<div class="ir-mem-cmp-tiles">' +
                    tile((d.agree|0),       'agree (within 0.5★)', '#4cd96b') +
                    tile((d.bothLoved|0),   'both loved (≥4★)',    '#f4c430') +
                    tile((d.bothHated|0),   'both meh (≤2.5★)',    '#cc2020') +
                    tile((d.aHigher|0),     esc(d.aName) + ' rates higher', '#60a5fa') +
                    tile((d.bHigher|0),     esc(d.bName) + ' rates higher', '#c084fc') +
                '</div>';
            function tile(v, l, c) {
                return '<div class="ir-mem-cmp-tile">' +
                    '<span class="ir-mem-cmp-tile-v" style="color:' + c + '">' + v + '</span>' +
                    '<span class="ir-mem-cmp-tile-l">' + l + '</span>' +
                '</div>';
            }

            // Side-by-side mini histograms across all ratings, 10 buckets 0.5..5.
            function histPanel(name, hist, avg, side) {
                var max = 0; (hist || []).forEach(function (n) { if (n > max) max = n; });
                if (!max) max = 1;
                var bars = (hist || []).map(function (n, i) {
                    var pct = Math.round((n / max) * 100);
                    var stars = ((i + 1) / 2).toFixed(1);
                    return '<span class="ir-mem-cmp-hist-bar' + (n ? '' : ' ir-mem-cmp-hist-bar-empty') + '" title="' + stars + '★ · ' + n + '">' +
                        '<span class="ir-mem-cmp-hist-fill ir-mem-cmp-hist-fill-' + side + '" style="height:' + pct + '%"></span>' +
                    '</span>';
                }).join('');
                return '<div class="ir-mem-cmp-hist-panel">' +
                    '<div class="ir-mem-cmp-hist-head">' +
                        '<span class="ir-mem-cmp-hist-name">' + esc(name) + '</span>' +
                        '<span class="ir-mem-cmp-hist-avg">avg <b>' + (avg||0).toFixed(2) + '★</b></span>' +
                    '</div>' +
                    '<div class="ir-mem-cmp-hist">' + bars + '</div>' +
                    '<div class="ir-mem-cmp-hist-axis"><span>½★</span><span>2½★</span><span>5★</span></div>' +
                '</div>';
            }
            var histBlock =
                '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">Rating distributions</h5>' +
                    '<div class="ir-mem-cmp-hists">' +
                        histPanel(d.aName, d.aHist, d.aAvg, 'a') +
                        histPanel(d.bName, d.bHist, d.bAvg, 'b') +
                    '</div>' +
                '</div>';

            // Films you BOTH loved (NEW) — feels positive, balances the disagreement section.
            var agreedHtml = '';
            if (d.agreedTop && d.agreedTop.length) {
                agreedHtml = '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">Films you both loved</h5>' +
                    '<div class="ir-mem-strip">' + d.agreedTop.map(function (iid) {
                        return '<div class="ir-mem-poster ir-mem-poster-s" data-iid="' + esc(iid) + '" title="' + esc(titleOf(iid)) + '">' + poster(iid) + '</div>';
                    }).join('') + '</div></div>';
            }

            // Biggest disagreements row
            var rowsHtml = '';
            if (d.rows && d.rows.length) {
                rowsHtml = '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">Biggest disagreements</h5>' +
                    '<ul class="ir-mem-cmp-rows">' + d.rows.slice(0, 12).map(function (r) {
                        return '<li class="ir-mem-cmp-row" data-iid="' + esc(r.itemId) + '">' +
                            '<span class="ir-mem-poster ir-mem-poster-xs" data-iid="' + esc(r.itemId) + '">' + poster(r.itemId) + '</span>' +
                            '<span class="ir-mem-cmp-row-meta">' +
                                '<span class="ir-mem-cmp-row-title">' + esc(titleOf(r.itemId)) + '</span>' +
                                '<span class="ir-mem-cmp-row-stars">' +
                                    '<span class="ir-mem-cmp-row-side">' + esc(d.aName) + ' <b>' + _fmtScoreStar(r.aStars, '') + '</b></span>' +
                                    '<span class="ir-mem-cmp-row-vs">vs</span>' +
                                    '<span class="ir-mem-cmp-row-side">' + esc(d.bName) + ' <b>' + _fmtScoreStar(r.bStars, '') + '</b></span>' +
                                '</span>' +
                            '</span>' +
                            '<span class="ir-mem-cmp-row-delta" style="color:' + (r.delta > 0 ? '#60a5fa' : '#c084fc') + '">' + (r.delta > 0 ? '+' : '') + r.delta.toFixed(1) + '★</span>' +
                        '</li>';
                    }).join('') + '</ul></div>';
            }

            // A-only and B-only top picks
            function pickStrip(ids, label) {
                if (!ids || !ids.length) return '';
                return '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">' + label + '</h5>' +
                    '<div class="ir-mem-strip">' + ids.map(function (iid) {
                        return '<div class="ir-mem-poster ir-mem-poster-s" data-iid="' + esc(iid) + '" title="' + esc(titleOf(iid)) + '">' + poster(iid) + '</div>';
                    }).join('') + '</div></div>';
            }
            var aOnly = pickStrip(d.aOnlyTop, esc(d.aName) + ' loved · ' + esc(d.bName) + ' hasn\'t rated');
            var bOnly = pickStrip(d.bOnlyTop, esc(d.bName) + ' loved · ' + esc(d.aName) + ' hasn\'t rated');

            // Empty / too-few-overlaps state
            var body;
            if (d.overlapCount < 3) {
                body = head + vsHead +
                    '<div class="ir-mem-cmp-empty">' +
                        '<div class="ir-mem-cmp-empty-pip">⇄</div>' +
                        '<div class="ir-mem-cmp-empty-h">Not enough overlap yet</div>' +
                        '<div class="ir-mem-cmp-empty-p">You\'ve both rated <b>' + (d.overlapCount|0) + '</b> film' + (d.overlapCount === 1 ? '' : 's') + '. Rate at least 3 of the same titles to unlock similarity, distributions, and disagreement breakdowns.</div>' +
                    '</div>' +
                    aOnly + bOnly;
            } else {
                body = head + vsHead + simBlock + statTiles + histBlock + agreedHtml + rowsHtml + aOnly + bOnly;
            }
            gridWrap.innerHTML = '<div class="ir-mem-profile">' + body + '</div>';
            wireProfileBack(gridWrap);
            wireProfilePosters(gridWrap);
            // Click compare row → film details
            gridWrap.querySelectorAll('.ir-mem-cmp-row[data-iid]').forEach(function (row) {
                row.addEventListener('click', function () {
                    try { closeOverlay(true); } catch (e) {}
                    location.hash = '#!/details?id=' + encodeURIComponent(row.getAttribute('data-iid'));
                });
            });
            try { if (_overlay) scrubTranslations(_overlay); } catch (e) {}
        });
    }

    function wireActivityScope(scope) {
        scope.querySelectorAll('.ir-act-scope-btn').forEach(function (b) {
            b.addEventListener('click', function () {
                var s = b.getAttribute('data-scope') || 'following';
                if (s === _activityScope) return;
                _activityScope = s;
                loadOverlayView();
            });
        });
    }

    function wireMembersSearch(scope) {
        var input = scope.querySelector('.ir-mem-search');
        var clear = scope.querySelector('.ir-mem-search-clear');
        if (input) {
            // Re-render on every keystroke against the cached members list
            // so search feels instant. We don't refetch from the server.
            input.addEventListener('input', function () {
                _membersSearchQ = input.value || '';
                renderMembersGrid(_membersCache);
                // Restore caret position after re-render.
                var newInput = scope.querySelector('.ir-mem-search');
                if (newInput) { newInput.focus(); newInput.setSelectionRange(_membersSearchQ.length, _membersSearchQ.length); }
            });
        }
        if (clear) {
            clear.addEventListener('click', function () {
                _membersSearchQ = '';
                renderMembersGrid(_membersCache);
            });
        }
    }

    function renderMemberProfile(p) {
        var gridWrap = _overlay.querySelector('.ir-ov-grid-wrap');
        if (!p) {
            gridWrap.innerHTML =
                '<div class="ir-ov-empty">Could not load this profile.</div>' +
                '<div style="margin-top:14px"><button class="ir-mem-back" type="button">← Back to Members</button></div>';
            wireProfileBack(gridWrap);
            return;
        }
        // Collect every itemId we need posters for. Bucketed Top 4s + the
        // mixed Top 4 + recent ratings + diary + watchlist + likes.
        var ids = {};
        function collectIds(arr) { (arr || []).forEach(function (it) { ids[it.itemId || it] = 1; }); }
        collectIds(p.top4); collectIds(p.top4Movies); collectIds(p.top4Series); collectIds(p.top4Anime);
        collectIds(p.recentRatings); collectIds(p.diary); collectIds(p.watchlist); collectIds(p.likes);
        var idList = Object.keys(ids);

        getItemsMeta(idList).then(function (meta) {
            _profileCache = p;
            _profileMetaCache = meta;
            renderProfileScreen();
            // Lazy-load heavy stats. Hits a separate endpoint with server-side
            // caching so repeat visits return instantly. The stats card shows
            // a loading shimmer until this resolves.
            if (_profileStatsForId !== p.id) {
                _profileStatsForId = p.id;
                _profileStatsCache = null;
                apiMemberStats(p.id).then(function (extra) {
                    _profileStatsCache = extra;
                    if (_profileUserId === p.id) {
                        renderStatsBundle(extra, p.stats);
                    }
                });
            } else if (_profileStatsCache) {
                // Already loaded for this profile in this session — paint immediately.
                renderStatsBundle(_profileStatsCache, p.stats);
            }
        });
    }

    // Render the profile DOM based on the current sub-state. Re-callable
    // from any in-profile control without re-fetching the DTO.
    function renderProfileScreen() {
        if (!_profileCache || !_profileMetaCache) return;
        var gridWrap = _overlay.querySelector('.ir-ov-grid-wrap');
        var p = _profileCache, meta = _profileMetaCache;

        if (_profileTab === 'all-watchlist' || _profileTab === 'all-liked' || _profileTab === 'all-diary') {
            gridWrap.innerHTML = buildProfileListPage(p, meta, _profileTab);
        } else if (_profileTab === 'ratings-at-star') {
            gridWrap.innerHTML = buildProfileRatingsAtStarPage(p, meta, _profileStarFilter);
        } else if (_profileTab === 'all-ratings') {
            gridWrap.innerHTML = buildProfileAllRatingsPage(p, meta);
        } else if (_profileTab === 'year-review') {
            // Paints and wires itself (it re-paints when the data arrives).
            renderYearReview(gridWrap, p);
            try {
                var yirScroller = _overlay && (_overlay.querySelector('.ir-ov-body') || gridWrap);
                if (yirScroller) yirScroller.scrollTop = 0;
            } catch (e) {}
            return;
        } else if (_profileTab === 'year-detail') {
            gridWrap.innerHTML = buildProfileYearDetailPage(p, meta, _profileYearFilter);
        } else if (_profileTab === 'followers' || _profileTab === 'following') {
            gridWrap.innerHTML = buildProfileFollowPage(p, _profileTab);
            apiFollowList(p.id, _profileTab).then(function (rows) {
                var holder = gridWrap.querySelector('.ir-mem-followlist');
                if (!holder) return;
                holder.innerHTML = buildFollowCardsHtml(rows || []);
                holder.querySelectorAll('.ir-mem-card-body').forEach(function (btn) {
                    btn.addEventListener('click', function () {
                        _profileUserId = btn.getAttribute('data-uid');
                        _profileTab = 'overview';
                        _profileTopCat = 'all';
                        loadOverlayView();
                    });
                });
                holder.querySelectorAll('.ir-mem-follow-btn').forEach(function (b2) {
                    b2.addEventListener('click', function (ev) {
                        ev.stopPropagation();
                        var uid = b2.getAttribute('data-uid');
                        var on = b2.classList.contains('ir-mem-follow-on');
                        b2.disabled = true;
                        (on ? apiUnfollow(uid) : apiFollow(uid)).finally(function () { renderProfileScreen(); });
                    });
                });
            });
        } else {
            gridWrap.innerHTML = buildMemberProfileHtml(p, meta);
            // Re-paint already-loaded stats if we have them so back-from-
            // sub-page doesn't show "Loading stats…" again.
            if (_profileStatsCache && _profileStatsForId === p.id) {
                renderStatsBundle(_profileStatsCache, p.stats);
            }
        }
        wireProfileBack(gridWrap);
        wireProfilePosters(gridWrap);
        wireProfileNav(gridWrap);
        // Scroll the overlay's scrollable region back to the top whenever a
        // new sub-page (or initial profile view) is rendered. Without this,
        // navigating from the bottom of the profile into "View all liked"
        // dropped you halfway down the new page.
        try {
            var scroller = _overlay && (_overlay.querySelector('.ir-ov-body') || _overlay.querySelector('.ir-ov-grid-wrap') || _overlay);
            if (scroller && typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: 0, behavior: 'auto' });
            else if (scroller) scroller.scrollTop = 0;
        } catch (e) {}
        try { if (_overlay) scrubTranslations(_overlay); } catch (e) {}
    }

    function wireProfileBack(scope) {
        scope.querySelectorAll('.ir-mem-back').forEach(function (btn) {
            btn.addEventListener('click', function () {
                if (_profileTab !== 'overview') {
                    _profileTab = 'overview';
                    _profileSubFilter = 'all';
                    _profileStarFilter = null;
                    _profileYearFilter = null;
                    renderProfileScreen();
                    return;
                }
                _profileUserId = null;
                _profileUserName = '';
                _profileCache = null;
                _profileMetaCache = null;
                _profileStatsCache = null;
                _profileStatsForId = null;
                _profileSubFilter = 'all';
                _profileStarFilter = null;
                _profileMediaTab = 'movie';
                _overlayView = 'members';
                loadOverlayView();
            });
        });
    }

    function wireProfilePosters(scope) {
        function navigate(iid) {
            if (!iid) return;
            // Close StarTrack overlay so item details renders cleanly.
            try { closeOverlay(true); } catch (e) {}
            // Also collapse the Jellyfin nav drawer if it's open. The web
            // client doesn't expose a direct "close drawer" API, so trigger
            // it via a click on the open backdrop or by stripping the open
            // class from the drawer host.
            try {
                var d = document.querySelector('.mainDrawer.is-open, #mainDrawer.is-open, .mainDrawer-open');
                if (d) d.classList.remove('is-open', 'mainDrawer-open');
                var bd = document.querySelector('.dialogBackdropOpened, .mainDrawer-backdrop.opened, .mainDrawerHandle');
                if (bd && bd.click) bd.click();
            } catch (e) {}
            location.hash = '#!/details?id=' + encodeURIComponent(iid);
        }
        scope.querySelectorAll('.ir-mem-poster[data-iid]').forEach(function (el) {
            el.addEventListener('click', function () { navigate(el.getAttribute('data-iid')); });
        });
        // Diary rows + All-Ratings rows: clickable across the whole row
        scope.querySelectorAll('.ir-mem-diary-row[data-iid], .ir-mem-allratings-row[data-iid]').forEach(function (row) {
            row.addEventListener('click', function (ev) {
                if (ev.target.closest('button,a')) return;
                navigate(row.getAttribute('data-iid'));
            });
        });
    }

    function wireProfileNav(scope) {
        // Top-4 category sub-tabs
        scope.querySelectorAll('.ir-mem-topcat').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var cat = btn.getAttribute('data-cat') || 'all';
                if (cat === _profileTopCat) return;
                _profileTopCat = cat;
                renderProfileScreen();
            });
        });
        // View-all buttons jump into a dedicated sub-page
        scope.querySelectorAll('.ir-mem-viewall').forEach(function (btn) {
            btn.addEventListener('click', function () {
                _profileTab = btn.getAttribute('data-tab') || 'overview';
                renderProfileScreen();
            });
        });
        // Follow button on the profile head
        var followBtn = scope.querySelector('.ir-mem-prof-follow');
        if (followBtn) {
            followBtn.addEventListener('click', function () {
                if (!_profileCache) return;
                var on = followBtn.classList.contains('ir-mem-follow-on');
                followBtn.disabled = true;
                (on ? apiUnfollow(_profileCache.id) : apiFollow(_profileCache.id)).finally(function () {
                    apiMemberProfile(_profileCache.id).then(function (p) {
                        if (p) {
                            _profileCache = p;
                            renderProfileScreen();
                        }
                    });
                });
            });
        }
        // Follower/Following count → list view
        scope.querySelectorAll('.ir-mem-follow-link').forEach(function (a) {
            a.addEventListener('click', function () {
                _profileTab = a.getAttribute('data-which') || 'followers';
                renderProfileScreen();
            });
        });
        // Type-filter chips on view-all sub-pages
        scope.querySelectorAll('.ir-mem-typefilter-btn').forEach(function (b) {
            b.addEventListener('click', function () {
                var f = b.getAttribute('data-f') || 'all';
                if (f === _profileSubFilter) return;
                _profileSubFilter = f;
                renderProfileScreen();
            });
        });
        // Click a histogram bar to see the films rated at that star value.
        scope.querySelectorAll('.ir-mem-bar[data-stars]').forEach(function (b) {
            b.addEventListener('click', function () {
                _profileStarFilter = b.getAttribute('data-stars');
                _profileTab = 'ratings-at-star';
                renderProfileScreen();
            });
        });
        // Media-breakdown tabs (Films / TV / Anime)
        scope.querySelectorAll('.ir-mem-mediatab').forEach(function (b) {
            b.addEventListener('click', function () {
                var t = b.getAttribute('data-mt') || 'movie';
                if (t === _profileMediaTab) return;
                _profileMediaTab = t;
                renderStatsBundle(_profileStatsCache, _profileCache && _profileCache.stats);
            });
        });
        // Sort buttons on the All-Ratings sub-page
        scope.querySelectorAll('.ir-mem-sortbtn').forEach(function (b) {
            b.addEventListener('click', function () {
                var s = b.getAttribute('data-s') || 'date-desc';
                if (s === _profileSortBy) return;
                _profileSortBy = s;
                renderProfileScreen();
            });
        });
        // Year in Review: the stats banner and the year-detail button.
        scope.querySelectorAll('[data-yir-open]').forEach(function (b) {
            b.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var y = parseInt(b.getAttribute('data-yir-open'), 10) || 0;
                if (!y) return;
                _profileYirYear = y;
                _profileTab = 'year-review';
                renderProfileScreen();
            });
        });
        // Year-card click → opens the dedicated year-detail sub-page with
        // every film rated that year (works for any profile, not just self).
        scope.querySelectorAll('.ir-mem-yearcard').forEach(function (card) {
            card.addEventListener('click', function (ev) {
                if (ev.target.closest('.ir-mem-yearcard-top')) return;
                var y = parseInt(card.getAttribute('data-year'), 10) || 0;
                if (!y) return;
                _profileYearFilter = y;
                _profileTab = 'year-detail';
                renderProfileScreen();
            });
        });
        // Activity timeline scope chips (Lifetime / This year / Last year / This month)
        scope.querySelectorAll('.ir-mem-tl-filter-btn').forEach(function (b) {
            b.addEventListener('click', function () {
                var s = b.getAttribute('data-tlscope') || 'all';
                if (s === _profileTimelineScope) return;
                _profileTimelineScope = s;
                renderStatsBundle(_profileStatsCache, _profileCache && _profileCache.stats);
            });
        });
    }

    function buildMemberProfileHtml(p, meta) {
        function poster(itemId, size) {
            var m = meta[itemId];
            if (m && m.imageTag) {
                // Bumped resolutions so thumbnails aren't blurry on retina.
                var s = size || 'm';
                var dims = s === 'l' ? 'fillHeight=540&fillWidth=360' :
                           s === 'm' ? 'fillHeight=360&fillWidth=240' :
                           s === 's' ? 'fillHeight=240&fillWidth=160' :
                                       'fillHeight=180&fillWidth=120'; // xs
                return '<img class="ir-mem-poster-img" loading="lazy" src="' +
                    esc(_ST_BASE + '/Items/' + itemId + '/Images/Primary?' + dims + '&quality=90&tag=' + m.imageTag) +
                    '" alt="" />';
            }
            return '<span class="ir-mem-poster-empty">' + esc((m && m.name) ? m.name.charAt(0) : '?') + '</span>';
        }
        function titleOf(id) { var m = meta[id]; return m && m.name ? m.name : '—'; }

        var avatar = p.hasImage
            ? '<img class="ir-mem-prof-img" src="' + esc(_ST_BASE + '/Users/' + encodeURIComponent(p.id) + '/Images/Primary?fillHeight=240&fillWidth=240&quality=90') + '" alt="" />'
            : '<span class="ir-mem-prof-fallback">' + esc((p.name || '?').charAt(0).toUpperCase()) + '</span>';

        // Follow button on the head — hidden when viewing your own profile.
        var followBtn = '';
        if (!p.isSelf) {
            var on = p.isFollowing;
            followBtn =
                '<button class="ir-mem-prof-follow ' + (on ? 'ir-mem-follow-on' : '') + '" type="button">' +
                    (on ? 'Following' : 'Follow') +
                '</button>';
        }

        // Pick which Top 4 list to show based on the active category tab.
        var top4 = (_profileTopCat === 'movies') ? (p.top4Movies || []) :
                   (_profileTopCat === 'series') ? (p.top4Series || []) :
                   (_profileTopCat === 'anime')  ? (p.top4Anime  || []) :
                                                   (p.top4 || []);
        var cats = [
            ['all',    'All',    (p.top4 || []).length],
            ['movies', 'Movies', (p.top4Movies || []).length],
            ['series', 'Series', (p.top4Series || []).length],
            ['anime',  'Anime',  (p.top4Anime  || []).length]
        ];
        var topCatTabs = cats.map(function (c) {
            return '<button class="ir-mem-topcat ' + (_profileTopCat === c[0] ? 'ir-mem-topcat-on' : '') + '" data-cat="' + c[0] + '" type="button">' +
                esc(c[1]) + ' <span class="ir-mem-topcat-n">' + c[2] + '</span></button>';
        }).join('');
        var top4Html = '';
        for (var i = 0; i < 4; i++) {
            var fid = top4[i];
            top4Html += fid
                ? '<div class="ir-mem-poster ir-mem-poster-m" data-iid="' + esc(fid) + '" title="' + esc(titleOf(fid)) + '">' + poster(fid, 'm') + '</div>'
                : '<div class="ir-mem-poster ir-mem-poster-m ir-mem-poster-blank"><span>+</span></div>';
        }

        // Histogram — back to the simple solid-bar style. No track, no
        // count above. Hover shows a popover with the count. Clickable
        // bars drill into films-rated-at-X.X. Pure neutral colors so the
        // yellow that's been getting flagged is gone.
        var maxBucket = 0;
        var keys = ['0.5','1.0','1.5','2.0','2.5','3.0','3.5','4.0','4.5','5.0'];
        keys.forEach(function (k) { var v = (p.histogram && p.histogram[k]) || 0; if (v > maxBucket) maxBucket = v; });
        var histHtml = '';
        keys.forEach(function (k) {
            var v = (p.histogram && p.histogram[k]) || 0;
            var pct = maxBucket > 0 ? Math.round((v / maxBucket) * 100) : 0;
            var clickable = v > 0;
            histHtml += '<button class="ir-mem-bar' + (v === 0 ? ' ir-mem-bar-empty' : '') + '" type="button" ' +
                (clickable ? 'data-stars="' + esc(k) + '"' : 'disabled') +
                ' title="' + esc(tr('stats.bar_tip', { n: v, stars: k }, '{n} films rated {stars}★')) + '">' +
                '<span class="ir-mem-bar-fill" style="height:' + pct + '%"></span>' +
                '<span class="ir-mem-bar-label">' + esc(k) + '</span>' +
                '<span class="ir-mem-bar-pop"><b>' + v + '</b> ' + esc(tr('stats.rated_word', null, 'rated')) + ' ' + esc(k) + '★</span>' +
                '</button>';
        });

        var stats = p.stats || {};
        // Header chips: ratings / diary / watchlist / likes / avg + clickable
        // followers + following links.
        var followers = stats.hideFollowerCount && !p.isSelf
            ? '<span class="ir-mem-stat-big ir-mem-stat-private" title="This user keeps their followers private"><b>•</b> followers</span>'
            : '<a class="ir-mem-stat-big ir-mem-follow-link" data-which="followers" href="javascript:void(0)"><b>' + (stats.followersCount|0) + '</b> followers</a>';
        var following = stats.hideFollowing && !p.isSelf
            ? '<span class="ir-mem-stat-big ir-mem-stat-private" title="This user keeps their following list private"><b>•</b> following</span>'
            : '<a class="ir-mem-stat-big ir-mem-follow-link" data-which="following" href="javascript:void(0)"><b>' + (stats.followingCount|0) + '</b> following</a>';
        // Spruced overview tile row — bigger numbers, soft separators,
        // each cell is its own block so the row never collapses to text.
        function tile(value, label, extra) {
            return '<div class="ir-mem-overview-tile' + (extra || '') + '">' +
                '<span class="ir-mem-overview-v">' + esc(String(value)) + '</span>' +
                '<span class="ir-mem-overview-l">' + esc(label) + '</span>' +
            '</div>';
        }
        function tileLink(value, label, which) {
            return '<a class="ir-mem-overview-tile ir-mem-overview-clickable ir-mem-follow-link" data-which="' + which + '" href="javascript:void(0)">' +
                '<span class="ir-mem-overview-v">' + esc(String(value)) + '</span>' +
                '<span class="ir-mem-overview-l">' + esc(label) + '</span>' +
            '</a>';
        }
        function tilePrivate(label) {
            return '<div class="ir-mem-overview-tile ir-mem-overview-private" title="Private">' +
                '<span class="ir-mem-overview-v">•</span>' +
                '<span class="ir-mem-overview-l">' + esc(label) + '</span>' +
            '</div>';
        }
        var statsHtml =
            '<div class="ir-mem-overview">' +
                tile(stats.ratingsCount|0, 'ratings') +
                tile(stats.diaryCount|0, 'diary') +
                tile(stats.watchlistCount|0, 'watchlist') +
                tile(stats.likesCount|0, 'likes') +
                tile(stats.ratingsCount > 0 ? (stats.averageRating || 0).toFixed(2) + '★' : '—', 'avg') +
                (stats.hideFollowerCount && !p.isSelf ? tilePrivate('followers') : tileLink(stats.followersCount|0, 'followers', 'followers')) +
                (stats.hideFollowing && !p.isSelf ? tilePrivate('following') : tileLink(stats.followingCount|0, 'following', 'following')) +
            '</div>';

        function strip(items, label, max, viewAllTab) {
            var list = (items || []).slice(0, max || 12);
            var hasMore = (items || []).length > list.length;
            if (list.length === 0) return '';
            var inner = list.map(function (it) {
                var iid = it.itemId || it;
                return '<div class="ir-mem-poster ir-mem-poster-s" data-iid="' + esc(iid) + '">' + poster(iid, 's') + '</div>';
            }).join('');
            var viewBtn = (viewAllTab && hasMore)
                ? '<button class="ir-mem-viewall" data-tab="' + esc(viewAllTab) + '" type="button">View all →</button>'
                : '';
            return '<div class="ir-mem-section">' +
                '<div class="ir-mem-section-head"><h4 class="ir-mem-section-title">' + esc(label) + '</h4>' + viewBtn + '</div>' +
                '<div class="ir-mem-strip">' + inner + '</div>' +
                '</div>';
        }

        // Recent diary — capped at 5 entries with a View-all → all-diary tab.
        var diaryHtml = '';
        if (p.diary && p.diary.length) {
            diaryHtml = '<div class="ir-mem-section">' +
                '<div class="ir-mem-section-head"><h4 class="ir-mem-section-title">Recent diary</h4>' +
                ((p.diary.length > 5)
                    ? '<button class="ir-mem-viewall" data-tab="all-diary" type="button">View all →</button>'
                    : '') +
                '</div><ul class="ir-mem-diary">';
            p.diary.slice(0, 5).forEach(function (d) {
                var when = '';
                try { when = new Date(d.watchedAt).toLocaleDateString(); } catch (e) {}
                var stars = (d.stars != null) ? Math.round(d.stars * 2) / 2 : null;
                var starsHtml = '';
                if (stars != null) {
                    starsHtml = '<span class="ir-mem-stars ir-mem-diary-stars-icons">';
                    for (var si = 1; si <= 5; si++) {
                        var v = stars - (si - 1);
                        if (v >= 1)        starsHtml += '<span class="ir-mem-star ir-mem-star-full">★</span>';
                        else if (v >= 0.5) starsHtml += '<span class="ir-mem-star ir-mem-star-half">★</span>';
                        else               starsHtml += '<span class="ir-mem-star">★</span>';
                    }
                    starsHtml += '</span>';
                } else {
                    starsHtml = '<span class="ir-mem-diary-nostar">—</span>';
                }
                diaryHtml +=
                    '<li class="ir-mem-diary-row" data-iid="' + esc(d.itemId) + '">' +
                        '<span class="ir-mem-poster ir-mem-poster-xs" data-iid="' + esc(d.itemId) + '">' + poster(d.itemId, 'xs') + '</span>' +
                        '<span class="ir-mem-diary-meta">' +
                            '<span class="ir-mem-diary-title">' + esc(titleOf(d.itemId)) + '</span>' +
                            '<span class="ir-mem-diary-sub">' + esc(when) + '</span>' +
                        '</span>' +
                        '<span class="ir-mem-diary-actions">' +
                            starsHtml +
                            (d.rewatch ? '<span class="ir-mem-diary-rewatch-pill">Rewatch</span>' : '') +
                        '</span>' +
                    '</li>';
            });
            diaryHtml += '</ul></div>';
        }

        // Bottom CTA row — three "View all" buttons for watchlist/liked/diary
        var ctaHtml =
            '<div class="ir-mem-cta-row">' +
                ((p.watchlist && p.watchlist.length)
                    ? '<button class="ir-mem-cta ir-mem-viewall" data-tab="all-watchlist" type="button"><b>' + p.watchlist.length + '</b> Watchlist</button>'
                    : '') +
                ((p.likes && p.likes.length)
                    ? '<button class="ir-mem-cta ir-mem-viewall" data-tab="all-liked" type="button"><b>' + p.likes.length + '</b> Liked</button>'
                    : '') +
                ((p.diary && p.diary.length)
                    ? '<button class="ir-mem-cta ir-mem-viewall" data-tab="all-diary" type="button"><b>' + p.diary.length + '</b> Diary</button>'
                    : '') +
            '</div>';

        // Letterboxd-style stats panel
        var letterboxdStatsHtml = buildLetterboxdStatsHtml(stats);

        // Recent ratings strip with "View all" linking to the full sortable
        // sub-page so the user can drill through every rating.
        var allRatingsCount = (p.recentRatings || []).length;
        var recentStripHtml = strip(p.recentRatings, 'Recent ratings', 12, allRatingsCount > 12 ? 'all-ratings' : null);

        return '<div class="ir-mem-profile">' +
            '<div class="ir-mem-prof-head">' +
                '<button class="ir-mem-back" type="button">← Back</button>' +
                '<span class="ir-mem-prof-avatar">' + avatar + '</span>' +
                '<span class="ir-mem-prof-name">' + esc(p.name || '') + (p.isSelf ? ' <span class="ir-mem-you">(you)</span>' : '') + '</span>' +
                followBtn +
            '</div>' +
            statsHtml +
            // Top 4 hero: full-width banner, bigger posters, eyebrow text
            '<div class="ir-mem-section ir-mem-top4-section">' +
                '<div class="ir-mem-section-head">' +
                    '<h4 class="ir-mem-section-title">Favorite films</h4>' +
                    '<div class="ir-mem-topcats">' + topCatTabs + '</div>' +
                '</div>' +
                '<div class="ir-mem-top4 ir-mem-top4-hero">' + top4Html + '</div>' +
            '</div>' +
            (stats.ratingsCount > 0
                ? '<div class="ir-mem-section">' +
                    '<div class="ir-mem-section-head">' +
                        '<h4 class="ir-mem-section-title">Ratings</h4>' +
                        (allRatingsCount > 12 ? '<button class="ir-mem-viewall" data-tab="all-ratings" type="button">All ratings →</button>' : '') +
                    '</div>' +
                    '<div class="ir-mem-hist">' + histHtml + '</div></div>'
                : '') +
            recentStripHtml +
            diaryHtml +
            ctaHtml +
            letterboxdStatsHtml +
        '</div>';
    }

    // Letterboxd-style stats — placeholder shell that fills in when the
    // lazy /Stats fetch resolves. The profile renders instantly without
    // waiting for the heavy library walk.
    function buildLetterboxdStatsHtml(stats) {
        return '<div class="ir-mem-section ir-mem-stats-section">' +
            '<h4 class="ir-mem-section-title">Stats</h4>' +
            '<div class="ir-mem-stats-host">' +
                '<div class="ir-mem-stats-loading">Loading stats…</div>' +
            '</div>' +
        '</div>';
    }

    // Renders Letterboxd-style stats panel into .ir-mem-stats-host. Two
    // tiers: top "headline" stats (films rated, hours, days journaled,
    // started rating, top decade), middle activity timeline (SVG month
    // bars with year markers), bottom media-breakdown tabs (Films / TV /
    // Anime — each with count, avg rating, hours watched, top genres).
    function renderStatsBundle(extra, baseStats) {
        if (!_overlay) return;
        var host = _overlay.querySelector('.ir-mem-stats-host');
        if (!host) return;
        if (!extra) {
            host.innerHTML = '<div class="ir-mem-stats-empty">No stats yet — rate some films to see your taste profile.</div>';
            return;
        }

        function fmtDate(iso) {
            if (!iso) return '';
            try {
                return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
            } catch (e) { return ''; }
        }
        function bigStat(value, label, sub) {
            return '<div class="ir-mem-bigstat">' +
                '<span class="ir-mem-bigstat-v">' + esc(String(value)) + '</span>' +
                '<span class="ir-mem-bigstat-l">' + esc(label) + '</span>' +
                (sub ? '<span class="ir-mem-bigstat-sub">' + esc(sub) + '</span>' : '') +
                '</div>';
        }
        function rankList(items) {
            if (!items || !items.length) return '<div class="ir-mem-rank-empty">—</div>';
            var max = items[0].count || 1;
            return '<ul class="ir-mem-rank">' + items.map(function (it) {
                var pct = Math.round((it.count / max) * 100);
                return '<li class="ir-mem-rank-row">' +
                    '<span class="ir-mem-rank-name">' + esc(it.name) + '</span>' +
                    '<span class="ir-mem-rank-bar"><span class="ir-mem-rank-fill" style="width:' + pct + '%"></span></span>' +
                    '<span class="ir-mem-rank-n">' + (it.count|0) + '</span>' +
                    '</li>';
            }).join('') + '</ul>';
        }
        // Activity timeline: ratings per month, rendered as HTML divs in a
        // flex row. Time-range filter (Lifetime / This year / Last year /
        // This month). Hover shows a real popover with month + count.
        var monthFmt = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        function timelineHtml(months) {
            if (!months || !months.length) return '';
            function ymToIdx(s) { var p = s.split('-'); return parseInt(p[0],10)*12 + parseInt(p[1],10) - 1; }
            function idxToYm(i) { var y = Math.floor(i / 12); var m = (i % 12) + 1; return y + '-' + (m < 10 ? '0'+m : ''+m); }

            // Time-range filter scope.
            var scope = _profileTimelineScope || 'all';
            var now = new Date();
            var thisYear = now.getFullYear();
            var thisMonthIdx = thisYear * 12 + now.getMonth();

            // "This month" gets a special daily breakdown — one bar per day
            // for the current calendar month, derived from the per-rating
            // dates we already have in the profile bundle.
            if (scope === 'this-month') {
                var daysInMonth = new Date(thisYear, now.getMonth() + 1, 0).getDate();
                var byDay = {};
                ((_profileCache && _profileCache.recentRatings) || []).forEach(function (r) {
                    try {
                        var d = new Date(r.ratedAt);
                        if (d.getFullYear() === thisYear && d.getMonth() === now.getMonth()) {
                            var k = d.getDate();
                            byDay[k] = (byDay[k] || 0) + 1;
                        }
                    } catch (e) {}
                });
                var maxD = 1;
                for (var dk in byDay) { if (byDay[dk] > maxD) maxD = byDay[dk]; }
                var dayLabel = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][now.getMonth()];
                var dayBars = '';
                for (var di = 1; di <= daysInMonth; di++) {
                    var v = byDay[di] || 0;
                    var pct = Math.round((v / maxD) * 100);
                    if (pct < 6 && v > 0) pct = 6;
                    dayBars += '<div class="ir-mem-tl-bar" title="' + esc(dayLabel + ' ' + di + ' · ' + tr('stats.rating_count', { n: v }, '{n} ratings')) + '">' +
                        '<div class="ir-mem-tl-bar-fill" style="height:' + pct + '%"></div>' +
                        '<div class="ir-mem-tl-pop"><b>' + v + '</b> ' + esc(tr('stats.rated_word', null, 'rated')) + ' · ' + esc(dayLabel + ' ' + di) + '</div>' +
                    '</div>';
                }
                // Day-of-month tick row — every 5th day labeled.
                var dayTicks = '';
                for (var di2 = 1; di2 <= daysInMonth; di2++) {
                    dayTicks += '<div class="ir-mem-tl-tick">' + (di2 === 1 || di2 % 5 === 0 || di2 === daysInMonth ? di2 : '') + '</div>';
                }
                return '<div class="ir-mem-tl">' +
                    timelineFilterChips(scope) +
                    '<div class="ir-mem-tl-bars">' + dayBars + '</div>' +
                    '<div class="ir-mem-tl-ticks">' + dayTicks + '</div>' +
                '</div>';
            }

            var filteredSrc = months;
            if (scope === 'this-year')   filteredSrc = months.filter(function (m) { return parseInt(m.name.split('-')[0],10) === thisYear; });
            if (scope === 'last-year')   filteredSrc = months.filter(function (m) { return parseInt(m.name.split('-')[0],10) === (thisYear - 1); });

            if (!filteredSrc.length) {
                return '<div class="ir-mem-tl">' + timelineFilterChips(scope) +
                    '<div class="ir-mem-tl-empty">No ratings in this range.</div></div>';
            }

            var startIdx = ymToIdx(filteredSrc[0].name);
            var endIdx = ymToIdx(filteredSrc[filteredSrc.length - 1].name);
            // Pad to whole years so year labels line up nicely.
            var byKey = {}; filteredSrc.forEach(function (m) { byKey[m.name] = m.count; });
            var filled = [];
            for (var i = startIdx; i <= endIdx; i++) {
                filled.push({ name: idxToYm(i), count: byKey[idxToYm(i)] || 0 });
            }
            var max = 1; filled.forEach(function (f) { if (f.count > max) max = f.count; });

            var bars = filled.map(function (f) {
                var pct = Math.round((f.count / max) * 100);
                if (pct < 6 && f.count > 0) pct = 6;
                var parts = f.name.split('-');
                var mLabel = monthFmt[parseInt(parts[1],10) - 1] + ' ' + parts[0];
                return '<div class="ir-mem-tl-bar"' +
                    ' data-count="' + f.count + '" data-month="' + esc(mLabel) + '"' +
                    ' title="' + esc(mLabel + ' · ' + tr('stats.rating_count', { n: f.count }, '{n} ratings')) + '">' +
                    '<div class="ir-mem-tl-bar-fill" style="height:' + pct + '%"></div>' +
                    '<div class="ir-mem-tl-pop"><b>' + f.count + '</b> ' + esc(tr('stats.rated_word', null, 'rated')) + ' · ' + esc(mLabel) + '</div>' +
                '</div>';
            }).join('');
            var ticks = filled.map(function (f) {
                var parts = f.name.split('-');
                return parts[1] === '01'
                    ? '<div class="ir-mem-tl-tick">' + parts[0] + '</div>'
                    : '<div class="ir-mem-tl-tick"></div>';
            }).join('');
            return '<div class="ir-mem-tl">' +
                timelineFilterChips(scope) +
                '<div class="ir-mem-tl-bars">' + bars + '</div>' +
                '<div class="ir-mem-tl-ticks">' + ticks + '</div></div>';
        }

        function timelineFilterChips(scope) {
            var opts = [
                ['all',        'Lifetime'],
                ['this-year',  'This year'],
                ['last-year',  'Last year'],
                ['this-month', 'This month']
            ];
            return '<div class="ir-mem-tl-filter">' + opts.map(function (e) {
                return '<button class="ir-mem-tl-filter-btn ' + (scope === e[0] ? 'ir-mem-tl-filter-on' : '') + '" data-tlscope="' + e[0] + '" type="button">' + e[1] + '</button>';
            }).join('') + '</div>';
        }

        var firstStr = extra.firstRatingDate ? fmtDate(extra.firstRatingDate) : '—';
        var lastStr  = extra.lastRatingDate  ? fmtDate(extra.lastRatingDate)  : '';

        var bigs = '<div class="ir-mem-bigstats">' +
            ((baseStats && baseStats.ratingsCount > 0) ? bigStat(baseStats.ratingsCount, 'films rated') : '') +
            (extra.ratingsThisYear > 0 ? bigStat(extra.ratingsThisYear, 'this year') : '') +
            (extra.daysJournaled > 0 ? bigStat(extra.daysJournaled, 'days journaled') : '') +
            (extra.hoursWatched > 0 ? bigStat(extra.hoursWatched.toFixed(1) + 'h', 'watched') : '') +
            (firstStr !== '—' ? bigStat(firstStr, 'started rating', lastStr ? tr('stats.last_date', { date: lastStr }, 'last: {date}') : '') : '') +
            (extra.longestFilmTitle ? bigStat(extra.longestFilmHours.toFixed(1) + 'h', 'longest film', extra.longestFilmTitle) : '') +
            (extra.highestRatedDecade ? bigStat(extra.highestRatedDecade, 'top decade', tr('stats.star_avg', { avg: extra.highestRatedDecadeAvg.toFixed(1) }, '{avg}★ avg')) : '') +
            '</div>';

        var timelineBlock = (extra.monthTimeline && extra.monthTimeline.length)
            ? '<div class="ir-mem-timeline-wrap"><h5 class="ir-mem-statcol-title">Activity over time</h5>' + timelineHtml(extra.monthTimeline) + '</div>'
            : '';

        // Person-card grid for top directors / top actors with face avatars
        // sourced from Jellyfin's Persons endpoint. Falls back to initial
        // chip when there's no portrait.
        function personCard(p) {
            var initial = esc((p.name || '?').charAt(0).toUpperCase());
            // <img> + onerror swap: when Jellyfin doesn't have a Primary
            // image for this person we hide the img and reveal the
            // fallback initial behind it. Both are stacked in the same
            // circle so layout stays consistent.
            var imgUrl = p.personId
                ? _ST_BASE + '/Items/' + encodeURIComponent(p.personId) + '/Images/Primary?fillHeight=160&fillWidth=160&quality=90'
                : '';
            var avatar = '<span class="ir-mem-pp-circle">' +
                '<span class="ir-mem-pp-fb">' + initial + '</span>' +
                (imgUrl
                    ? '<img class="ir-mem-pp-img" src="' + esc(imgUrl) + '" loading="lazy" alt="" ' +
                      'onerror="this.classList.add(\'ir-mem-pp-img-failed\')" />'
                    : '') +
            '</span>';
            return '<div class="ir-mem-pp" title="' + esc(p.name + ' — ' + tr('stats.film_count', { n: p.count }, '{n} films')) + '">' +
                avatar +
                '<span class="ir-mem-pp-name">' + esc(p.name) + '</span>' +
                '<span class="ir-mem-pp-count">' + esc(tr('stats.film_count', { n: (p.count|0) }, '{n} films')) + '</span>' +
            '</div>';
        }

        var directorsHtml = (extra.topDirectors && extra.topDirectors.length)
            ? '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">Most-watched directors</h5>' +
                '<div class="ir-mem-people">' + extra.topDirectors.map(personCard).join('') + '</div>' +
              '</div>'
            : '';
        var actorsHtml = (extra.topActors && extra.topActors.length)
            ? '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">Most-watched actors</h5>' +
                '<div class="ir-mem-people">' + extra.topActors.map(personCard).join('') + '</div>' +
              '</div>'
            : '';

        // Year cards — collapsed summary only. Clicking opens the dedicated
        // year-detail sub-page (where the rich per-year breakdown lives,
        // including all directors/actors/genres + full film list).
        var yearsHtml = '';
        if (extra.yearBreakdown && extra.yearBreakdown.length) {
            yearsHtml = '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">By year</h5>' +
                '<div class="ir-mem-years">' + extra.yearBreakdown.map(function (y) {
                    return '<div class="ir-mem-yearcard ir-mem-yearcard-click" data-year="' + (y.year|0) + '">' +
                        '<div class="ir-mem-yearcard-head">' +
                            '<span class="ir-mem-yearcard-year">' + (y.year|0) + '</span>' +
                            '<span class="ir-mem-yearcard-stats">' +
                                '<b>' + (y.ratingsCount|0) + '</b> ' + esc(tr('stats.rated_word', null, 'rated')) + ' · ' +
                                (y.avgRating > 0 ? '<b>' + y.avgRating.toFixed(2) + '★</b> ' + esc(tr('stats.avg_word', null, 'avg')) + ' · ' : '') +
                                (y.hoursWatched > 0 ? '<b>' + y.hoursWatched.toFixed(0) + 'h</b> ' + esc(tr('stats.watched_word', null, 'watched')) : '') +
                            '</span>' +
                            '<span class="ir-mem-yearcard-arrow">→</span>' +
                        '</div>' +
                        (y.topFilmId
                            ? '<div class="ir-mem-yearcard-top" data-iid="' + esc(y.topFilmId) + '">' +
                                '<span class="ir-mem-yearcard-toplabel">' + esc(tr('stats.best_of', { year: (y.year|0) }, 'Best of {year}')) + ' ·</span> ' +
                                '<span class="ir-mem-yearcard-toptitle">' + esc(y.topFilmTitle || '—') + '</span>' +
                                '<span class="ir-mem-yearcard-topstars">' + (y.topFilmStars > 0 ? _fmtScoreStar(y.topFilmStars, '') : '') + '</span>' +
                            '</div>'
                            : '') +
                    '</div>';
                }).join('') + '</div>' +
            '</div>';
        }

        var genresHtml = (extra.topGenres && extra.topGenres.length)
            ? '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">Top genres</h5>' + rankList(extra.topGenres) + '</div>'
            : '';
        var decadeHtml = (extra.decadeBreakdown && extra.decadeBreakdown.length)
            ? '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">By decade</h5>' + rankList(extra.decadeBreakdown) + '</div>'
            : '';

        var grid = directorsHtml + actorsHtml + yearsHtml + genresHtml + decadeHtml;

        // Media breakdown — Letterboxd-style tabbed panel showing per-type
        // count, avg rating, hours watched, and top genres. Renders all
        // three tabs in DOM but only the active one is visible (cheap
        // switch — no re-render of the whole stats card).
        var breakdown = extra.mediaBreakdown || [];
        var mtab = _profileMediaTab || 'movie';
        var mediaHtml = '';
        if (breakdown.length) {
            var labels = { movie: 'Films', series: 'TV', anime: 'Anime' };
            var tabs = breakdown.map(function (b) {
                var on = (b.type === mtab);
                return '<button class="ir-mem-mediatab' + (on ? ' ir-mem-mediatab-on' : '') + '" data-mt="' + esc(b.type) + '" type="button">' +
                    esc(labels[b.type] || b.type) + ' <span>' + (b.ratingsCount|0) + '</span></button>';
            }).join('');
            var active = breakdown.filter(function (b) { return b.type === mtab; })[0] || breakdown[0];
            var av = active && active.ratingsCount > 0 ? active.avgRating.toFixed(2) + '★' : '—';
            var hrs = active && active.hoursWatched > 0 ? active.hoursWatched.toFixed(1) + 'h' : '—';
            var rated = active ? active.ratingsCount : 0;
            var genresList = (active && active.topGenres && active.topGenres.length)
                ? rankList(active.topGenres)
                : '<div class="ir-mem-rank-empty">—</div>';
            mediaHtml =
                '<div class="ir-mem-mediabreak">' +
                    '<div class="ir-mem-mediatabs">' + tabs + '</div>' +
                    '<div class="ir-mem-mediaheadline">' +
                        bigStat(rated, 'rated') +
                        bigStat(av, 'avg rating') +
                        bigStat(hrs, 'watched') +
                    '</div>' +
                    '<div class="ir-mem-mediagenres"><h5 class="ir-mem-statcol-title">Top genres</h5>' + genresList + '</div>' +
                '</div>';
        }

        // Calendar heatmap — last 365 days as a 53×7 grid (column = week,
        // row = day of week). Color intensity scales by count.
        function heatmapHtml(days) {
            if (!days) return '';
            var entries = Object.keys(days);
            if (!entries.length) return '';
            var max = 1; entries.forEach(function (k) { if (days[k] > max) max = days[k]; });
            var today = new Date();
            today.setHours(0,0,0,0);
            // Find the most recent Saturday so weeks line up.
            var endIdx = 364;
            var cells = [];
            for (var i = endIdx; i >= 0; i--) {
                var d = new Date(today); d.setDate(d.getDate() - i);
                var k = d.getFullYear() + '-' +
                        String(d.getMonth()+1).padStart(2,'0') + '-' +
                        String(d.getDate()).padStart(2,'0');
                cells.push({ key: k, day: d.getDay(), date: new Date(d), count: days[k] || 0 });
            }
            // Re-bin into 7 rows x ~53 cols.
            var rows = [[],[],[],[],[],[],[]];
            cells.forEach(function (c) { rows[c.day].push(c); });
            var dayLabels = [tr('dow.sun',null,'Sun'),tr('dow.mon',null,'Mon'),tr('dow.tue',null,'Tue'),tr('dow.wed',null,'Wed'),tr('dow.thu',null,'Thu'),tr('dow.fri',null,'Fri'),tr('dow.sat',null,'Sat')];
            return '<div class="ir-mem-heatmap">' +
                rows.map(function (r, idx) {
                    return '<div class="ir-mem-heatmap-row">' +
                        '<span class="ir-mem-heatmap-rowlabel">' + dayLabels[idx] + '</span>' +
                        r.map(function (c) {
                            var lvl = c.count === 0 ? 0 :
                                      c.count >= max * 0.75 ? 4 :
                                      c.count >= max * 0.5  ? 3 :
                                      c.count >= max * 0.25 ? 2 : 1;
                            return '<span class="ir-mem-heatmap-cell ir-mem-heatmap-l' + lvl + '" title="' + esc(c.key + ' · ' + tr('stats.film_count', { n: c.count }, '{n} films')) + '"></span>';
                        }).join('') +
                    '</div>';
                }).join('') +
            '</div>';
        }
        var heatmapBlock = (extra.calendarHeatmap && Object.keys(extra.calendarHeatmap).length)
            ? '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">Activity heatmap (last year)</h5>' + heatmapHtml(extra.calendarHeatmap) + '</div>'
            : '';

        // On this day — small horizontal poster strip of past anniversaries.
        var onThisDayHtml = '';
        if (extra.onThisDay && extra.onThisDay.length) {
            onThisDayHtml = '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">On this day</h5>' +
                '<div class="ir-mem-otd-strip">' + extra.onThisDay.map(function (o) {
                    var when = '';
                    try { when = new Date(o.watchedAt).toLocaleDateString(undefined, { year: 'numeric' }); } catch (e) {}
                    return '<div class="ir-mem-otd-card" data-iid="' + esc(o.itemId) + '">' +
                        '<span class="ir-mem-poster ir-mem-poster-s" data-iid="' + esc(o.itemId) + '">' +
                            (function(){
                                var src = _ST_BASE + '/Items/' + o.itemId + '/Images/Primary?fillHeight=240&fillWidth=160&quality=90';
                                return '<img class="ir-mem-poster-img" loading="lazy" src="' + esc(src) + '" alt="" onerror="this.style.display=\'none\'" />';
                            })() +
                        '</span>' +
                        '<span class="ir-mem-otd-when">' + esc(when) + '</span>' +
                    '</div>';
                }).join('') + '</div></div>';
        }

        // Most rewatched
        var rewatchHtml = '';
        if (extra.rewatchTop && extra.rewatchTop.length) {
            rewatchHtml = '<div class="ir-mem-section"><h5 class="ir-mem-statcol-title">Most rewatched</h5>' +
                '<div class="ir-mem-rewatch-strip">' + extra.rewatchTop.map(function (r) {
                    return '<div class="ir-mem-rewatch-card" data-iid="' + esc(r.itemId) + '">' +
                        '<span class="ir-mem-poster ir-mem-poster-s" data-iid="' + esc(r.itemId) + '">' +
                            '<img class="ir-mem-poster-img" loading="lazy" src="' + esc(_ST_BASE + '/Items/' + r.itemId + '/Images/Primary?fillHeight=240&fillWidth=160&quality=90') + '" alt="" onerror="this.style.display=\'none\'" />' +
                        '</span>' +
                        '<span class="ir-mem-rewatch-count">' + (r.rewatchCount|0) + '×</span>' +
                    '</div>';
                }).join('') + '</div></div>';
        }

        host.innerHTML = yearReviewBannerHtml(extra) + bigs + timelineBlock + heatmapBlock + onThisDayHtml + rewatchHtml + grid + mediaHtml;
        // Re-wire interactive bits inside the stats card after a re-render
        // (year-card expand, timeline filter chips, year-open buttons).
        wireProfileNav(host);
        wireProfilePosters(host);
        // Translate the freshly-rendered stat labels. This async bundle is
        // injected after the initial overlay scrub, so without this call the
        // labels (films rated / Top genres / By decade / heatmap day names...)
        // stay English even when the user's language is set. Mirrors what
        // every other async overlay render does.
        try { scrubTranslations(host); } catch (e) {}
    }

    // Full-page list (watchlist / liked / diary). Renders the back button
    // and a poster grid; diary uses the same list-row style as the recent
    // diary section.
    function buildProfileListPage(p, meta, tab) {
        function poster(itemId) {
            var m = meta[itemId];
            if (m && m.imageTag) {
                return '<img class="ir-mem-poster-img" loading="lazy" src="' +
                    esc(_ST_BASE + '/Items/' + itemId + '/Images/Primary?fillHeight=360&fillWidth=240&quality=90&tag=' + m.imageTag) +
                    '" alt="" />';
            }
            return '<span class="ir-mem-poster-empty">' + esc((m && m.name) ? m.name.charAt(0) : '?') + '</span>';
        }
        function titleOf(id) { var m = meta[id]; return m && m.name ? m.name : '—'; }

        var label, items;
        if (tab === 'all-watchlist') { label = 'Watchlist'; items = p.watchlist || []; }
        else if (tab === 'all-liked') { label = 'Liked'; items = p.likes || []; }
        else { label = 'Diary'; items = p.diary || []; }

        var head = '<div class="ir-mem-prof-head">' +
            '<button class="ir-mem-back" type="button">← Back to profile</button>' +
            '<span class="ir-mem-prof-name">' + esc(p.name || '') + ' · ' + esc(label) + '</span>' +
        '</div>';

        if (items.length === 0) {
            return '<div class="ir-mem-profile">' + head + '<div class="ir-ov-empty">Nothing here yet.</div></div>';
        }

        var body;
        // Type filter chips for diary/watchlist/liked sub-pages. Filter
        // happens client-side using p.itemTypes which the server already
        // pre-classified during the profile fetch.
        var filter = _profileSubFilter || 'all';
        var typeMap = p.itemTypes || {};
        var counts = { all: items.length, movie: 0, series: 0, anime: 0 };
        items.forEach(function (it) {
            var iid = it.itemId || it;
            var t = typeMap[iid] || 'other';
            if (counts[t] !== undefined) counts[t] += 1;
        });
        var filterHtml =
            '<div class="ir-mem-typefilter">' +
                '<button class="ir-mem-typefilter-btn ' + (filter === 'all'    ? 'ir-mem-typefilter-on' : '') + '" data-f="all" type="button">All <span>'+counts.all+'</span></button>' +
                '<button class="ir-mem-typefilter-btn ' + (filter === 'movie'  ? 'ir-mem-typefilter-on' : '') + '" data-f="movie" type="button">Movies <span>'+counts.movie+'</span></button>' +
                '<button class="ir-mem-typefilter-btn ' + (filter === 'series' ? 'ir-mem-typefilter-on' : '') + '" data-f="series" type="button">Series <span>'+counts.series+'</span></button>' +
                '<button class="ir-mem-typefilter-btn ' + (filter === 'anime'  ? 'ir-mem-typefilter-on' : '') + '" data-f="anime" type="button">Anime <span>'+counts.anime+'</span></button>' +
            '</div>';

        var visible = items.filter(function (it) {
            if (filter === 'all') return true;
            var iid = it.itemId || it;
            return (typeMap[iid] || 'other') === filter;
        });

        var body;
        if (visible.length === 0) {
            body = '<div class="ir-ov-empty">Nothing matches this filter.</div>';
        } else if (tab === 'all-diary') {
            body = '<ul class="ir-mem-diary">' + visible.map(function (d) {
                var when = '';
                try { when = new Date(d.watchedAt).toLocaleDateString(); } catch (e) {}
                var stars = (d.stars != null) ? Math.round(d.stars * 2) / 2 : null;
                var starsHtml = '';
                if (stars != null) {
                    starsHtml = '<span class="ir-mem-stars ir-mem-diary-stars-icons">';
                    for (var si = 1; si <= 5; si++) {
                        var v = stars - (si - 1);
                        if (v >= 1)        starsHtml += '<span class="ir-mem-star ir-mem-star-full">★</span>';
                        else if (v >= 0.5) starsHtml += '<span class="ir-mem-star ir-mem-star-half">★</span>';
                        else               starsHtml += '<span class="ir-mem-star">★</span>';
                    }
                    starsHtml += '</span>';
                } else {
                    starsHtml = '<span class="ir-mem-diary-nostar">—</span>';
                }
                return '<li class="ir-mem-diary-row" data-iid="' + esc(d.itemId) + '">' +
                    '<span class="ir-mem-poster ir-mem-poster-xs" data-iid="' + esc(d.itemId) + '">' + poster(d.itemId) + '</span>' +
                    '<span class="ir-mem-diary-meta">' +
                        '<span class="ir-mem-diary-title">' + esc(titleOf(d.itemId)) + '</span>' +
                        '<span class="ir-mem-diary-sub">' + esc(when) + '</span>' +
                    '</span>' +
                    '<span class="ir-mem-diary-actions">' +
                        starsHtml +
                        (d.rewatch ? '<span class="ir-mem-diary-rewatch-pill">Rewatch</span>' : '') +
                    '</span></li>';
            }).join('') + '</ul>';
        } else {
            body = '<div class="ir-mem-fullgrid">' + visible.map(function (it) {
                var iid = it.itemId || it;
                return '<div class="ir-mem-poster ir-mem-poster-m" data-iid="' + esc(iid) + '" title="' + esc(titleOf(iid)) + '">' +
                    poster(iid) + '</div>';
            }).join('') + '</div>';
        }
        return '<div class="ir-mem-profile">' + head + filterHtml + body + '</div>';
    }

    // Sub-page showing every film a user has rated at a given star value.
    // Picks from p.recentRatings (top 50) which is sufficient for the
    // common case; server-side full-list endpoint is a follow-up.
    function buildProfileRatingsAtStarPage(p, meta, starVal) {
        function poster(itemId) {
            var m = meta[itemId];
            if (m && m.imageTag) {
                return '<img class="ir-mem-poster-img" loading="lazy" src="' +
                    esc(_ST_BASE + '/Items/' + itemId + '/Images/Primary?fillHeight=360&fillWidth=240&quality=90&tag=' + m.imageTag) +
                    '" alt="" />';
            }
            return '<span class="ir-mem-poster-empty">' + esc((m && m.name) ? m.name.charAt(0) : '?') + '</span>';
        }
        function titleOf(id) { var m = meta[id]; return m && m.name ? m.name : '—'; }

        var target = parseFloat(starVal);
        var items = (p.recentRatings || []).filter(function (r) {
            return Math.round(r.stars * 2) / 2 === target;
        });
        var totalAtStar = (p.histogram && p.histogram[target.toFixed(1)]) || 0;

        var head = '<div class="ir-mem-prof-head">' +
            '<button class="ir-mem-back" type="button">← Back to profile</button>' +
            '<span class="ir-mem-prof-name">' + esc(p.name || '') + ' · ' + esc(target.toFixed(1)) + '★ ratings</span>' +
            '<span class="ir-mem-prof-sub">' + items.length + ' shown · ' + totalAtStar + ' total at this rating</span>' +
        '</div>';

        if (items.length === 0) {
            return '<div class="ir-mem-profile">' + head + '<div class="ir-ov-empty">Nothing recent at ' + esc(target.toFixed(1)) + '★.</div></div>';
        }
        var body = '<div class="ir-mem-fullgrid">' + items.map(function (r) {
            var iid = r.itemId;
            return '<div class="ir-mem-poster ir-mem-poster-m" data-iid="' + esc(iid) + '" title="' + esc(titleOf(iid)) + '">' +
                poster(iid) + '</div>';
        }).join('') + '</div>';
        return '<div class="ir-mem-profile">' + head + body + '</div>';
    }

    // Full sortable + type-filterable rated-films list. Letterboxd-style:
    // each row is poster + title + year + star rating + rated date.
    function buildProfileAllRatingsPage(p, meta) {
        function poster(itemId) {
            var m = meta[itemId];
            if (m && m.imageTag) {
                return '<img class="ir-mem-poster-img" loading="lazy" src="' +
                    esc(_ST_BASE + '/Items/' + itemId + '/Images/Primary?fillHeight=180&fillWidth=120&quality=90&tag=' + m.imageTag) +
                    '" alt="" />';
            }
            return '<span class="ir-mem-poster-empty">' + esc((m && m.name) ? m.name.charAt(0) : '?') + '</span>';
        }
        function titleOf(id) { var m = meta[id]; return m && m.name ? m.name : '—'; }
        function yearOf(id) { var m = meta[id]; return m && m.year ? m.year : ''; }

        var rows = (p.recentRatings || []).slice();
        // Type filter
        var typeMap = p.itemTypes || {};
        if (_profileSubFilter !== 'all') {
            rows = rows.filter(function (r) { return (typeMap[r.itemId] || 'other') === _profileSubFilter; });
        }
        // Sort — Letterboxd parity. Year + runtime come from the server.
        // "User rating" sorts by the profile-owner's star value; "My rating"
        // sorts by the viewer's own rating of the same film (-1 sentinel
        // pushes unrated films to the end).
        function yearVal(r) { return r.productionYear || 0; }
        function runVal(r)  { return r.runtimeMinutes || 0; }
        function myVal(r)   { return (r.myStars != null) ? r.myStars : -1; }
        var sort = _profileSortBy;
        rows.sort(function (a, b) {
            switch (sort) {
                case 'date-desc':   return (new Date(b.ratedAt)) - (new Date(a.ratedAt));
                case 'date-asc':    return (new Date(a.ratedAt)) - (new Date(b.ratedAt));
                case 'year-desc':   return yearVal(b) - yearVal(a) || titleOf(a.itemId).localeCompare(titleOf(b.itemId));
                case 'year-asc':    return yearVal(a) - yearVal(b) || titleOf(a.itemId).localeCompare(titleOf(b.itemId));
                case 'stars-desc':  return b.stars - a.stars || (new Date(b.ratedAt)) - (new Date(a.ratedAt));
                case 'stars-asc':   return a.stars - b.stars || (new Date(b.ratedAt)) - (new Date(a.ratedAt));
                case 'mystars-desc': return myVal(b) - myVal(a) || (new Date(b.ratedAt)) - (new Date(a.ratedAt));
                case 'mystars-asc':  return myVal(a) - myVal(b) || (new Date(b.ratedAt)) - (new Date(a.ratedAt));
                case 'len-desc':    return runVal(b) - runVal(a);
                case 'len-asc':     return runVal(a) - runVal(b);
                case 'title':       return titleOf(a.itemId).localeCompare(titleOf(b.itemId));
            }
            return 0;
        });

        var counts = { all: (p.recentRatings || []).length, movie: 0, series: 0, anime: 0 };
        (p.recentRatings || []).forEach(function (r) {
            var t = typeMap[r.itemId] || 'other';
            if (counts[t] !== undefined) counts[t] += 1;
        });

        var head = '<div class="ir-mem-prof-head">' +
            '<button class="ir-mem-back" type="button">← Back to profile</button>' +
            '<span class="ir-mem-prof-name">' + esc(p.name || '') + ' · All ratings</span>' +
            '<span class="ir-mem-prof-sub">' + rows.length + ' / ' + counts.all + '</span>' +
        '</div>';

        var typeChips =
            '<div class="ir-mem-typefilter">' +
                ['all','movie','series','anime'].map(function (k) {
                    var label = { all:'All', movie:'Movies', series:'Series', anime:'Anime' }[k];
                    return '<button class="ir-mem-typefilter-btn ' + (_profileSubFilter === k ? 'ir-mem-typefilter-on' : '') + '" data-f="' + k + '" type="button">' +
                        label + ' <span>' + counts[k] + '</span></button>';
                }).join('') +
            '</div>';

        // Two rating axes:
        //   "<Name>'s rating" — sort by the profile-owner's stars
        //   "My rating" — sort by the viewer's own stars for those films
        // On your own profile both axes are the same so we hide the second.
        var isSelfProfile = !!(_profileCache && _profileCache.isSelf);
        var theirLabel = isSelfProfile ? 'My rating' : ((p.name || 'User') + "'s rating");
        var sortOptions = [
            ['date-desc',  'Newest rated'],
            ['date-asc',   'Oldest rated'],
            ['year-desc',  'Film year ↓'],
            ['year-asc',   'Film year ↑'],
            ['stars-desc', theirLabel + ' ↓'],
            ['stars-asc',  theirLabel + ' ↑']
        ];
        if (!isSelfProfile) {
            sortOptions.push(['mystars-desc', 'My rating ↓']);
            sortOptions.push(['mystars-asc',  'My rating ↑']);
        }
        sortOptions.push(['len-desc', 'Length ↓']);
        sortOptions.push(['len-asc',  'Length ↑']);
        sortOptions.push(['title',    'A → Z']);

        var sortChips =
            '<div class="ir-mem-sortbar">' +
                '<span class="ir-mem-sortbar-label">Sort by</span>' +
                sortOptions.map(function (e) {
                    var k = e[0], label = e[1];
                    return '<button class="ir-mem-sortbtn ' + (_profileSortBy === k ? 'ir-mem-sortbtn-on' : '') + '" data-s="' + k + '" type="button">' + esc(label) + '</button>';
                }).join('') +
            '</div>';

        if (rows.length === 0) {
            return '<div class="ir-mem-profile">' + head + typeChips + sortChips + '<div class="ir-ov-empty">No ratings to show.</div></div>';
        }

        function starRow(stars) {
            // Render half-stars as filled/empty halves up to 5.
            var html = '<span class="ir-mem-stars">';
            for (var i = 1; i <= 5; i++) {
                var v = stars - (i - 1);
                if (v >= 1)       html += '<span class="ir-mem-star ir-mem-star-full">★</span>';
                else if (v >= 0.5) html += '<span class="ir-mem-star ir-mem-star-half">★</span>';
                else               html += '<span class="ir-mem-star">★</span>';
            }
            html += '</span>';
            return html;
        }

        var body = '<ul class="ir-mem-allratings">' + rows.map(function (r) {
            var when = '';
            try { when = new Date(r.ratedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) {}
            return '<li class="ir-mem-allratings-row" data-iid="' + esc(r.itemId) + '">' +
                '<span class="ir-mem-poster ir-mem-poster-xs" data-iid="' + esc(r.itemId) + '">' + poster(r.itemId) + '</span>' +
                '<span class="ir-mem-allratings-meta">' +
                    '<span class="ir-mem-allratings-title">' + esc(titleOf(r.itemId)) + (yearOf(r.itemId) ? ' <span class="ir-mem-allratings-year">' + yearOf(r.itemId) + '</span>' : '') + '</span>' +
                    '<span class="ir-mem-allratings-sub">' + esc(when) + '</span>' +
                '</span>' +
                starRow(r.stars) +
            '</li>';
        }).join('') + '</ul>';

        return '<div class="ir-mem-profile">' + head + typeChips + sortChips + body + '</div>';
    }

    // Year-detail sub-page — full per-year breakdown. Top: headline stats
    // + best-of-year. Then a rich grid: top genres, ratings spread mini
    // histogram, top directors with faces, top actors with faces. Below
    // that: every film rated that year as a sortable list.
    // ── Year in Review ────────────────────────────────────────────────────
    // A member's year as one editorial page (Letterboxd-style recap). Data
    // comes from /Members/{id}/YearInReview; the page is a profile sub-tab
    // ('year-review') so Back, privacy and poster clicks all behave as on
    // the other profile sub-pages.
    var _yirCache = {};

    function apiYearInReview(userId, year) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Members/' + encodeURIComponent(userId) + '/YearInReview' + (year ? '?year=' + (year | 0) : ''), { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    // "1 show" / "3 shows": the _one key covers the singular.
    function _yirPl(key, n, many, one) {
        return n === 1 ? tr(key + '_one', { n: _yirNum(n) }, one) : tr(key, { n: _yirNum(n) }, many);
    }
    function _yirNum(n) {
        try { return Number(n || 0).toLocaleString(); } catch (e) { return String(n || 0); }
    }
    function _yirMonthName(i, style) {
        try { return new Date(2024, i, 1).toLocaleDateString(undefined, { month: style || 'long' }); } catch (e) { return String(i + 1); }
    }
    function _yirDayName(i) {
        // 2024-09-01 was a Sunday, so index 0 = Sunday like .NET DayOfWeek.
        try { return new Date(2024, 8, 1 + i).toLocaleDateString(undefined, { weekday: 'long' }); } catch (e) { return String(i); }
    }
    function _yirPoster(itemId, name, w, h) {
        var src = _ST_BASE + '/Items/' + encodeURIComponent(itemId) + '/Images/Primary?fillHeight=' + h + '&fillWidth=' + w + '&quality=90';
        return '<span class="ir-mem-poster ir-yir-poster" data-iid="' + esc(itemId) + '" role="button" tabindex="0" aria-label="' + esc(name || '') + '">' +
            '<span class="ir-yir-poster-fb">' + esc((name || '?').charAt(0)) + '</span>' +
            '<img class="ir-mem-poster-img" loading="lazy" src="' + esc(src) + '" alt="" onerror="this.style.display=\'none\'" />' +
        '</span>';
    }

    // Plain-text recap a member can paste anywhere.
    function _yirSummaryText(d) {
        var s = tr('yir.summary', { name: d.userName || '', year: d.year, films: _yirNum(d.films), hours: _yirNum(Math.round(d.hours || 0)) },
            "{name}'s {year} on StarTrack: {films} films, {hours} hours.");
        if (d.topRated && d.topRated.length) {
            s += ' ' + tr('yir.summary_top', { list: d.topRated.slice(0, 3).map(function (f) {
                return f.name + (f.stars > 0 ? ' (' + _fmtScoreStar(f.stars, '') + ')' : '');
            }).join(', ') }, 'Highest rated: {list}.');
        }
        if (d.topGenres && d.topGenres.length) s += ' ' + tr('yir.summary_genre', { genre: d.topGenres[0].name }, 'Top genre: {genre}.');
        return s;
    }

    function _yirBars(values, labelFn, tipFn, cls) {
        var max = 0;
        values.forEach(function (v) { if (v > max) max = v; });
        var peak = values.indexOf(max);
        if (values.lastIndexOf(max) !== peak) peak = -1; // a tie has no single peak
        return '<div class="ir-yir-bars ' + cls + '" role="list">' + values.map(function (v, i) {
            var pct = max > 0 ? Math.max(v > 0 ? 4 : 0, Math.round(v / max * 100)) : 0;
            var tip = tipFn(i, v);
            return '<div class="ir-yir-bar' + (v === 0 ? ' ir-yir-bar-zero' : '') + (i === peak && max > 0 ? ' ir-yir-bar-peak' : '') + '" role="listitem" aria-label="' + esc(tip) + '" data-tip="' + esc(tip) + '">' +
                '<span class="ir-yir-bar-val">' + (i === peak && max > 0 ? _yirNum(v) : (peak < 0 && v === max && max > 0 ? _yirNum(v) : '')) + '</span>' +
                '<span class="ir-yir-bar-track"><span class="ir-yir-bar-fill" style="height:' + pct + '%"></span></span>' +
                '<span class="ir-yir-bar-lbl">' + esc(labelFn(i)) + '</span>' +
            '</div>';
        }).join('') + '</div>';
    }

    function _yirPeople(list) {
        return '<div class="ir-yir-people">' + list.map(function (p) {
            var img = p.personId
                ? '<img class="ir-mem-pp-img" src="' + esc(_ST_BASE + '/Items/' + encodeURIComponent(p.personId) + '/Images/Primary?fillHeight=160&fillWidth=160&quality=90') + '" loading="lazy" alt="" onerror="this.classList.add(\'ir-mem-pp-img-failed\')" />'
                : '';
            return '<div class="ir-mem-pp">' +
                '<span class="ir-mem-pp-circle"><span class="ir-mem-pp-fb">' + esc((p.name || '?').charAt(0).toUpperCase()) + '</span>' + img + '</span>' +
                '<span class="ir-mem-pp-name">' + esc(p.name) + '</span>' +
                '<span class="ir-mem-pp-count">' + esc(tr('stats.film_count', { n: (p.count | 0) }, '{n} films')) + '</span>' +
            '</div>';
        }).join('') + '</div>';
    }

    function _yirReviewCard(r, label) {
        if (!r) return '';
        var body = r.excerpt
            ? '<blockquote class="ir-yir-quote">' + esc(r.excerpt) + '</blockquote>'
            : '<p class="ir-yir-quote ir-yir-quote-hidden">' + esc(tr('yir.spoiler_hidden', null, 'Contains spoilers. Open the film to read it.')) + '</p>';
        var meta = [esc(_yirPl('yir.words_n', r.words, '{n} words', '1 word'))];
        if (r.likes > 0) meta.push(esc(r.likes === 1 ? tr('review.like_count_one', null, '1 like') : tr('review.like_count', { n: r.likes }, '{n} likes')));
        if (r.stars > 0) meta.push('<span class="ir-yir-gold">' + esc(_fmtScoreStar(r.stars, '')) + '</span>');
        return '<article class="ir-yir-review" data-iid="' + esc(r.itemId) + '">' +
            _yirPoster(r.itemId, r.name, 120, 180) +
            '<div class="ir-yir-review-body">' +
                '<span class="ir-yir-label">' + esc(label) + '</span>' +
                '<h4 class="ir-yir-review-title">' + esc(r.name || '—') + '</h4>' +
                body +
                '<span class="ir-yir-review-meta">' + meta.join(' · ') + '</span>' +
            '</div>' +
        '</article>';
    }

    function buildYearReviewHtml(p, d, year) {
        var years = (d && d.availableYears && d.availableYears.length) ? d.availableYears.slice() : [year];
        if (years.indexOf(year) < 0) years.unshift(year);
        var chips = years.length > 1
            ? '<div class="ir-yir-years" role="tablist">' + years.map(function (y) {
                return '<button type="button" class="ir-yir-year' + (y === year ? ' ir-yir-year-on' : '') + '" data-yir-year="' + y + '" role="tab" aria-selected="' + (y === year) + '">' + y + '</button>';
            }).join('') + '</div>'
            : '';
        var head = '<div class="ir-mem-prof-head ir-yir-head">' +
            '<button class="ir-mem-back" type="button">' + esc(tr('profile.back_to_profile', null, '← Back to profile')) + '</button>' +
            chips +
            (d && d.visible && d.films > 0 ? '<button type="button" class="ir-yir-copy">' + esc(tr('yir.copy', null, 'Copy summary')) + '</button>' : '') +
        '</div>';

        var name = (d && d.userName) || p.name || '';
        var masthead = '<header class="ir-yir-mast">' +
            '<span class="ir-yir-kicker">' + esc(tr('yir.kicker', { name: name }, "{name}'s year in review")) + '</span>' +
            '<h2 class="ir-yir-year-big">' + year + '</h2>';

        if (!d) return head + masthead + '<p class="ir-yir-note">' + esc(tr('yir.loading', null, 'Building the year…')) + '</p></header>';
        if (!d.visible) return head + masthead + '<p class="ir-yir-note">' + esc(tr('yir.private', null, 'This member keeps their stats private.')) + '</p></header>';
        if (!d.films) return head + masthead + '<p class="ir-yir-note">' + esc(tr('yir.empty', { year: year }, 'Nothing logged in {year}.')) + '</p></header>';

        var hero = '<dl class="ir-yir-hero">' +
            '<div><dt>' + esc(d.films === 1 ? tr('yir.film', null, 'film') : tr('yir.films', null, 'films')) + '</dt><dd>' + _yirNum(d.films) + '</dd></div>' +
            (d.hours >= 1 ? '<div><dt>' + esc(Math.round(d.hours) === 1 ? tr('yir.hour', null, 'hour') : tr('yir.hours', null, 'hours')) + '</dt><dd>' + _yirNum(Math.round(d.hours)) + '</dd></div>' : '') +
            '<div><dt>' + esc(d.daysActive === 1 ? tr('yir.day', null, 'day with a film') : tr('yir.days', null, 'days with a film')) + '</dt><dd>' + _yirNum(d.daysActive) + '</dd></div>' +
            (d.reviews > 0 ? '<div><dt>' + esc(d.reviews === 1 ? tr('yir.review', null, 'review') : tr('yir.reviews', null, 'reviews')) + '</dt><dd>' + _yirNum(d.reviews) + '</dd></div>' : '') +
        '</dl>';
        var sub = [];
        if (d.movies > 0) sub.push(_yirPl('yir.movies_n', d.movies, '{n} movies', '1 movie'));
        if (d.shows > 0) sub.push(_yirPl('yir.shows_n', d.shows, '{n} shows', '1 show'));
        if (d.rewatches > 0) sub.push(_yirPl('yir.rewatches_n', d.rewatches, '{n} rewatches', '1 rewatch'));
        if (d.ratingsCount > 0 && d.avgRating > 0) sub.push(tr('yir.avg', { n: _yirNum(d.ratingsCount), avg: _fmtScoreStar(d.avgRating, '') }, '{n} rated, {avg} on average'));
        masthead += hero + (sub.length ? '<p class="ir-yir-sub">' + esc(sub.join(' · ')) + '</p>' : '') + '</header>';

        var top = '';
        if (d.topRated && d.topRated.length) {
            top = '<section class="ir-yir-sec">' +
                '<h3 class="ir-yir-h">' + esc(tr('yir.top_rated', null, 'Highest rated')) + '</h3>' +
                '<ol class="ir-yir-top">' + d.topRated.map(function (f, i) {
                    return '<li class="ir-yir-top-item">' +
                        _yirPoster(f.itemId, f.name, 240, 360) +
                        '<span class="ir-yir-top-rank">' + (i + 1) + '</span>' +
                        '<span class="ir-yir-top-name">' + esc(f.name) + (f.productionYear ? ' <span class="ir-yir-dim">' + f.productionYear + '</span>' : '') + '</span>' +
                        (f.stars > 0 ? '<span class="ir-yir-top-stars">' + esc(_fmtScoreStar(f.stars, '')) + '</span>' : '') +
                    '</li>';
                }).join('') + '</ol>' +
            '</section>';
        }

        var filmsTip = function (n) { return tr('stats.film_count', { n: n }, '{n} films'); };
        var monthsChart = _yirBars(d.months || [], function (i) { return _yirMonthName(i, 'narrow'); },
            function (i, v) { return _yirMonthName(i, 'long') + ': ' + filmsTip(v); }, 'ir-yir-bars-months');
        var busiest = [];
        if (d.busiestMonth != null) busiest.push(tr('yir.busiest_month', { month: _yirMonthName(d.busiestMonth, 'long') }, 'Busiest month: {month}.'));
        if (d.busiestWeekday != null) busiest.push(tr('yir.busiest_day', { day: _yirDayName(d.busiestWeekday) }, 'Favourite day: {day}.'));
        var spread = '';
        if (d.ratingsCount > 0) {
            spread = '<div class="ir-yir-chart">' +
                '<h3 class="ir-yir-h">' + esc(tr('yir.spread', null, 'Ratings')) + '</h3>' +
                _yirBars(d.histogram || [], function (i) { return (i % 2 === 1) ? String((i + 1) / 2) + '★' : ''; },
                    function (i, v) { return _fmtScoreStar((i + 1) / 2, '') + ': ' + filmsTip(v); }, 'ir-yir-bars-hist') +
            '</div>';
        }
        var charts = '<section class="ir-yir-sec ir-yir-charts' + (spread ? '' : ' ir-yir-charts-one') + '">' +
            '<div class="ir-yir-chart">' +
                '<h3 class="ir-yir-h">' + esc(tr('yir.months', null, 'Month by month')) + '</h3>' +
                monthsChart +
                (busiest.length ? '<p class="ir-yir-caption">' + esc(busiest.join(' ')) + '</p>' : '') +
            '</div>' + spread +
        '</section>';

        var taste = '';
        var tasteParts = '';
        if (d.topGenres && d.topGenres.length) {
            var gmax = d.topGenres[0].count || 1;
            tasteParts += '<div class="ir-yir-taste-col"><h4 class="ir-yir-h4">' + esc(tr('yir.genres', null, 'Genres')) + '</h4>' +
                '<ol class="ir-yir-rank">' + d.topGenres.map(function (g) {
                    return '<li><span class="ir-yir-rank-name">' + esc(g.name) + '</span>' +
                        '<span class="ir-yir-rank-bar"><span style="width:' + Math.round(g.count / gmax * 100) + '%"></span></span>' +
                        '<span class="ir-yir-rank-n">' + _yirNum(g.count) + '</span></li>';
                }).join('') + '</ol>' +
                (d.topDecade ? '<p class="ir-yir-caption">' + esc(tr('yir.decade', { decade: d.topDecade }, 'Favourite decade: the {decade}.')) + '</p>' : '') +
            '</div>';
        }
        if (d.topDirectors && d.topDirectors.length) tasteParts += '<div class="ir-yir-taste-col"><h4 class="ir-yir-h4">' + esc(tr('yir.directors', null, 'Directors')) + '</h4>' + _yirPeople(d.topDirectors) + '</div>';
        if (d.topActors && d.topActors.length) tasteParts += '<div class="ir-yir-taste-col"><h4 class="ir-yir-h4">' + esc(tr('yir.actors', null, 'Actors')) + '</h4>' + _yirPeople(d.topActors) + '</div>';
        if (tasteParts) taste = '<section class="ir-yir-sec"><h3 class="ir-yir-h">' + esc(tr('yir.taste', null, 'Taste')) + '</h3><div class="ir-yir-taste">' + tasteParts + '</div></section>';

        var reviews = '';
        if (d.reviews > 0) {
            var cards = _yirReviewCard(d.mostLikedReview, tr('yir.most_liked', null, 'Most liked review'));
            if (d.longestReview && (!d.mostLikedReview || d.longestReview.itemId !== d.mostLikedReview.itemId))
                cards += _yirReviewCard(d.longestReview, tr('yir.longest_review', null, 'Longest review'));
            reviews = '<section class="ir-yir-sec">' +
                '<h3 class="ir-yir-h">' + esc(tr('yir.reviews_title', null, 'Reviews')) + '</h3>' +
                '<p class="ir-yir-sub ir-yir-sub-left">' + esc([
                    _yirPl('yir.reviews_n', d.reviews, '{n} reviews', '1 review'),
                    _yirPl('yir.words_n', d.reviewWords, '{n} words', '1 word'),
                    d.likesReceived > 0 ? _yirPl('yir.likes_received', d.likesReceived, '{n} likes received', '1 like received') : ''
                ].filter(Boolean).join(' · ')) + '</p>' +
                '<div class="ir-yir-reviews">' + cards + '</div>' +
            '</section>';
        }

        function bookend(f, label, extra) {
            if (!f || !f.itemId) return '';
            var when = '';
            if (f.date) { try { when = new Date(f.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); } catch (e) {} }
            return '<div class="ir-yir-bookend">' + _yirPoster(f.itemId, f.name, 120, 180) +
                '<span class="ir-yir-label">' + esc(label) + '</span>' +
                '<span class="ir-yir-bookend-name">' + esc(f.name || '—') + '</span>' +
                '<span class="ir-yir-dim">' + esc(extra || when || (f.productionYear ? String(f.productionYear) : '')) + '</span>' +
            '</div>';
        }
        var ends = bookend(d.firstFilm, tr('yir.first', null, 'First of the year')) +
            (d.lastFilm && (!d.firstFilm || d.lastFilm.itemId !== d.firstFilm.itemId) ? bookend(d.lastFilm, tr('yir.last', null, 'Most recent')) : '') +
            bookend(d.oldestFilm, tr('yir.oldest', null, 'Oldest film'), d.oldestFilm && d.oldestFilm.productionYear ? String(d.oldestFilm.productionYear) : '') +
            bookend(d.longestFilm, tr('yir.longest', null, 'Longest film'), d.longestFilmMinutes > 0 ? tr('yir.minutes', { n: d.longestFilmMinutes }, '{n} min') : '');
        var bookends = ends ? '<section class="ir-yir-sec"><h3 class="ir-yir-h">' + esc(tr('yir.bookends', null, 'Bookends')) + '</h3><div class="ir-yir-bookends">' + ends + '</div></section>' : '';

        return head + '<div class="ir-yir">' + masthead + top + charts + taste + reviews + bookends + '</div>';
    }

    function renderYearReview(gridWrap, p) {
        var year = _profileYirYear || new Date().getFullYear();
        var key = p.id + '|' + year;
        function paint(d) {
            if (_profileTab !== 'year-review' || !_profileCache || _profileCache.id !== p.id) return;
            gridWrap.innerHTML = buildYearReviewHtml(p, d, year);
            wireProfileBack(gridWrap);
            wireProfilePosters(gridWrap);
            gridWrap.querySelectorAll('.ir-yir-poster[data-iid]').forEach(function (el) {
                el.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.keyCode === 13) el.click(); });
            });
            gridWrap.querySelectorAll('[data-yir-year]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var y = parseInt(b.getAttribute('data-yir-year'), 10) || 0;
                    if (!y || y === _profileYirYear) return;
                    _profileYirYear = y;
                    renderProfileScreen();
                });
            });
            var copy = gridWrap.querySelector('.ir-yir-copy');
            if (copy && d) copy.addEventListener('click', function () {
                var text = _yirSummaryText(d);
                var done = function () { copy.textContent = tr('yir.copied', null, 'Copied'); setTimeout(function () { copy.textContent = tr('yir.copy', null, 'Copy summary'); }, 1800); };
                try {
                    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).then(done, function () { _yirCopyFallback(text); done(); }); return; }
                } catch (e) {}
                _yirCopyFallback(text); done();
            });
            try { scrubTranslations(gridWrap); } catch (e) {}
        }
        if (_yirCache[key]) { paint(_yirCache[key]); return; }
        paint(null);
        apiYearInReview(p.id, year).then(function (d) {
            if (d) _yirCache[key] = d;
            paint(d || { visible: true, films: 0, year: year, availableYears: [] });
        });
    }

    function _yirCopyFallback(text) {
        try {
            var ta = document.createElement('textarea');
            ta.value = text; ta.setAttribute('readonly', '');
            ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        } catch (e) {}
    }

    // The banner at the top of a profile's stats, linking to the recap.
    function yearReviewBannerHtml(extra) {
        if (!extra || !extra.yearBreakdown || !extra.yearBreakdown.length) return '';
        var now = new Date().getFullYear();
        var ys = extra.yearBreakdown.map(function (y) { return y.year | 0; });
        var year = ys.indexOf(now) >= 0 ? now : Math.max.apply(null, ys);
        return '<button type="button" class="ir-yir-banner" data-yir-open="' + year + '">' +
            '<span class="ir-yir-banner-year">' + year + '</span>' +
            '<span class="ir-yir-banner-text">' + esc(tr('yir.title', null, 'Year in Review')) + '</span>' +
            '<span class="ir-yir-banner-go" aria-hidden="true">→</span>' +
        '</button>';
    }

    function buildProfileYearDetailPage(p, meta, year) {
        function poster(itemId) {
            var m = meta[itemId];
            if (m && m.imageTag) {
                return '<img class="ir-mem-poster-img" loading="lazy" src="' +
                    esc(_ST_BASE + '/Items/' + itemId + '/Images/Primary?fillHeight=180&fillWidth=120&quality=90&tag=' + m.imageTag) +
                    '" alt="" />';
            }
            return '<span class="ir-mem-poster-empty">' + esc((m && m.name) ? m.name.charAt(0) : '?') + '</span>';
        }
        function titleOf(id) { var m = meta[id]; return m && m.name ? m.name : '—'; }
        function yearOf(id) { var m = meta[id]; return m && m.year ? m.year : ''; }

        var y = parseInt(year, 10) || 0;
        // Find the matching year-stat from the cached extra (already loaded
        // when the user navigated to a year card).
        var yStat = null;
        if (_profileStatsCache && Array.isArray(_profileStatsCache.yearBreakdown)) {
            for (var i = 0; i < _profileStatsCache.yearBreakdown.length; i++) {
                if (_profileStatsCache.yearBreakdown[i].year === y) { yStat = _profileStatsCache.yearBreakdown[i]; break; }
            }
        }
        var rows = (p.recentRatings || []).filter(function (r) {
            try { return new Date(r.ratedAt).getFullYear() === y; } catch (e) { return false; }
        });
        rows.sort(function (a, b) { return (new Date(b.ratedAt)) - (new Date(a.ratedAt)); });

        var head = '<div class="ir-mem-prof-head">' +
            '<button class="ir-mem-back" type="button">← Back to profile</button>' +
            '<span class="ir-mem-prof-name">' + esc(p.name || '') + ' · ' + y + '</span>' +
            '<span class="ir-mem-prof-sub">' + rows.length + ' ' + esc(tr('stats.rated_word', null, 'rated')) + '</span>' +
            '<button type="button" class="ir-mem-yearcard-open ir-yir-open-btn" data-yir-open="' + y + '">' + esc(tr('yir.title', null, 'Year in Review')) + '</button>' +
        '</div>';

        // Headline tiles + temporal stats (first/last/peak/day-of-week +
        // top director, when present). Rendered as the same overview tile
        // strip used elsewhere on the profile.
        function fmtShortDate(iso) {
            try { return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); } catch (e) { return ''; }
        }
        var tilesHtml = '';
        if (yStat) {
            var topDirector = (yStat.topDirectors && yStat.topDirectors.length) ? yStat.topDirectors[0] : null;
            tilesHtml =
                '<div class="ir-mem-overview">' +
                    '<div class="ir-mem-overview-tile"><span class="ir-mem-overview-v">' + (yStat.ratingsCount|0) + '</span><span class="ir-mem-overview-l">rated</span></div>' +
                    (yStat.avgRating > 0 ? '<div class="ir-mem-overview-tile"><span class="ir-mem-overview-v">' + yStat.avgRating.toFixed(2) + '★</span><span class="ir-mem-overview-l">avg</span></div>' : '') +
                    (yStat.hoursWatched > 0 ? '<div class="ir-mem-overview-tile"><span class="ir-mem-overview-v">' + yStat.hoursWatched.toFixed(0) + 'h</span><span class="ir-mem-overview-l">watched</span></div>' : '') +
                    (yStat.firstWatched ? '<div class="ir-mem-overview-tile"><span class="ir-mem-overview-v">' + esc(fmtShortDate(yStat.firstWatched)) + '</span><span class="ir-mem-overview-l">first watched</span></div>' : '') +
                    (yStat.lastWatched  ? '<div class="ir-mem-overview-tile"><span class="ir-mem-overview-v">' + esc(fmtShortDate(yStat.lastWatched))  + '</span><span class="ir-mem-overview-l">last watched</span></div>' : '') +
                    (yStat.mostWatchedDay ? '<div class="ir-mem-overview-tile"><span class="ir-mem-overview-v">' + esc(yStat.mostWatchedDay) + '</span><span class="ir-mem-overview-l">' + esc(tr('stats.most_watched_day_n', { n: (yStat.mostWatchedDayCount|0) }, 'most-watched day · {n} films')) + '</span></div>' : '') +
                    (yStat.peakDate    ? '<div class="ir-mem-overview-tile"><span class="ir-mem-overview-v">' + (yStat.peakDateCount|0) + '</span><span class="ir-mem-overview-l">' + esc(tr('stats.peak_day_d', { date: fmtShortDate(yStat.peakDate) }, 'peak day · {date}')) + '</span></div>' : '') +
                    (topDirector ? '<div class="ir-mem-overview-tile"><span class="ir-mem-overview-v">' + esc(topDirector.name) + '</span><span class="ir-mem-overview-l">' + esc(tr('stats.top_director_n', { n: (topDirector.count|0) }, 'top director · {n} films')) + '</span></div>' : '') +
                    (yStat.topFilmTitle ? '<div class="ir-mem-overview-tile ir-mem-overview-clickable" data-iid="' + esc(yStat.topFilmId) + '"><span class="ir-mem-overview-v">' + (yStat.topFilmStars > 0 ? _fmtScoreStar(yStat.topFilmStars, '') : '—') + '</span><span class="ir-mem-overview-l">' + esc(tr('stats.best_film', { title: yStat.topFilmTitle }, 'best · {title}')) + '</span></div>' : '') +
                '</div>';
        }

        // Per-year rank lists + mini histogram + people
        function rankList(items, max) {
            if (!items || !items.length) return '<div class="ir-mem-rank-empty">—</div>';
            var m = Math.max(1, items[0].count);
            return '<ul class="ir-mem-rank">' + items.slice(0, max||5).map(function (it) {
                var pct = Math.round((it.count / m) * 100);
                return '<li class="ir-mem-rank-row"><span class="ir-mem-rank-name">' + esc(it.name) + '</span>' +
                    '<span class="ir-mem-rank-bar"><span class="ir-mem-rank-fill" style="width:' + pct + '%"></span></span>' +
                    '<span class="ir-mem-rank-n">' + (it.count|0) + '</span></li>';
            }).join('') + '</ul>';
        }
        function personGrid(items, max) {
            if (!items || !items.length) return '<div class="ir-mem-rank-empty">—</div>';
            return '<div class="ir-mem-people">' + items.slice(0, max||8).map(function (pp) {
                var initial = esc((pp.name || '?').charAt(0).toUpperCase());
                var imgUrl = pp.personId
                    ? _ST_BASE + '/Items/' + encodeURIComponent(pp.personId) + '/Images/Primary?fillHeight=160&fillWidth=160&quality=90'
                    : '';
                var av = '<span class="ir-mem-pp-circle">' +
                    '<span class="ir-mem-pp-fb">' + initial + '</span>' +
                    (imgUrl ? '<img class="ir-mem-pp-img" src="' + esc(imgUrl) + '" loading="lazy" alt="" onerror="this.classList.add(\'ir-mem-pp-img-failed\')" />' : '') +
                '</span>';
                return '<div class="ir-mem-pp" title="' + esc(pp.name + ' — ' + tr('stats.film_count', { n: pp.count }, '{n} films')) + '">' +
                    av + '<span class="ir-mem-pp-name">' + esc(pp.name) + '</span>' +
                    '<span class="ir-mem-pp-count">' + esc(tr('stats.film_count', { n: (pp.count|0) }, '{n} films')) + '</span>' +
                '</div>';
            }).join('') + '</div>';
        }
        // Mini histogram for the year (uses gold gradient + hover popover
        // matching the main histogram).
        var histHtml = '';
        if (yStat && yStat.histogram) {
            var hk = ['0.5','1.0','1.5','2.0','2.5','3.0','3.5','4.0','4.5','5.0'];
            var maxY = 0; hk.forEach(function (k) { if ((yStat.histogram[k]||0) > maxY) maxY = yStat.histogram[k]||0; });
            var bars = hk.map(function (k) {
                var v = yStat.histogram[k] || 0;
                var pct = maxY > 0 ? Math.round((v / maxY) * 100) : 0;
                return '<div class="ir-mem-bar' + (v === 0 ? ' ir-mem-bar-empty' : '') + '" title="' + esc(k+'★ — '+tr('stats.rating_count', { n: v }, '{n} ratings')) + '">' +
                    '<span class="ir-mem-bar-fill" style="height:' + pct + '%"></span>' +
                    '<span class="ir-mem-bar-label">' + esc(k) + '</span>' +
                    '<span class="ir-mem-bar-pop"><b>' + v + '</b> ' + esc(tr('stats.rated_word', null, 'rated')) + ' ' + esc(k) + '★</span>' +
                '</div>';
            }).join('');
            histHtml = '<div class="ir-mem-hist" style="height:140px">' + bars + '</div>';
        }

        var richHtml = yStat
            ? '<div class="ir-mem-section ir-mem-yearpage-grid">' +
                '<div class="ir-mem-yearpage-col"><h5 class="ir-mem-statcol-title">Top genres</h5>' + rankList(yStat.topGenres, 6) + '</div>' +
                (histHtml ? '<div class="ir-mem-yearpage-col"><h5 class="ir-mem-statcol-title">Ratings spread</h5>' + histHtml + '</div>' : '') +
                ((yStat.topDirectors && yStat.topDirectors.length) ? '<div class="ir-mem-yearpage-col"><h5 class="ir-mem-statcol-title">Top directors</h5>' + personGrid(yStat.topDirectors, 8) + '</div>' : '') +
                ((yStat.topActors && yStat.topActors.length) ? '<div class="ir-mem-yearpage-col"><h5 class="ir-mem-statcol-title">Top actors</h5>' + personGrid(yStat.topActors, 12) + '</div>' : '') +
            '</div>'
            : '';

        if (rows.length === 0 && !yStat) {
            return '<div class="ir-mem-profile">' + head + '<div class="ir-ov-empty">' + esc(tr('stats.no_ratings_in', { year: y }, 'No ratings recorded in {year}.')) + '</div></div>';
        }

        function starRow(stars) {
            var html = '<span class="ir-mem-stars">';
            for (var i = 1; i <= 5; i++) {
                var v = stars - (i - 1);
                if (v >= 1)        html += '<span class="ir-mem-star ir-mem-star-full">★</span>';
                else if (v >= 0.5) html += '<span class="ir-mem-star ir-mem-star-half">★</span>';
                else               html += '<span class="ir-mem-star">★</span>';
            }
            html += '</span>';
            return html;
        }

        var listBody = rows.length === 0 ? '' : '<h5 class="ir-mem-statcol-title" style="margin:24px 0 8px">' + esc(tr('stats.all_films_in', { year: y }, 'All films rated in {year}')) + '</h5>' +
            '<ul class="ir-mem-allratings">' + rows.map(function (r) {
                var when = '';
                try { when = new Date(r.ratedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) {}
                return '<li class="ir-mem-allratings-row" data-iid="' + esc(r.itemId) + '">' +
                    '<span class="ir-mem-poster ir-mem-poster-xs" data-iid="' + esc(r.itemId) + '">' + poster(r.itemId) + '</span>' +
                    '<span class="ir-mem-allratings-meta">' +
                        '<span class="ir-mem-allratings-title">' + esc(titleOf(r.itemId)) + (yearOf(r.itemId) ? ' <span class="ir-mem-allratings-year">' + yearOf(r.itemId) + '</span>' : '') + '</span>' +
                        '<span class="ir-mem-allratings-sub">' + esc(when) + '</span>' +
                    '</span>' +
                    starRow(r.stars) +
                '</li>';
            }).join('') + '</ul>';

        return '<div class="ir-mem-profile">' + head + tilesHtml + richHtml + listBody + '</div>';
    }

    function buildProfileFollowPage(p, tab) {
        var label = tab === 'followers' ? 'Followers' : 'Following';
        return '<div class="ir-mem-profile">' +
            '<div class="ir-mem-prof-head">' +
                '<button class="ir-mem-back" type="button">← Back to profile</button>' +
                '<span class="ir-mem-prof-name">' + esc(p.name || '') + ' · ' + esc(label) + '</span>' +
            '</div>' +
            '<div class="ir-mem-followlist"><div class="ir-ov-loading">Loading…</div></div>' +
        '</div>';
    }

    function buildFollowCardsHtml(rows) {
        if (!rows.length) return '<div class="ir-ov-empty">Nobody yet.</div>';
        return '<div class="ir-mem-grid">' + rows.map(function (m) {
            var img = m.hasImage
                ? _ST_BASE + '/Users/' + encodeURIComponent(m.id) + '/Images/Primary?fillHeight=240&fillWidth=240&quality=90'
                : null;
            var avatar = img
                ? '<img class="ir-mem-avatar-img" src="' + esc(img) + '" alt="" loading="lazy" />'
                : '<span class="ir-mem-avatar-fallback">' + esc((m.name || '?').charAt(0).toUpperCase()) + '</span>';
            var followBtn = m.isSelf ? '' :
                '<button class="ir-mem-follow-btn ' + (m.isFollowing ? 'ir-mem-follow-on' : '') + '" data-uid="' + esc(m.id) + '" type="button">' +
                    (m.isFollowing ? 'Following' : 'Follow') +
                '</button>';
            return '<div class="ir-mem-card ir-mem-card-v2">' +
                '<button class="ir-mem-card-body" data-uid="' + esc(m.id) + '" data-uname="' + esc(m.name) + '" type="button">' +
                    '<span class="ir-mem-avatar">' + avatar + '</span>' +
                    '<span class="ir-mem-name">' + esc(m.name) + '</span>' +
                    '<span class="ir-mem-stats">' +
                        '<span class="ir-mem-stat"><b>' + (m.followersCount|0) + '</b> followers</span>' +
                    '</span>' +
                '</button>' + followBtn +
            '</div>';
        }).join('') + '</div>';
    }

    function refreshFavoritesRow() {
        var favsEl = _overlay.querySelector('.ir-ov-favs');
        if (!favsEl) return;

        // Only show on the Films view — hidden on Watchlist/Liked/Diary/Recs
        if (_overlayView !== 'films') {
            favsEl.classList.add('ir-ov-favs-hidden');
            return;
        }
        favsEl.classList.remove('ir-ov-favs-hidden');

        apiMyFavorites().then(function (favs) {
            _favItemIds = favs || [];
            var fetchIds = _favItemIds.filter(function (x) { return !!x; });

            var renderGroups = function (meta) {
                // Late-callback guard: if the user switched away from the
                // Films view between fetch start and fetch resolve, never
                // re-show the favorites row. Without this check the
                // favorites strip would briefly reappear on Watchlist /
                // Liked / etc whenever the user switched fast enough.
                if (_overlayView !== 'films') {
                    favsEl.classList.add('ir-ov-favs-hidden');
                    return;
                }
                meta = meta || {};
                // Group existing favorites by type. Order within a group
                // follows the original storage order so the user controls
                // the slot positions.
                var groups = { Movie: [], Series: [], Season: [], Episode: [] };
                _favItemIds.forEach(function (id) {
                    if (!id) return;
                    var m = meta[id] || {};
                    var t = m.type || 'Movie';
                    if (!groups[t]) groups[t] = [];
                    groups[t].push({ id: id, m: m });
                });

                // The favorites row now follows the active type tab so the
                // user only sees the relevant Top 4 for whatever they're
                // browsing. "All" shows whichever rows have content (and
                // always Movies since it's the most common pinning).
                favsEl.innerHTML = '';

                if (_activeTab === 'all') {
                    renderOneFavRow(favsEl, '\u2605 Top 4 Movies',   groups.Movie,   'Movie');
                    if (groups.Series.length > 0)
                        renderOneFavRow(favsEl, '\u2605 Top 4 Series',  groups.Series,  'Series');
                    if (groups.Season.length > 0)
                        renderOneFavRow(favsEl, '\u2605 Top 4 Seasons', groups.Season, 'Season');
                    if (groups.Episode.length > 0)
                        renderOneFavRow(favsEl, '\u2605 Top 4 Episodes', groups.Episode, 'Episode');
                } else if (_activeTab === 'Movie') {
                    renderOneFavRow(favsEl, '\u2605 Top 4 Movies', groups.Movie, 'Movie');
                } else if (_activeTab === 'Series') {
                    renderOneFavRow(favsEl, '\u2605 Top 4 Series', groups.Series, 'Series');
                } else if (_activeTab === 'Season') {
                    renderOneFavRow(favsEl, '\u2605 Top 4 Seasons', groups.Season, 'Season');
                } else if (_activeTab === 'Episode') {
                    renderOneFavRow(favsEl, '\u2605 Top 4 Episodes', groups.Episode, 'Episode');
                } else if (_activeTab === 'Anime') {
                    // Anime items live inside the Movie/Series/Episode
                    // groups — pull anime out of each, cap at 4 total.
                    var animeItems = [];
                    ['Movie','Series','Season','Episode'].forEach(function (t) {
                        (groups[t] || []).forEach(function (e) {
                            if (e.m && e.m.isAnime) animeItems.push(e);
                        });
                    });
                    renderOneFavRow(favsEl, '\u2605 Top 4 Anime', animeItems.slice(0, 4), 'Anime');
                }
            };

            if (fetchIds.length === 0) { renderGroups({}); return; }
            getItemsMeta(fetchIds).then(renderGroups);
        });
    }

    // Render a single favorites sub-row (Movies / Series / Episodes).
    // Always shows 4 slots; fills with placeholders for empty ones.
    function renderOneFavRow(parent, titleText, items, type, showWhenEmpty) {
        var wrap = document.createElement('div');
        wrap.className = 'ir-ov-favs-section';

        var title = document.createElement('div');
        title.className = 'ir-ov-favs-title';
        title.textContent = titleText;
        wrap.appendChild(title);

        var grid = document.createElement('div');
        grid.className = 'ir-ov-favs-grid';
        for (var i = 0; i < 4; i++) {
            var entry = items[i];
            if (!entry) {
                var ph = document.createElement('div');
                ph.className = 'ir-ov-fav-empty';
                var hint = type === 'Series'  ? 'pin a series'
                         : type === 'Season'  ? 'pin a season'
                         : type === 'Episode' ? 'pin an episode'
                         : type === 'Anime'   ? 'pin an anime'
                         : 'pin a film';
                ph.innerHTML = '<div class="ir-ov-fav-empty-num">#' + (i + 1) + '</div>' +
                               '<div class="ir-ov-fav-empty-plus">+</div>' +
                               '<div class="ir-ov-fav-empty-hint">' + hint + '</div>';
                grid.appendChild(ph);
                continue;
            }
            var card = buildOverlayCard({
                itemId: entry.id,
                name: entry.m.name || entry.id,
                year: entry.m.year || 0,
                runtime: entry.m.runtime || 0,
                communityRating: entry.m.communityRating || 0,
                imageTag: entry.m.imageTag || null,
                type: entry.m.type || type
            }, { badge: '\u2605 #' + (i + 1), favSlotIndex: i });
            grid.appendChild(card);
        }
        wrap.appendChild(grid);
        parent.appendChild(wrap);
    }

    function openMyRatings() {
        var ov = ensureOverlay();
        _overlay.querySelector('.ir-ov-sort').value = _sortKey;
        // Reset filters
        _activeTab = 'all';
        _overlayView = 'films';
        _searchQuery = '';
        _starFilter = 'all';
        _currentListId = null;
        _watchlistScope = 'mine';
        _watchlistUserFilter = '';
        _everyoneUsers = [];
        var searchEl = _overlay.querySelector('.ir-ov-search');
        if (searchEl) searchEl.value = '';
        var starFilterEl = _overlay.querySelector('.ir-ov-starfilter');
        if (starFilterEl) starFilterEl.value = 'all';
        _overlay.querySelectorAll('.ir-ov-tab').forEach(function (t) { t.classList.remove('ir-ov-tab-active'); });
        var allTab = _overlay.querySelector('.ir-ov-tab[data-tab="all"]');
        if (allTab) allTab.classList.add('ir-ov-tab-active');
        _overlay.querySelectorAll('.ir-ov-view').forEach(function (v) { v.classList.remove('ir-ov-view-active'); });
        var filmsView = _overlay.querySelector('.ir-ov-view[data-view="films"]');
        if (filmsView) filmsView.classList.add('ir-ov-view-active');

        ov.classList.add('ir-ov-open');
        document.documentElement.classList.add('ir-ov-locked');
        document.body.classList.add('ir-ov-locked');
        document.documentElement.style.overflow = 'hidden';

        // [#27, NSMY] With the overlay open, Back used to navigate the Jellyfin
        // page behind it while the overlay stayed on screen — you appeared to
        // go nowhere. Push one history entry when it opens, so Back pops that
        // entry and closes the overlay instead. Jellyfin's router owns the
        // hash, so the entry deliberately keeps the same URL: this adds a step
        // to the stack without pretending to be a route.
        try {
            if (!_ovHistoryDepth) {
                history.pushState({ stOverlay: true }, '', location.href);
                _ovHistoryDepth = 1;
            }
        } catch (e) {}
        applyOverlayViewVisibility();
        loadOverlayView();
    }

    // [#27, NSMY] Closing the overlay used to be open-coded in six places and
    // only ONE of them undid everything. The close button removed the two
    // ir-ov-locked classes and the inline overflow; Escape and navigateToItem
    // cleared only the inline style; the three card/row click handlers cleared
    // nothing at all. Since the lock is `overflow:hidden!important` on html AND
    // body, clicking a film inside My Ratings left the whole Jellyfin web UI
    // unscrollable until a reload — and going back did not help, because the
    // class was still there. Navigating from the pill's recent list did not do
    // it, which is what made it look arbitrary.
    //
    // So: one function, every caller, and it always undoes all three things.
    // `navigating` = the caller is about to change the hash itself. Then the
    // entry opening the overlay pushed must be LEFT alone: the caller's own
    // navigation pushes on top of it, so Back from the film lands on the
    // pre-overlay page exactly as it should. Rewinding here instead would race
    // that navigation and could take the user somewhere neither of us meant.
    function closeOverlay(navigating) {
        var wasOpen = !!(_overlay && _overlay.classList.contains('ir-ov-open'));
        if (_overlay) _overlay.classList.remove('ir-ov-open');
        if (wasOpen && _ovHistoryDepth && !navigating) {
            // Closed in place (X, Escape): hand back the entry it took, so one
            // Back press still means "the page before StarTrack".
            _ovHistoryDepth = 0;
            try { if (history.state && history.state.stOverlay) history.back(); } catch (e) {}
        } else if (wasOpen) {
            _ovHistoryDepth = 0;
        }
        document.documentElement.classList.remove('ir-ov-locked');
        document.body.classList.remove('ir-ov-locked');
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
    }

    // Belt and braces: whatever happens, a page navigation must not leave the
    // page locked. Any route out of the overlay that this file does not know
    // about still ends with a scrollable UI.
    window.addEventListener('hashchange', function () {
        if (!_overlay || !_overlay.classList.contains('ir-ov-open')) {
            document.documentElement.classList.remove('ir-ov-locked');
            document.body.classList.remove('ir-ov-locked');
            document.documentElement.style.overflow = '';
            document.body.style.overflow = '';
        }
    });

    // How many history entries the overlay has pushed (0 or 1).
    var _ovHistoryDepth = 0;

    window.addEventListener('popstate', function () {
        if (_ovHistoryDepth && _overlay && _overlay.classList.contains('ir-ov-open')) {
            _ovHistoryDepth = 0;
            closeOverlay();
        } else {
            _ovHistoryDepth = 0;
        }
    });

    // Called by sync/import handlers after data changes to refresh the grid
    function loadMyRatings() { loadOverlayView(); }

    // ── Sidebar injection ─────────────────────────────────────────────────

    // [#27, NSMY] "still works off old homepage style (side menu), no top bar
    // nav link for the new Jellyfin Display mode."
    //
    // The sidebar link goes into the nav DRAWER, which the newer Jellyfin
    // layouts do not always put on screen — so on those there was no way into
    // My Ratings at all. The header is the one piece of chrome those layouts do
    // keep, so put a star there as well. Deliberately conditional: it is only
    // added when the header row is actually visible, so nothing changes for the
    // layouts where the drawer already works, and it removes itself on the
    // pages where StarTrack hides (video player, dashboard).
    function injectHeaderButton() {
        if (document.getElementById('ir-hdr-link')) return;

        // Jellyfin 12.1 replaced the old chrome with a Material-UI app bar: the
        // drawer is gone from the layout and .skinHeader/.headerRight are still
        // in the DOM but display:none, so a link injected there is invisible.
        // The nav lives in the toolbar's first MuiStack, next to Favourites and
        // Movies — that is the "top bar nav link" #27 asked for. Match the
        // siblings by CLONING one of their class lists: MUI's class names are
        // generated per build, so copying beats guessing at them.
        var stack = document.querySelector('.MuiToolbar-root .MuiStack-root');
        if (stack && stack.offsetParent !== null) {
            var sibling = stack.querySelector('a.MuiButton-root, a.MuiButtonBase-root');
            var a = document.createElement('a');
            a.id = 'ir-hdr-link';
            a.href = 'javascript:void(0)';
            a.className = (sibling ? sibling.className + ' ' : '') + 'ir-hdr-navlink';
            a.setAttribute('aria-label', 'My Ratings');
            a.title = 'My Ratings';
            a.textContent = '★ My Ratings';
            a.addEventListener('click', function (e) {
                e.preventDefault(); e.stopPropagation(); openMyRatings();
            });
            stack.appendChild(a);
            return;
        }

        // Older layouts: the icon row at the right of the classic header.
        // offsetParent is null for display:none — if the header is not on
        // screen there is nothing to attach to and nothing to do.
        var host = document.querySelector('.headerRight') || document.querySelector('.skinHeader');
        if (!host || host.offsetParent === null) return;

        var b = document.createElement('button');
        b.id = 'ir-hdr-link';
        b.className = 'paper-icon-button-light ir-hdr-link';
        b.title = 'My Ratings';
        b.setAttribute('aria-label', 'My Ratings');
        b.innerHTML = '<span class="ir-hdr-star">★</span>';
        b.addEventListener('click', function (e) {
            e.preventDefault(); e.stopPropagation(); openMyRatings();
        });
        host.insertBefore(b, host.firstChild);
    }

    function removeHeaderButton() {
        var b = document.getElementById('ir-hdr-link');
        if (b && b.parentNode) b.parentNode.removeChild(b);
    }

    function injectSidebar() {
        if (document.getElementById('ir-nav-link')) return;

        // Strategy: find the parent of any existing navMenuSection elements.
        // This works regardless of whether the sidebar uses <nav> or a <div>.
        var existingSections = document.querySelectorAll('.navMenuSection');
        var container = null;
        if (existingSections.length) {
            container = existingSections[0].parentElement;
        }
        // Fallback: try known Jellyfin scroll-container selectors
        if (!container) {
            container = document.querySelector('.mainDrawer-scrollContainer')
                     || document.querySelector('.scrollContainer')
                     || document.querySelector('[class*="scrollContainer"]')
                     || document.querySelector('.mainDrawer')
                     || document.querySelector('#mainDrawer');
        }
        if (!container) return;

        var link = document.createElement('a');
        link.id = 'ir-nav-link';
        link.href = 'javascript:void(0)';
        link.className = 'navMenuOption emby-button';
        link.setAttribute('role', 'menuitem');
        link.innerHTML =
            '<span class="ir-nav-icon">\u2605</span>' +
            '<span class="ir-nav-text">My Ratings</span>';
        link.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openMyRatings();
        });

        var section = document.createElement('div');
        section.id = 'ir-nav-section';
        section.className = 'navMenuSection';
        section.innerHTML = '<div class="sectionTitle" style="padding:16px 20px 4px;font-size:.72em;text-transform:uppercase;letter-spacing:.1em;color:rgba(255,255,255,.4);font-weight:600">StarTrack</div>';
        section.appendChild(link);

        // Insert before the "User" section (which contains Settings / Sign Out)
        var inserted = false;
        var allSections = container.querySelectorAll('.navMenuSection');
        for (var si = 0; si < allSections.length; si++) {
            var header = allSections[si].querySelector('.sectionTitle, .navSection, [class*="header"], [class*="Header"]');
            var htext = (header ? header.textContent : allSections[si].childNodes[0] && allSections[si].childNodes[0].textContent || '').trim().toLowerCase();
            if (htext === 'user' || htext === 'account') {
                container.insertBefore(section, allSections[si]);
                inserted = true; break;
            }
        }
        // Fallback: insert before the section containing "Sign Out"
        if (!inserted) {
            for (var sj = 0; sj < allSections.length; sj++) {
                var links = allSections[sj].querySelectorAll('a, button');
                for (var lk = 0; lk < links.length; lk++) {
                    if (/sign\s*out|log\s*out/i.test(links[lk].textContent)) {
                        container.insertBefore(section, allSections[sj]);
                        inserted = true; break;
                    }
                }
                if (inserted) break;
            }
        }
        if (!inserted) container.appendChild(section);
    }

    // ── Render: item view ─────────────────────────────────────────────────

    var _pendingStars = 0;

    function render(data) {
        var el = _el; if (!el) return;
        var myUid = getUserId();
        var total = (data && data.totalRatings) || 0;
        var avg   = (data && data.averageRating) || 0;

        var icon = el.querySelector('.ir-star-icon'), avgTxt = el.querySelector('.ir-avg-text'), lbl = el.querySelector('.ir-label');
        if (total > 0) {
            icon.textContent = '\u2605'; icon.style.opacity = '1';
            avgTxt.textContent = _fmtAvg(avg); avgTxt.style.display = '';
            if (lbl) lbl.style.display = 'none';
        } else {
            icon.textContent = '\u2606'; icon.style.opacity = '0.5';
            avgTxt.style.display = 'none';
            if (lbl) { lbl.textContent = 'Rate'; lbl.style.color = ''; lbl.style.display = ''; }
        }

        el.querySelector('.ir-big-avg').textContent = total > 0 ? _fmtAvg(avg) : '\u2013';
        el.querySelector('.ir-count').textContent   = '(' + total + ' rating' + (total !== 1 ? 's' : '') + ')';

        var ratings = (data && data.userRatings) || [];
        var myRat = null;
        if (myUid) {
            var myUidN = myUid.replace(/-/g, '');
            for (var i = 0; i < ratings.length; i++) {
                if (ratings[i].userId === myUid || ratings[i].userId === myUidN) { myRat = ratings[i]; break; }
            }
        }
        var myVal = myRat ? myRat.stars : 0;
        _pendingStars = myVal;
        setStarDisplay(myVal);

        var yc = el.querySelector('.ir-yc'), rb = el.querySelector('.ir-rb'), submit = el.querySelector('.ir-submit'), rev = el.querySelector('.ir-rev');
        yc.textContent     = myVal ? _selectedCaption(myVal) : '';
        rb.style.display   = myVal ? '' : 'none';
        submit.textContent = myVal ? '\u2605 Update Rating' : '\u2605 Save Rating';
        submit.classList.toggle('ir-ready', myVal > 0);
        if (rev) rev.value = (myRat && myRat.review) ? myRat.review : '';
        var spoilCb = el.querySelector('.ir-rev-spoil-cb');
        if (spoilCb) spoilCb.checked = !!(myRat && myRat.containsSpoilers);
        // Bring back an unsaved draft for this film, if there is one.
        var draftEl = el.querySelector('.ir-rev-draft');
        if (rev) {
            rev._stSaved = rev.value;
            rev._stSavedSp = !!(spoilCb && spoilCb.checked);
            var dr = _draftGet(_curId);
            if (dr && (dr.text !== rev._stSaved || !!dr.spoilers !== rev._stSavedSp)) {
                rev.value = dr.text;
                if (spoilCb) spoilCb.checked = !!dr.spoilers;
                if (draftEl) draftEl.hidden = false;
            } else {
                if (dr) _draftClear(_curId);
                if (draftEl) draftEl.hidden = true;
            }
            var hintEl = el.querySelector('.ir-rev-hint');
            if (hintEl) hintEl.textContent = rev.value.length + ' / ' + (_STARTRACK_CONFIG.maxReviewLength || 10000);
        }
        if (typeof _revShowEditor === 'function') _revShowEditor();

        var listEl = el.querySelector('.ir-list');
        listEl.innerHTML = ratings.length
            ? ratings.map(function (r) {
                var hasRev = r.review && r.review.trim();
                return '<div class="ir-li">' +
                    '<div class="ir-li-top">' +
                        '<span class="ir-ln">' + esc(r.userName) + '</span>' +
                        '<span class="ir-ls">' + starsText(r.stars) + '</span>' +
                        '<span class="ir-lv">' + timeAgo(r.ratedAt) + '</span>' +
                    '</div>' +
                    (hasRev ? reviewBlock('div', 'ir-li-review', r.review, r.containsSpoilers, _isMe(r.userId), true) : '') +
                    (hasRev ? _likeRowHtml(r) : '') +
                '</div>';
              }).join('')
            : '<p class="ir-empty">No ratings yet \u2013 be the first!</p>';

        _clampReviews(listEl);

        upsertPageBadge(data);
    }

    // A heart under each review, as on Letterboxd. Your own review shows its
    // count only; you cannot like it.
    function _likeRowHtml(r) {
        var n = r.likeCount || 0, mine = _isMe(r.userId), on = !!r.likedByMe;
        var count = '<span class="ir-like-n">' + esc(_likeLabel(n)) + '</span>';
        if (mine) return n ? '<div class="ir-li-foot"><span class="ir-like-own">\u2665</span>' + count + '</div>' : '';
        return '<div class="ir-li-foot">' +
            '<button type="button" class="ir-like' + (on ? ' ir-on' : '') + '" data-author="' + esc(r.userId) + '" data-n="' + n + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
                '<span class="ir-like-heart" aria-hidden="true">' + (on ? '\u2665' : '\u2661') + '</span>' +
                '<span class="ir-like-t">' + esc(on ? tr('review.liked', null, 'Liked') : tr('review.like', null, 'Like')) + '</span>' +
            '</button>' + count +
        '</div>';
    }

    // Long reviews show their first lines with a Read more, as on Letterboxd.
    // Measured after layout, so only reviews that really overflow get one.
    function _clampReviews(listEl) {
        if (!listEl) return;
        listEl.querySelectorAll('.ir-li-review').forEach(function (box) {
            if (box.classList.contains('ir-spoil')) return;   // already folded
            box.classList.add('ir-clamp');
        });
        var measure = function () {
            listEl.querySelectorAll('.ir-li-review.ir-clamp').forEach(function (box) {
                if (box.scrollHeight - box.clientHeight < 4) { box.classList.remove('ir-clamp'); return; }
                if (box.nextElementSibling && box.nextElementSibling.classList.contains('ir-li-more')) return;
                var more = document.createElement('button');
                more.type = 'button';
                more.className = 'ir-li-more';
                more.textContent = tr('review.read_more', null, 'Read more');
                more.setAttribute('aria-expanded', 'false');
                more.addEventListener('click', function (e) {
                    e.stopPropagation();
                    var opening = box.classList.contains('ir-clamp');
                    box.classList.toggle('ir-clamp', !opening);
                    more.textContent = opening ? tr('review.read_less', null, 'Show less') : tr('review.read_more', null, 'Read more');
                    more.setAttribute('aria-expanded', opening ? 'true' : 'false');
                });
                box.parentNode.insertBefore(more, box.nextSibling);
            });
        };
        if (listEl.offsetParent) measure();
        else listEl._irMeasure = measure;   // list is collapsed; measure when shown
    }

    // ── Render: recent panel (home screen) ────────────────────────────────

    function renderRecent(items, isCommunity) {
        var el = _el; if (!el) return;
        var container = el.querySelector('.ir-rec-list');
        if (!items || !items.length) {
            container.innerHTML = '<p class="ir-empty">' +
                (isCommunity
                    ? esc(tr('widget.community_recent_empty', null, 'No ratings on this server yet — rate something to get started.'))
                    : esc(tr('widget.recent_empty', null, "You haven't rated anything yet."))) +
                '</p>';
            return;
        }
        var ids = items.map(function (r) { return r.itemId; });
        getItemsMeta(ids).then(function (meta) {
            container.innerHTML = items.map(function (r) {
                var m = meta[r.itemId] || {}, name = m.name || r.itemId;
                var byLine = isCommunity && r.userName
                    ? '<span class="ir-rec-by">' + esc(r.userName) + '</span> \u00b7 '
                    : '';
                return '<div class="ir-rec-item" data-id="' + esc(r.itemId) + '">' +
                    '<div class="ir-rec-info">' +
                        '<div class="ir-rec-name">' + esc(name) + '</div>' +
                        '<div class="ir-rec-meta">' + byLine + (m.year ? m.year + ' \u00b7 ' : '') + timeAgo(r.ratedAt) + '</div>' +
                        (r.review ? reviewBlock('div', 'ir-rec-rev', r.review, r.containsSpoilers, !isCommunity || _isMe(r.userId), 'line') : '') +
                    '</div>' +
                    '<span class="ir-rec-stars">' + _fmtScoreStar(r.stars) + '</span>' +
                '</div>';
            }).join('');
            container.querySelectorAll('.ir-rec-item').forEach(function (row) {
                row.addEventListener('click', function () {
                    var id = row.dataset.id;
                    if (id) { var p = _el && _el.querySelector('.ir-panel'); if (p) p.classList.remove('ir-open'); window.location.hash = '#!/details?id=' + id; }
                });
            });
        });
    }

    // ── Interactions ──────────────────────────────────────────────────────

    // ── TV: keep D-pad focus INSIDE the open rating panel ────────────────
    // [v1.6.5] (#8, locksoft follow-up video) v1.6.4 made the panel controls
    // focusable, but opening the panel never moved focus into it and nothing
    // stopped webOS/Tizen spatial navigation from walking straight back out.
    // Net effect on a TV: the star row was unreachable, so the panel could be
    // opened but a rating could not actually be set. His words: "this button
    // only opens and closes, it should open and get the focus on the stars".
    //
    // Rows are derived from the RENDERED layout (bucketed by vertical
    // position) rather than a hardcoded list of selectors, so the panel's
    // markup can change without silently breaking remote navigation again.

    function _stPanelFocusables(panel) {
        var sel = '.ir-sw, button, textarea, select, input:not([type=hidden]), a[href], [tabindex]';
        return Array.prototype.filter.call(panel.querySelectorAll(sel), function (n) {
            if (n.disabled) return false;
            if (n.getAttribute('tabindex') === '-1') return false;
            var r = n.getBoundingClientRect();
            return r.width > 0 && r.height > 0;      // visible only
        });
    }

    // Group focusables into visual rows, each ordered left-to-right.
    function _stPanelRows(panel) {
        var items = _stPanelFocusables(panel), buckets = {}, keys = [];
        items.forEach(function (n) {
            var top = Math.round(n.getBoundingClientRect().top / 10) * 10;
            if (!buckets[top]) { buckets[top] = []; keys.push(top); }
            buckets[top].push(n);
        });
        keys.sort(function (a, b) { return a - b; });
        return keys.map(function (k) {
            return buckets[k].sort(function (a, b) {
                return a.getBoundingClientRect().left - b.getBoundingClientRect().left;
            });
        });
    }

    // Focus the star matching the current rating, so OK/Enter on open is
    // already sitting on something useful. Falls back to the first control.
    function _stFocusPanelStart(panel) {
        if (!_ST_IS_TV || !panel) return;
        setTimeout(function () {
            try {
                var stars = panel.querySelectorAll('.ir-sw');
                if (stars.length) {
                    var cur = panel.querySelector('.ir-sw.ir-full:last-of-type');
                    (cur || stars[0]).focus();
                    return;
                }
                var f = _stPanelFocusables(panel);
                if (f.length) f[0].focus();
            } catch (e) {}
        }, 0);   // after the render pass that rebuilds the star row
    }

    function _stBindPanelFocusTrap(panel, pill, closeFn) {
        if (!_ST_IS_TV || !panel) return;
        panel.addEventListener('keydown', function (e) {
            if (!panel.classList.contains('ir-open')) return;

            var k = e.key;
            if (k === 'Escape' || k === 'Backspace' || k === 'GoBack' || k === 'XF86Back') {
                e.preventDefault(); e.stopPropagation();
                closeFn();
                // Under "never" the pill is display:none and cannot take focus;
                // the page badge is what opened the panel, so Back lands there.
                try {
                    if (pill && pill.offsetParent !== null) pill.focus();
                    else { var b = document.getElementById('ir-page-badge'); if (b) b.focus(); }
                } catch (err) {}
                return;
            }

            var horiz = (k === 'ArrowLeft' || k === 'ArrowRight');
            var vert  = (k === 'ArrowUp'   || k === 'ArrowDown');
            if (!horiz && !vert) return;

            var active = document.activeElement;
            // Inside the review box, left/right belong to the caret.
            if (active && active.classList && active.classList.contains('ir-rev') && horiz) return;

            var rows = _stPanelRows(panel.querySelector('.ir-rev-full .ir-rev-sheet') || panel);
            if (!rows.length) return;

            var r = -1, c = -1;
            for (var i = 0; i < rows.length && r < 0; i++) {
                var j = rows[i].indexOf(active);
                if (j >= 0) { r = i; c = j; }
            }
            // Focus drifted outside the panel — pull it back in rather than
            // letting the platform keep walking away.
            if (r < 0) { e.preventDefault(); rows[0][0].focus(); return; }

            var nr = r, nc = c;
            if (horiz) {
                nc = c + (k === 'ArrowRight' ? 1 : -1);
                if (nc < 0 || nc >= rows[r].length) { e.preventDefault(); e.stopPropagation(); return; }  // stay put, don't escape
            } else {
                nr = r + (k === 'ArrowDown' ? 1 : -1);
                if (nr < 0 || nr >= rows.length) { e.preventDefault(); e.stopPropagation(); return; }
                nc = Math.min(c, rows[nr].length - 1);
            }

            e.preventDefault(); e.stopPropagation();
            try { rows[nr][nc].focus(); } catch (err) {}
        }, true);   // capture: beat the platform's own spatial navigation
    }

    function bindInteractions(el) {
        bindLanguagePickers(el);
        bindSizeToggle(el);

        var pill = el.querySelector('.ir-pill'), panel = el.querySelector('.ir-panel');
        if (pill) pill.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pill.click(); } });
        var tb = el.querySelector('.ir-tb'), listEl = el.querySelector('.ir-list');
        var rb = el.querySelector('.ir-rb'), submit = el.querySelector('.ir-submit');
        // Disarming has to reach outside this closure: switching film while
        // Remove is armed would otherwise let one click delete the NEW film's
        // rating. See the _curId change in the pill updater.
        var flash = el.querySelector('.ir-flash'), yc = el.querySelector('.ir-yc');
        var rev = el.querySelector('.ir-rev'), revHint = el.querySelector('.ir-rev-hint');
        var actLike  = el.querySelector('.ir-act-like');
        var actWatch = el.querySelector('.ir-act-watch');
        var actFav   = el.querySelector('.ir-act-fav');
        var actList  = el.querySelector('.ir-act-list');
        if (actList) actList.addEventListener('click', function (e) {
            e.stopPropagation();
            if (_curId) addToListPrompt(_curId);
        });
        var open = false, listOpen = false;

        // ---- log a watch (v1.6.5) ----
        var logTb     = el.querySelector('.ir-log-tb');
        var logBox    = el.querySelector('.ir-log-box');
        var logDate   = el.querySelector('.ir-log-date');
        var logGo     = el.querySelector('.ir-log-go');
        var logStatus = el.querySelector('.ir-log-status');

        if (logTb) logTb.addEventListener('click', function () {
            var opening = logBox.style.display === 'none';
            logBox.style.display = opening ? 'block' : 'none';
            if (opening && logDate && !logDate.value) {
                // Default to today in the viewer's own timezone. A diary entry
                // is a day, so the date input is the right control.
                var d = new Date();
                logDate.value = d.getFullYear() + '-' +
                    String(d.getMonth() + 1).padStart(2, '0') + '-' +
                    String(d.getDate()).padStart(2, '0');
            }
            if (logStatus) logStatus.textContent = '';
        });

        if (logGo) logGo.addEventListener('click', function () {
            if (!_curId) return;
            logGo.disabled = true;
            if (logStatus) { logStatus.style.color = 'rgba(255,255,255,.6)'; logStatus.textContent = tr('log.saving', null, 'Adding\u2026'); }

            // Send local midday rather than midnight: the server stores UTC, and
            // midnight local can land on the previous day once converted, which
            // would silently file the entry under the wrong date.
            var when = null;
            if (logDate && logDate.value) {
                var p = logDate.value.split('-');
                when = new Date(+p[0], +p[1] - 1, +p[2], 12, 0, 0).toISOString();
            }

            // Carry whatever is currently in the panel, so logging doubles as
            // rating without making the user do it twice.
            // _pendingStars is 0 when nothing is selected, so this lands on
            // null and the entry records a watch without a rating.
            var stars = _pendingStars || null;
            var revTxt = (rev && rev.value) ? rev.value : null;

            // rewatch omitted: the server derives it
            var logSpoil = el.querySelector('.ir-rev-spoil-cb');
            apiDiaryAdd(_curId, when, stars, revTxt, null, !!(logSpoil && logSpoil.checked))
                .then(function (e) {
                    if (!e) { if (logStatus) { logStatus.style.color = '#ff8080'; logStatus.textContent = '\u2717 ' + tr('log.failed', null, 'Could not add.'); } return; }
                    if (logStatus) { logStatus.style.color = '#52b54b'; logStatus.textContent = '\u2713 ' + tr('log.added', null, 'Added to your diary'); }
                    if (revTxt) _draftDone(_curId);
                })
                .catch(function () { if (logStatus) { logStatus.style.color = '#ff8080'; logStatus.textContent = '\u2717 ' + tr('log.failed', null, 'Could not add.'); } })
                .finally(function () { logGo.disabled = false; });
        });

        // TV only: trap D-pad focus inside the panel while it is open, and let
        // Back/Escape close it and hand focus back to the pill.
        _stBindPanelFocusTrap(panel, pill, function () {
            open = false;
            panel.classList.remove('ir-open');
            var lbEl0 = el.querySelector('.ir-lb-view');
            if (lbEl0) lbEl0.style.display = 'none';
        });

        pill.addEventListener('click', function () {
            open = !open;
            panel.classList.toggle('ir-open', open);
            if (open) {
                // Reflect the admin's current review-length cap. maxReviewLength may
                // have arrived from PublicConfig after this panel was built (or changed
                // since), and the textarea's maxlength/counter were baked at build time.
                if (rev) {
                    var _mx = _STARTRACK_CONFIG.maxReviewLength || 10000;
                    rev.setAttribute('maxlength', _mx);
                    if (revHint) revHint.textContent = rev.value.length + ' / ' + _mx;
                    setTimeout(function () {
                        _revFit(rev);
                        if (listEl && listEl._irMeasure && listEl.offsetParent) { var m1 = listEl._irMeasure; listEl._irMeasure = null; m1(); }
                    }, 0);
                }
                // Always reset to the correct primary view when opening. Prevents
                // a stale Letterboxd sync view from being shown on re-open and
                // prevents an empty black panel if the user navigated away while
                // the lb-view was active.
                var lbEl = el.querySelector('.ir-lb-view');
                if (lbEl) lbEl.style.display = 'none';
                if (_curId) {
                    itemView.style.display   = '';
                    recentView.style.display = 'none';
                    apiGet(_curId).then(function (d) { if (d) render(d); _stFocusPanelStart(panel); });
                } else {
                    itemView.style.display   = 'none';
                    recentView.style.display = '';
                    _stFocusPanelStart(panel);
                }
            }
        });
        document.addEventListener('click', function (e) {
            if (open && !el.contains(e.target)) {
                if (typeof _revExitFull === 'function') _revExitFull();
                open = false;
                panel.classList.remove('ir-open');
                // Also collapse the Letterboxd view so the next open doesn't
                // show a stale state
                var lbEl = el.querySelector('.ir-lb-view');
                if (lbEl) lbEl.style.display = 'none';
            }
        });
        tb && tb.addEventListener('click', function () {
            listOpen = !listOpen;
            listEl.style.display = listOpen ? 'block' : 'none';
            if (listOpen && listEl._irMeasure) { var m0 = listEl._irMeasure; listEl._irMeasure = null; m0(); }
            tb.textContent = listOpen ? 'Hide ratings \u25b4' : 'Show all ratings \u25be';
        });

        if (rev) {
            rev.addEventListener('input', function () { if (revHint) revHint.textContent = rev.value.length + ' / ' + (_STARTRACK_CONFIG.maxReviewLength || 10000); _revFit(rev); _draftSchedule(); });
            rev.addEventListener('click', function (e) { e.stopPropagation(); });

            // Ctrl/Cmd+B and +I, as in Letterboxd's own box.
            rev.addEventListener('keydown', function (e) {
                if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
                var k = (e.key || '').toLowerCase();
                if (k === 'b' || k === 'i') {
                    e.preventDefault(); e.stopPropagation();
                    _revWrap(rev, '<' + k + '>', '</' + k + '>');
                }
            });
        }

        // ---- review toolbar: formatting, preview, spoilers ----
        var revPv = el.querySelector('.ir-rev-preview');
        var revPvBtn = el.querySelector('.ir-rev-tool-pv');
        _revShowEditor = function () {
            if (revPv) revPv.style.display = 'none';
            if (rev) { rev.style.display = ''; rev.classList.remove('ir-rev-hidden'); _revFit(rev); }
            if (revPvBtn) { revPvBtn.classList.remove('ir-on'); revPvBtn.setAttribute('aria-pressed', 'false'); }
        };
        el.querySelectorAll('.ir-rev-tool').forEach(function (btn) {
            btn.addEventListener('click', function (e) {
                e.preventDefault(); e.stopPropagation();
                if (!rev) return;
                var t = btn.getAttribute('data-rt');
                if (t === 'full') { _revSetFull(!revWrap.classList.contains('ir-rev-full')); return; }
                if (t === 'preview') {
                    var showing = revPv && revPv.style.display !== 'none';
                    if (showing) { _revShowEditor(); rev.focus(); return; }
                    if (revPv) { revPv.innerHTML = reviewHtml(rev.value.trim()); revPv.style.display = ''; }
                    if (revPv) revPv.style.minHeight = (rev.offsetHeight || 92) + 'px';
                    rev.style.display = 'none';
                    rev.classList.add('ir-rev-hidden');
                    btn.classList.add('ir-on');
                    btn.setAttribute('aria-pressed', 'true');
                    return;
                }
                _revShowEditor();
                if (t === 'a') _revLink(rev);
                else _revWrap(rev, '<' + t + '>', '</' + t + '>');
                _revFit(rev);
            });
        });
        // ---- full-screen writing, like Letterboxd's review dialog ----
        // The same textarea, toolbar and spoiler box move into a centred
        // sheet, so nothing is copied and nothing can get out of step.
        var revWrap = el.querySelector('.ir-rev-wrap');
        var revFullBtn = el.querySelector('.ir-rev-tool-full');
        var revClose = el.querySelector('.ir-rev-close');
        var revSave = el.querySelector('.ir-rev-save');
        var revWatched = el.querySelector('.ir-rev-watched-cb');
        var revDate = el.querySelector('.ir-rev-date');
        var revMsg = el.querySelector('.ir-rev-msg');
        function _revSay(text, kind) {
            if (!revMsg) return;
            revMsg.textContent = text || '';
            revMsg.className = 'ir-rev-msg' + (kind ? ' ir-rev-msg-' + kind : '');
        }
        var panelEl = el.querySelector('.ir-panel');
        function _revFillHead() {
            var id = _curId;
            setStarDisplay(_pendingStars);
            if (!id) return;
            getItemsMeta([id]).then(function (meta) {
                var m = meta[id]; if (!m || id !== _curId) return;
                var tEl = el.querySelector('.ir-rev-title');
                if (tEl) tEl.textContent = m.name + (m.year ? ' (' + m.year + ')' : '');
                var img = el.querySelector('.ir-rev-poster');
                if (img) {
                    if (m.imageTag) { img.src = _ST_BASE + '/Items/' + id + '/Images/Primary?fillHeight=240&fillWidth=160&quality=90&tag=' + m.imageTag; img.style.display = ''; }
                    else img.style.display = 'none';
                }
            });
        }
        function _revSetFull(on, opts) {
            if (!revWrap) return;
            if (on) {
                _revSay('');
                if (revWatched) revWatched.checked = !!(opts && opts.watched);
                if (revDate) revDate.value = (opts && opts.date) || revDate.value || _todayStr();
            }
            revWrap.classList.toggle('ir-rev-full', on);
            if (panelEl) panelEl.classList.toggle('ir-panel-writing', on);
            try { document.documentElement.classList.toggle('ir-writing-lock', on); } catch (e) {}
            if (revFullBtn) {
                revFullBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
                var lbl = on ? tr('review.collapse', null, 'Exit full screen') : tr('review.expand', null, 'Write in full screen');
                revFullBtn.title = lbl; revFullBtn.setAttribute('aria-label', lbl);
            }
            if (on) {
                _revFillHead();
                if (rev) {
                    rev.style.height = '';
                    if (revPv && revPv.style.display !== 'none') { revPv.style.minHeight = ''; }
                    else setTimeout(function () { try { rev.focus(); var n = rev.value.length; rev.setSelectionRange(n, n); rev.scrollTop = rev.scrollHeight; } catch (e) {} }, 0);
                }
            } else {
                _revFit(rev);
                if (revFullBtn) try { revFullBtn.focus(); } catch (e) {}
            }
        }
        _revExitFull = function () { if (revWrap && revWrap.classList.contains('ir-rev-full')) _revSetFull(false); };
        if (revClose) revClose.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); _revSetFull(false); });

        // One Save, as in Letterboxd's dialog: the rating and review, and a
        // diary entry when "Watched on" is ticked.
        function _revSave() {
            var id = _curId;
            if (!id || !rev || !revSave || revSave.disabled) return;
            var stars = _pendingStars || 0;
            var txt = rev.value.trim();
            var sp = !!(revSpoilCb && revSpoilCb.checked);
            var logIt = !!(revWatched && revWatched.checked);
            if (!stars && !logIt) { _revSay(tr('review.need_rating', null, 'Pick a rating, or tick Watched on.'), 'warn'); return; }
            revSave.disabled = true;
            _revSay(tr('review.saving', null, 'Saving\u2026'));
            var jobs = [];
            if (stars) jobs.push(apiPost(id, stars, txt || null, sp));
            if (logIt) {
                var when = null;
                if (revDate && revDate.value) {
                    var dp = revDate.value.split('-');
                    when = new Date(+dp[0], +dp[1] - 1, +dp[2], 12, 0, 0).toISOString();   // local midday, as Log a watch does
                }
                jobs.push(apiDiaryAdd(id, when, stars || null, txt || null, null, sp).then(function (r) { return !!r; }, function () { return false; }));
            }
            Promise.all(jobs).then(function (res) {
                revSave.disabled = false;
                if (!res.every(Boolean)) { _revSay(tr('review.save_failed', null, "Couldn't save. Try again."), 'err'); return; }
                _draftDone(id);
                _revSay('');
                _revSetFull(false);
                if (flash) {
                    flash.textContent = '\u2713 ' + tr('review.saved', null, 'Saved');
                    flash.style.color = '#52b54b';
                    flash.classList.add('ir-show');
                    setTimeout(function () { flash.classList.remove('ir-show'); }, 1800);
                }
                apiGet(id).then(function (d) { if (d && id === _curId) render(d); });
            }, function () {
                revSave.disabled = false;
                _revSay(tr('review.save_failed', null, "Couldn't save. Try again."), 'err');
            });
        }
        if (revSave) revSave.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); _revSave(); });
        if (revWatched) revWatched.addEventListener('click', function (e) { e.stopPropagation(); });
        if (revDate) {
            revDate.addEventListener('click', function (e) { e.stopPropagation(); });
            revDate.addEventListener('change', function () { if (revWatched) revWatched.checked = true; });
        }
        var logWrite = el.querySelector('.ir-log-write');
        if (logWrite) logWrite.addEventListener('click', function (e) {
            e.preventDefault(); e.stopPropagation();
            var ld = el.querySelector('.ir-log-date');
            _revShowEditor();
            _revSetFull(true, { watched: true, date: (ld && ld.value) || _todayStr() });
        });
        if (revWrap) {
            // A click on the dimmed backdrop (the wrap itself) leaves full
            // screen with the text kept.
            revWrap.addEventListener('click', function (e) {
                if (e.target === revWrap && revWrap.classList.contains('ir-rev-full')) { e.stopPropagation(); _revSetFull(false); }
            });
            revWrap.addEventListener('keydown', function (e) {
                if (!revWrap.classList.contains('ir-rev-full')) return;
                var k = e.key;
                var inText = document.activeElement === rev;
                if (k === 'Escape' || k === 'GoBack' || k === 'XF86Back' || (k === 'Backspace' && !inText)) {
                    e.preventDefault(); e.stopPropagation(); _revSetFull(false); return;
                }
                if (k === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); _revSave(); }
            });
        }

        var revSpoilLbl = el.querySelector('.ir-rev-spoil');
        if (revSpoilLbl) revSpoilLbl.addEventListener('click', function (e) { e.stopPropagation(); });

        // ---- drafts ----
        var revSpoilCb = el.querySelector('.ir-rev-spoil-cb');
        var revDraftEl = el.querySelector('.ir-rev-draft');
        var _draftT = null;
        function _draftSchedule() {
            var id = _curId;   // the film being typed about, even if the page changes before the timer
            if (_draftT) clearTimeout(_draftT);
            _draftT = setTimeout(function () {
                _draftT = null;
                if (!id || !rev || id !== _curId) return;
                var sp = !!(revSpoilCb && revSpoilCb.checked);
                if (rev.value === (rev._stSaved || '') && sp === !!rev._stSavedSp) {
                    _draftClear(id);
                    if (revDraftEl) revDraftEl.hidden = true;
                } else {
                    _draftPut(id, rev.value, sp);
                }
            }, 400);
        }
        if (revSpoilCb) revSpoilCb.addEventListener('change', _draftSchedule);
        var revDraftX = el.querySelector('.ir-rev-draft-x');
        if (revDraftX) revDraftX.addEventListener('click', function (e) {
            e.preventDefault(); e.stopPropagation();
            if (!rev) return;
            if (_draftT) { clearTimeout(_draftT); _draftT = null; }
            _draftClear(_curId);
            rev.value = rev._stSaved || '';
            if (revSpoilCb) revSpoilCb.checked = !!rev._stSavedSp;
            if (revHint) revHint.textContent = rev.value.length + ' / ' + (_STARTRACK_CONFIG.maxReviewLength || 10000);
            if (revDraftEl) revDraftEl.hidden = true;
            _revShowEditor();
        });
        // After a save the draft has done its job.
        function _draftDone(id) {
            if (_draftT) { clearTimeout(_draftT); _draftT = null; }
            _draftClear(id);
            if (revDraftEl) revDraftEl.hidden = true;
        }

        // ---- likes on reviews in the list ----
        if (listEl) listEl.addEventListener('click', function (e) {
            var btn = e.target && e.target.closest ? e.target.closest('.ir-like') : null;
            if (!btn || !listEl.contains(btn)) return;
            e.preventDefault(); e.stopPropagation();
            var id = _curId, author = btn.getAttribute('data-author');
            if (!id || !author || btn.disabled) return;
            var on = !btn.classList.contains('ir-on');
            var nEl = btn.parentNode.querySelector('.ir-like-n');
            var paint = function (liked, n) {
                btn.classList.toggle('ir-on', liked);
                btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
                btn.querySelector('.ir-like-heart').textContent = liked ? '\u2665' : '\u2661';
                btn.querySelector('.ir-like-t').textContent = liked ? tr('review.liked', null, 'Liked') : tr('review.like', null, 'Like');
                if (nEl && n != null) nEl.textContent = _likeLabel(n);
            };
            var before = btn.classList.contains('ir-on');
            var beforeN = parseInt(btn.getAttribute('data-n') || '', 10);
            paint(on, null);   // feels instant; the server's answer settles the count
            btn.disabled = true;
            apiReviewLike(id, author, on).then(function (res) {
                btn.disabled = false;
                if (res && typeof res.likeCount === 'number') { paint(!!res.likedByMe, res.likeCount); btn.setAttribute('data-n', res.likeCount); }
                else paint(before, isNaN(beforeN) ? null : beforeN);
            });
        });

        el.querySelectorAll('.ir-sl, .ir-sr').forEach(function (zone) {
            var v = parseFloat(zone.dataset.v);
            zone.addEventListener('mouseenter', function () { setStarDisplay(v); });
            zone.addEventListener('mouseleave', function () { setStarDisplay(_pendingStars); });
            zone.addEventListener('click', function (e) {
                e.stopPropagation();
                _pendingStars = v;
                setStarDisplay(v);
                yc.textContent = _selectedCaption(v);
                submit.classList.add('ir-ready');
            });
        });

        // [v1.6.4] (#8, locksoft) TV D-pad rating: each whole star is focusable, so the
        // remote can move across them (display fills as focus lands) and OK/Enter picks
        // that many stars. Fixes "there's no way to select the stars" on webOS \u2014 the
        // half-star zones above are mouse/touch-only and unreachable by a D-pad.
        el.querySelectorAll('.ir-sw').forEach(function (sw) {
            var full = parseFloat(sw.dataset.i);
            sw.addEventListener('focus', function () { setStarDisplay(full); });
            sw.addEventListener('blur',  function () { setStarDisplay(_pendingStars); });
            sw.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault(); e.stopPropagation();
                    _pendingStars = full;
                    setStarDisplay(full);
                    yc.textContent = _selectedCaption(full);
                    submit.classList.add('ir-ready');
                }
            });
        });

        submit.addEventListener('click', function () {
            var id = _curId; if (!id || !_pendingStars) return;
            submit.disabled = true;
            var spoilEl = el.querySelector('.ir-rev-spoil-cb');
            apiPost(id, _pendingStars, rev ? rev.value.trim() || null : null, !!(spoilEl && spoilEl.checked)).then(function (ok) {
                submit.disabled = false;
                if (ok) _draftDone(id);
                flash.textContent = ok ? '\u2713 Saved!' : '\u2717 Failed to save';
                flash.style.color = ok ? '#52b54b' : '#ff6060';
                flash.classList.add('ir-show');
                setTimeout(function () { flash.classList.remove('ir-show'); }, ok ? 1800 : 2500);
                if (ok) apiGet(id).then(function (d) { if (d) render(d); });
            });
        });

        var rbArmed = null;                       // timer while it is asking
        var rbLabel = rb.querySelector('.ir-rb-label');
        function rbDisarm() {
            if (rbArmed) { clearTimeout(rbArmed); rbArmed = null; }
            rb.classList.remove('ir-rb-armed');
            // Write the LABEL, not the button: the glyph lives outside it, and
            // the scrubber only translates a text node whose whole trimmed
            // value is a known English string.
            if (rbLabel) rbLabel.textContent = tr('ui.panel.remove', null, 'Remove');
        }
        _rbDisarmHook = rbDisarm;
        rb.addEventListener('click', function () {
            var id = _curId; if (!id) return;

            // First click arms, second confirms. [#29] It used to delete the
            // rating AND its review outright, so a stray click lost work with
            // nothing to undo it.
            if (!rbArmed) {
                rb.classList.add('ir-rb-armed');
                if (rbLabel) rbLabel.textContent = tr('ui.panel.remove_confirm', null, 'Click again to remove');
                rbArmed = setTimeout(rbDisarm, 4000);
                return;
            }

            rbDisarm();
            apiDel(id).then(function (ok) {
                if (!ok) return;
                _pendingStars = 0; setStarDisplay(0);
                if (rev) rev.value = '';
                _draftDone(id);
                apiGet(id).then(function (d) { if (d) render(d); });
            });
        });

        // ── Action buttons: like, watchlist, favorite ───────────────────
        function toggleAct(btn, apiOn, apiOff) {
            var id = _curId; if (!id) return;
            var isOn = btn.classList.contains('ir-on');
            var fn = isOn ? apiOff : apiOn;
            fn(id).then(function (ok) {
                if (ok) btn.classList.toggle('ir-on', !isOn);
            });
        }

        if (actLike) actLike.addEventListener('click', function (e) {
            e.stopPropagation();
            toggleAct(actLike, apiLikeAdd, apiLikeRemove);
        });
        if (actWatch) actWatch.addEventListener('click', function (e) {
            e.stopPropagation();
            toggleAct(actWatch, apiWatchlistAdd, apiWatchlistRemove);
        });
        if (actFav) actFav.addEventListener('click', function (e) {
            e.stopPropagation();
            var id = _curId; if (!id) return;
            // Favorites are a max-4 list, not a free toggle. Fetch current
            // list, add or remove, push back.
            apiMyFavorites().then(function (favs) {
                favs = favs || [];
                var idx = favs.indexOf(id);
                if (idx >= 0) {
                    favs.splice(idx, 1);
                    apiSetFavorites(favs).then(function (ok) {
                        if (ok) actFav.classList.remove('ir-on');
                    });
                } else {
                    if (favs.length >= 4) {
                        if (!window.confirm('You already have 4 favorites. Replace the oldest one with this film?')) return;
                        favs.shift();
                    }
                    favs.push(id);
                    apiSetFavorites(favs).then(function (ok) {
                        if (ok) actFav.classList.add('ir-on');
                    });
                }
            });
        });

        // "View all →" button in recent panel
        var recOpenBtn = el.querySelector('.ir-rec-open-btn');
        if (recOpenBtn) recOpenBtn.addEventListener('click', function (e) { e.stopPropagation(); openMyRatings(); });
        el.querySelectorAll('.ir-myr-open-btn').forEach(function (b) {
            b.addEventListener('click', function (e) { e.stopPropagation(); openMyRatings(); });
        });

        // ── Letterboxd sync view ────────────────────────────────────────
        var lbView    = el.querySelector('.ir-lb-view');
        var itemView  = el.querySelector('.ir-item-view');
        var recentView= el.querySelector('.ir-recent-panel');
        var lbBack    = el.querySelector('.ir-lb-back');
        var lbUser    = el.querySelector('.ir-lb-user');
        var lbAuto    = el.querySelector('.ir-lb-auto');
        var lbSave    = el.querySelector('.ir-lb-save');
        var lbSync    = el.querySelector('.ir-lb-sync');
        var lbFile    = el.querySelector('.ir-lb-file');
        var lbStatus  = el.querySelector('.ir-lb-status');
        var lbOpenBtns = el.querySelectorAll('.ir-lb-open-btn');

        // ---- write-back controls (v1.6.5) ----
        var lbCsv      = el.querySelector('.ir-lb-csv');
        var lbPushOn   = el.querySelector('.ir-lb-push-on');
        var lbPushBox  = el.querySelector('.ir-lb-push');
        var lbPw       = el.querySelector('.ir-lb-pw');
        var lbPRatings = el.querySelector('.ir-lb-p-ratings');
        var lbPWatched = el.querySelector('.ir-lb-p-watched');
        var lbPLiked   = el.querySelector('.ir-lb-p-liked');
        var lbPDiary   = el.querySelector('.ir-lb-p-diary');
        var lbPWl      = el.querySelector('.ir-lb-p-watchlist');
        var lbOw       = el.querySelector('.ir-lb-overwrite');
        var lbCookies  = el.querySelector('.ir-lb-cookies');
        var lbUa       = el.querySelector('.ir-lb-ua');
        var lbVerify   = el.querySelector('.ir-lb-verify');
        var lbPushSave = el.querySelector('.ir-lb-push-save');
        var lbPushNow  = el.querySelector('.ir-lb-push-now');
        var lbPushStat = el.querySelector('.ir-lb-push-status');

        function showLbStatus(text, kind) {
            if (!lbStatus) return;
            lbStatus.textContent = text;
            lbStatus.classList.remove('ir-lb-ok', 'ir-lb-err');
            if (kind === 'ok')  lbStatus.classList.add('ir-lb-ok');
            if (kind === 'err') lbStatus.classList.add('ir-lb-err');
        }

        function showPushStatus(text, kind) {
            if (!lbPushStat) return;
            lbPushStat.textContent = text;
            lbPushStat.style.color = kind === 'ok'  ? '#52b54b'
                                   : kind === 'err' ? '#ff8080'
                                   : 'rgba(255,255,255,.6)';
        }

        // Direction is derived rather than exposed as a 4-way picker: import is
        // driven by the auto-sync checkbox above, push by the checkbox here.
        // Two plain toggles map onto the four directions without asking anyone
        // to reason about "ExportOnly vs TwoWay".
        function currentDirection() {
            var importing = !!(lbAuto && lbAuto.checked);
            var pushing   = !!(lbPushOn && lbPushOn.checked);
            if (importing && pushing) return 3;   // TwoWay
            if (pushing)              return 2;   // ExportOnly
            if (importing)            return 1;   // ImportOnly
            return 1;                             // default stays import-only
        }

        function loadPushAccount() {
            apiLbGetAccount().then(function (a) {
                // A failed fetch used to fall through to a panel full of unticked
                // boxes, which reads as "my settings were wiped". They were not: the
                // server was busy or restarting and this one request did not get
                // through. Say that, instead of presenting blanks as the truth.
                if (!a) { showLbStatus(tr('lb.load_failed', null, 'Could not load your Letterboxd settings just now (server busy?). Reload the page to try again.'), 'err'); return; }
                if (lbPushOn)   lbPushOn.checked   = (a.direction === 2 || a.direction === 3);
                if (lbPushBox)  lbPushBox.style.display = lbPushOn && lbPushOn.checked ? '' : 'none';
                if (lbPRatings) lbPRatings.checked = !!a.pushRatings;
                if (lbPWatched) lbPWatched.checked = !!a.pushWatched;
                if (lbPLiked)   lbPLiked.checked   = !!a.pushLiked;
                if (lbPDiary)   lbPDiary.checked   = !!a.pushDiary;
                if (lbPWl)      lbPWl.checked      = !!a.pushWatchlist;
                if (lbOw)       lbOw.checked       = !!a.overwriteRatings;
                if (lbUa)       lbUa.value         = a.userAgent || '';
                if (lbPw)       lbPw.placeholder   = a.hasPassword
                    ? tr('lb.pw_saved', null, 'Saved - leave blank to keep')
                    : '';
                if (lbCookies)  lbCookies.placeholder = a.hasRawCookies
                    ? tr('lb.cookies_saved', null, 'Saved - leave blank to keep')
                    : 'cf_clearance=...; letterboxd.signed.in=...';

                if (a.lastPushError) showPushStatus('\u2717 ' + a.lastPushError, 'err');
                else if (a.lastPushedAt) showPushStatus(
                    tr('lb.last_pushed', null, 'Last pushed') + ' ' + timeAgo(a.lastPushedAt) +
                    (a.lastPushedCount ? ' \u2014 ' + a.lastPushedCount : ''), '');
                _lbApplySolverState(lbStatus && lbStatus.closest ? lbStatus.closest('.ir-lb, .ir-panel, #ir-widget') : null, a);
                var lbNote = _lbFeedsChallengedNote(a);
                if (lbNote && lbStatus) { lbStatus.textContent = '⚠ ' + lbNote; lbStatus.className = 'ir-lb-status'; }
            });
        }

        // Only the fields the user actually typed are sent. A blank password
        // means "keep the stored one" so saving other settings never requires
        // the browser to hold the secret again.
        function pushPayload() {
            var body = {
                direction:   currentDirection(),
                pushRatings: !!(lbPRatings && lbPRatings.checked),
                pushWatched: !!(lbPWatched && lbPWatched.checked),
                pushLiked:   !!(lbPLiked   && lbPLiked.checked),
                pushDiary:     !!(lbPDiary && lbPDiary.checked),
                pushWatchlist:    !!(lbPWl && lbPWl.checked),
                overwriteRatings: !!(lbOw && lbOw.checked),
                pushReviews: false
            };
            if (lbPw && lbPw.value)           body.password   = lbPw.value;
            if (lbCookies && lbCookies.value) body.rawCookies = lbCookies.value;
            if (lbUa)                         body.userAgent  = lbUa.value || null;
            return body;
        }

        if (lbPushOn) lbPushOn.addEventListener('change', function () {
            if (lbPushBox) lbPushBox.style.display = lbPushOn.checked ? '' : 'none';
        });

        if (lbCsv) lbCsv.addEventListener('click', function () {
            var auth = getAuth(); if (!auth) return;
            showPushStatus(tr('lb.building_csv', null, 'Building CSV\u2026'), '');
            fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/ExportCsv', { headers: { Authorization: auth } })
                .then(function (r) { return r.ok ? r.blob() : null; })
                .then(function (b) {
                    if (!b) { showPushStatus('\u2717 ' + tr('lb.csv_failed', null, 'Could not build the CSV.'), 'err'); return; }
                    var url = URL.createObjectURL(b);
                    var a = document.createElement('a');
                    a.href = url; a.download = 'startrack-letterboxd.csv';
                    document.body.appendChild(a); a.click();
                    document.body.removeChild(a);
                    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
                    showPushStatus('\u2713 ' + tr('lb.csv_ready', null, 'Downloaded - upload it at letterboxd.com/import'), 'ok');
                })
                .catch(function () { showPushStatus('\u2717 ' + tr('lb.csv_failed', null, 'Could not build the CSV.'), 'err'); });
        });

        if (lbVerify) lbVerify.addEventListener('click', function () {
            lbVerify.disabled = true;
            showPushStatus(tr('lb.verifying', null, 'Checking sign-in\u2026'), '');
            apiLbVerify({
                username:   lbUser ? lbUser.value.trim() : '',
                password:   lbPw ? lbPw.value : '',
                rawCookies: lbCookies ? lbCookies.value : '',
                userAgent:  lbUa ? lbUa.value : ''
            }).then(function (r) {
                if (!r)      showPushStatus('\u2717 ' + tr('lb.verify_failed', null, 'Could not reach Letterboxd.'), 'err');
                else if (r.ok) showPushStatus('\u2713 ' + tr('lb.verify_ok', null, 'Signed in successfully.'), 'ok');
                else         showPushStatus('\u2717 ' + (r.message || r.status), 'err');
            }).finally(function () { lbVerify.disabled = false; });
        });

        if (lbPushSave) lbPushSave.addEventListener('click', function () {
            lbPushSave.disabled = true;
            showPushStatus(tr('lb.saving', null, 'Saving\u2026'), '');
            apiLbSaveAccount(pushPayload()).then(function (r) {
                if (r.ok) {
                    showPushStatus('\u2713 ' + tr('lb.saved', null, 'Saved'), 'ok');
                    if (lbPw) lbPw.value = '';         // never keep the secret in the DOM
                    if (lbCookies) lbCookies.value = '';
                    loadPushAccount();
                } else {
                    showPushStatus('\u2717 ' + (r.message || tr('lb.save_failed', null, 'Could not save.')), 'err');
                }
            }).finally(function () { lbPushSave.disabled = false; });
        });

        if (lbPushNow) lbPushNow.addEventListener('click', function () {
            lbPushNow.disabled = true;
            showPushStatus(tr('lb.pushing', null, 'Pushing to Letterboxd\u2026'), '');
            apiLbPushNow().then(function (r) {
                if (!r) { showPushStatus('\u2717 ' + tr('lb.push_failed', null, 'Push failed.'), 'err'); return; }
                if (r.error) { showPushStatus('\u2717 ' + r.error, 'err'); return; }
                var parts = [];
                if (r.rated)        parts.push(r.rated + ' ' + tr('lb.n_rated', null, 'rated'));
                if (r.watched)      parts.push(r.watched + ' ' + tr('lb.n_watched', null, 'watched'));
                if (r.diaryEntries) parts.push(r.diaryEntries + ' ' + tr('lb.n_diary', null, 'diary'));
                if (r.unmatched)    parts.push(r.unmatched + ' ' + tr('lb.n_unmatched', null, 'not on Letterboxd'));
                var msg = parts.length ? parts.join(', ') : tr('lb.nothing_to_push', null, 'Nothing new to push');
                // A capped run is normal, not a failure — say so, or it reads
                // as though the push silently gave up partway through.
                if (r.remaining) msg += ' \u2014 ' + r.remaining + ' ' +
                    tr('lb.n_remaining', null, 'left, continuing automatically');
                showPushStatus('\u2713 ' + msg, 'ok');
            }).finally(function () { lbPushNow.disabled = false; });
        });

        // Use _curId as the source of truth for "which view should we go
        // back to". Capturing prevView at openLbView() time was fragile
        // because the panel could close mid-state and lose the flag.
        function openLbView() {
            itemView.style.display   = 'none';
            recentView.style.display = 'none';
            lbView.style.display     = '';
            showLbStatus('', '');
            // Load current settings into the form
            apiLbGetSettings().then(function (s) {
                if (!s) { showLbStatus(tr('lb.load_failed', null, 'Could not load your Letterboxd settings just now (server busy?). Reload the page to try again.'), 'err'); return; }
                if (lbUser) lbUser.value = s.username || '';
                if (lbAuto) lbAuto.checked = !!s.enableAutoSync;
                if (s.lastSyncedAt) {
                    showLbStatus(tr('lb.last_synced', null, 'Last synced') + ' ' + timeAgo(s.lastSyncedAt) +
                        (s.lastImportedCount ? ' \u2014 ' + s.lastImportedCount + ' ' + tr('lb.n_imported', null, 'imported') : ''), '');
                }
            });
            loadPushAccount();
        }

        function closeLbView() {
            lbView.style.display = 'none';
            if (_curId) {
                itemView.style.display   = '';
                recentView.style.display = 'none';
            } else {
                itemView.style.display   = 'none';
                recentView.style.display = '';
            }
        }

        // Both the item view and the recent view have their own "⚙ Letterboxd sync"
        // footer button. Wire them all to openLbView.
        lbOpenBtns.forEach(function (btn) {
            btn.addEventListener('click', function (e) { e.stopPropagation(); openLbView(); });
        });
        if (lbBack) lbBack.addEventListener('click', function (e) { e.stopPropagation(); closeLbView(); });

        // Stop clicks inside the form from bubbling and closing the whole panel
        lbView && lbView.addEventListener('click', function (e) { e.stopPropagation(); });

        if (lbSave) {
            lbSave.addEventListener('click', function (e) {
                e.stopPropagation();
                var u = (lbUser.value || '').trim();
                var auto = !!lbAuto.checked;
                if (auto && !u) { showLbStatus('Enter your Letterboxd username first.', 'err'); return; }
                lbSave.disabled = true;
                apiLbSaveSettings(u, auto).then(function (ok) {
                    lbSave.disabled = false;
                    showLbStatus(ok ? 'Saved.' : 'Save failed.', ok ? 'ok' : 'err');
                });
            });
        }

        function smallLbResultMsg(r) {
            var parts = ['Imported ' + (r.imported || 0)];
            if (r.updated)         parts.push('updated ' + r.updated);
            if (r.pendingResolved) parts.push('applied ' + r.pendingResolved + ' now in library');
            if (r.unmatched)       parts.push(r.unmatched + ' not in library');
            var lib = r.libraryMovieCount != null
                ? ' · lib: ' + r.libraryMovieCount
                : '';
            return parts.join(', ') + '.' + lib;
        }

        if (lbSync) {
            var lbFull = el.querySelector('.ir-lb-fullsync');
            if (lbFull) lbFull.addEventListener('click', function () { runLbFullSync(lbFull, showLbStatus); });
            lbSync.addEventListener('click', function (e) {
                e.stopPropagation();
                if (!(lbUser.value || '').trim()) {
                    showLbStatus('Save a Letterboxd username first.', 'err'); return;
                }
                lbSync.disabled = true;
                showLbStatus('Syncing from Letterboxd\u2026', '');
                apiLbSyncNow().then(function (r) {
                    lbSync.disabled = false;
                    if (!r) { showLbStatus('Sync failed.', 'err'); return; }
                    if (r.error) { showLbStatus(r.error, 'err'); return; }
                    var total = (r.imported || 0) + (r.updated || 0) + (r.pendingResolved || 0);
                    var msg = total > 0 ? smallLbResultMsg(r) : 'Nothing new on Letterboxd right now.';
                    showLbStatus(msg, 'ok');
                });
            });
        }

        if (lbFile) {
            lbFile.addEventListener('change', function (e) {
                e.stopPropagation();
                var file = lbFile.files && lbFile.files[0];
                if (!file) return;
                if (file.size > 5 * 1024 * 1024) {
                    showLbStatus('File is too large (max 5 MB).', 'err');
                    lbFile.value = '';
                    return;
                }
                showLbStatus('Importing ' + file.name + '\u2026', '');
                var reader = new FileReader();
                reader.onload = function () {
                    apiLbImportBytes(reader.result, file.name).then(function (r) {
                        lbFile.value = '';
                        if (!r) { showLbStatus('Import failed.', 'err'); return; }
                        if (r.error) { showLbStatus(r.error, 'err'); return; }
                        var msg = 'Imported ' + (r.imported || 0) + ' new, ' +
                                  'updated ' + (r.updated || 0) + '. ' +
                                  (r.unmatched || 0) + ' not in library, ' +
                                  (r.ambiguous || 0) + ' ambiguous.';
                        showLbStatus(msg, 'ok');
                    });
                };
                reader.onerror = function () { showLbStatus('Could not read file.', 'err'); };
                // Read as ArrayBuffer so both ZIP and CSV work — the server
                // auto-detects the format from the bytes.
                reader.readAsArrayBuffer(file);
            });
        }
    }

    // ── Letterboxd API helpers ────────────────────────────────────────────

    function apiLbGetSettings() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/Settings', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    function apiLbSaveSettings(username, enableAutoSync) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/Settings', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: username, enableAutoSync: enableAutoSync })
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiLbFullSync() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/FullSync', { method: 'POST', headers: { Authorization: auth } })
            .then(function (r) { return r.status === 409 ? 'running' : (r.ok ? 'started' : null); }).catch(function () { return null; });
    }
    function apiLbFullSyncStatus() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/FullSyncStatus', { headers: { Authorization: auth }, cache: 'no-store' })
            .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    }

    // "Sync everything": kick off the full profile import and narrate it until
    // it finishes. The server does the work in the background — a big profile
    // is dozens of pages behind Cloudflare, one to two minutes — so the button
    // disables, the status line follows the phases, and the final line is the
    // same import report a ZIP upload gives.
    function runLbFullSync(btn, status) {
        if (btn) btn.disabled = true;
        status(tr('lb.full_starting', null, 'Reading your whole Letterboxd profile\u2026'), '');
        apiLbFullSync().then(function (started) {
            if (!started) { status(tr('lb.full_failed_start', null, 'Could not start the full sync. Is a Letterboxd username saved?'), 'err'); if (btn) btn.disabled = false; return; }
            var ticks = 0;
            var poll = function () {
                apiLbFullSyncStatus().then(function (p) {
                    if (!p) { if (++ticks < 200) return setTimeout(poll, 2000); }
                    if (p && p.running) {
                        var phase = tr('lb.full_phase_' + String(p.phase || '').replace(/[^a-z0-9]+/g, '_'), null, p.phase || '');
                        var pages = p.pagesTotal ? ' \u2014 ' + tr('lb.full_pages', { done: p.pagesDone, total: p.pagesTotal }, 'page {done} of {total}') : '';
                        status(tr('lb.full_running', { phase: phase }, 'Syncing: {phase}') + pages, '');
                        if (++ticks < 600) return setTimeout(poll, 2000);
                    }
                    if (btn) btn.disabled = false;
                    if (!p || p.error || (p.result && p.result.error)) {
                        status('\u2717 ' + ((p && (p.error || (p.result && p.result.error))) || tr('lb.full_failed', null, 'Full sync failed.')), 'err');
                        return;
                    }
                    var r = p.result || {};
                    status('\u2713 ' + tr('lb.full_done', {
                        ratings: p.ratingsFound || 0, diary: p.diaryFound || 0, imported: r.imported || 0, updated: r.updated || 0,
                        unmatched: r.unmatched || 0, watchlist: r.watchlistAdded || 0, likes: r.likesAdded || 0
                    }, '{ratings} ratings and {diary} diary entries on Letterboxd \u2014 {imported} imported, {updated} updated, {unmatched} not in library; watchlist +{watchlist}, likes +{likes}') +
                        (p.warning ? ' \u26a0 ' + p.warning : ''), p.warning ? 'warn' : 'ok');
                    try { if (typeof loadOverlayView === 'function' && _overlay && _overlay.style.display !== 'none') loadOverlayView(); } catch (e) {}
                });
            };
            setTimeout(poll, 1500);
        });
    }

    function apiLbSyncNow() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/SyncNow', {
            method: 'POST',
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    // ---- Write-back (v1.6.5) --------------------------------------------
    // The password is only ever sent upward. GET Account returns hasPassword,
    // never the secret, so the browser never holds it after the save.

    function apiLbGetAccount() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/Account', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    function apiLbSaveAccount(body) {
        var auth = getAuth(); if (!auth) return Promise.resolve({ ok: false });
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/Account', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(function (r) {
            if (r.ok) return { ok: true };
            return r.text().then(function (t) { return { ok: false, message: t }; });
        }).catch(function () { return { ok: false }; });
    }

    function apiLbVerify(body) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/VerifyLogin', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiLbPushNow() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/PushNow', {
            method: 'POST', headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    // ---- Serializd (v1.7.0) ---------------------------------------------
    // Same shape as the Letterboxd helpers above: the password only ever
    // travels upward, and GET Account answers hasPassword rather than the
    // secret.

    function apiSzdGetAccount() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Serializd/Account', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    function apiSzdSaveAccount(body) {
        var auth = getAuth(); if (!auth) return Promise.resolve({ ok: false });
        return fetch(_ST_BASE + '/Plugins/StarTrack/Serializd/Account', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(function (r) {
            if (r.ok) return { ok: true };
            return r.text().then(function (t) { return { ok: false, message: t }; });
        }).catch(function () { return { ok: false }; });
    }

    function apiSzdVerify(body) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Serializd/VerifyLogin', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiSzdSyncNow() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Serializd/SyncNow', {
            method: 'POST', headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiSzdPushNow() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Serializd/PushNow', {
            method: 'POST', headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiLbDiagnose() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/Diagnose', {
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiLbCleanup() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/Cleanup', {
            method: 'POST',
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    // ── External Sync API helpers ─────────────────────────────────────────

    function apiEsGetStatus() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/Status', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    function apiEsStartAuth(provider) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/' + encodeURIComponent(provider) + '/StartAuth', {
            method: 'POST',
            headers: { Authorization: auth }
        }).then(function (r) {
            // Return the JSON body for both success (200) and client-error (400) so the
            // caller can surface the server's "error" message to the user.
            return r.json().catch(function () { return null; });
        }).catch(function () { return null; });
    }

    function apiEsPollAuth(provider) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/' + encodeURIComponent(provider) + '/PollAuth', {
            method: 'POST',
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiEsYamtrackConnect(baseUrl, apiToken) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/Yamtrack/Connect', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ baseUrl: baseUrl, apiToken: apiToken })
        }).then(function (r) { return r.ok; })
          .catch(function () { return false; });
    }

    function apiEsSetDirection(provider, direction) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/' + encodeURIComponent(provider) + '/SetDirection', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ direction: direction })
        }).then(function (r) { return r.ok; })
          .catch(function () { return false; });
    }

    function apiEsSync(provider) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/' + encodeURIComponent(provider) + '/Sync', {
            method: 'POST',
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiEsBackfill(provider) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        // Parse the body even on non-2xx so the caller can surface the error message.
        return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/' + encodeURIComponent(provider) + '/BackfillWatched', {
            method: 'POST',
            headers: { Authorization: auth }
        }).then(function (r) { return r.json().catch(function () { return null; }); })
          .catch(function () { return null; });
    }

    function apiEsDisconnect(provider) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/ExternalSync/' + encodeURIComponent(provider) + '/Disconnect', {
            method: 'POST',
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok; })
          .catch(function () { return false; });
    }

    // ── Interactions API (watchlist / likes / favorites / recommendations) ─

    function apiInteractionStatus(itemId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Interactions/' + encodeURIComponent(itemId), {
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiWatchlistAdd(itemId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Watchlist/' + encodeURIComponent(itemId), {
            method: 'POST', headers: { Authorization: auth }
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiWatchlistRemove(itemId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Watchlist/' + encodeURIComponent(itemId), {
            method: 'DELETE', headers: { Authorization: auth }
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiLikeAdd(itemId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Likes/' + encodeURIComponent(itemId), {
            method: 'POST', headers: { Authorization: auth }
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiLikeRemove(itemId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Likes/' + encodeURIComponent(itemId), {
            method: 'DELETE', headers: { Authorization: auth }
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiMyWatchlist() {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/MyWatchlist', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiEveryonesWatchlist() {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/EveryonesWatchlist', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiMyLikes() {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/MyLikes', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiMyFavorites() {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/MyFavorites', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiSetFavorites(itemIds) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/MyFavorites', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ itemIds: itemIds })
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiRecommendations(limit) {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Recommendations?limit=' + (limit || 60), {
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : []; })
          .catch(function () { return []; });
    }

    function apiMyDiary() {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/MyDiary', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiListMembers() {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Members', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiMemberProfile(userId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Members/' + encodeURIComponent(userId) + '/Profile', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    function apiMemberStats(userId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Members/' + encodeURIComponent(userId) + '/Stats', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    function apiMemberReviews(userId) {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Members/' + encodeURIComponent(userId) + '/Reviews', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiActivityFeed(limit) {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Activity?limit=' + (limit || 100) + '&scope=' + (_activityScope || 'following'), { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiCompare(aId, bId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Compare?a=' + encodeURIComponent(aId) + '&b=' + encodeURIComponent(bId), { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    function apiFollow(userId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Members/' + encodeURIComponent(userId) + '/Follow', {
            method: 'POST', headers: { Authorization: auth }
        }).catch(function () { return null; });
    }

    function apiUnfollow(userId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Members/' + encodeURIComponent(userId) + '/Unfollow', {
            method: 'POST', headers: { Authorization: auth }
        }).catch(function () { return null; });
    }

    // tab is 'followers' or 'following'.
    function apiFollowList(userId, tab) {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        var path = tab === 'followers' ? 'Followers' : 'Following';
        return fetch(_ST_BASE + '/Plugins/StarTrack/Members/' + encodeURIComponent(userId) + '/' + path, { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiGetPrivacy() {
        var auth = getAuth(); if (!auth) return Promise.resolve({ hideFromMembers: false, hideFollowerCount: false });
        return fetch(_ST_BASE + '/Plugins/StarTrack/MyPrivacy', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : { hideFromMembers: false, hideFollowerCount: false }; })
            .catch(function () { return { hideFromMembers: false, hideFollowerCount: false }; });
    }

    function apiSetPrivacy(hideFromMembers, hideFollowerCount, hideFollowing, hideStats, hideActivity) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/MyPrivacy', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                hideFromMembers: !!hideFromMembers,
                hideFollowerCount: !!hideFollowerCount,
                hideFollowing: !!hideFollowing,
                hideStats: !!hideStats,
                hideActivity: !!hideActivity
            })
        }).catch(function () { return null; });
    }

    function apiRecent(limit) {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Recent?limit=' + (limit || 100), {
            headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : []; })
          .catch(function () { return []; });
    }

    function apiScrapeFavorites() {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/ScrapeFavorites', {
            method: 'POST', headers: { Authorization: auth }
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    // Lists API
    function apiGetLists() {
        var auth = getAuth(); if (!auth) return Promise.resolve([]);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Lists', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : []; })
            .catch(function () { return []; });
    }

    function apiCreateList(name, description, collaborative) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Lists', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name, description: description, collaborative: collaborative })
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    function apiDeleteList(listId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Lists/' + encodeURIComponent(listId), {
            method: 'DELETE', headers: { Authorization: auth }
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiAddToList(listId, itemId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Lists/' + encodeURIComponent(listId) + '/Items', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ itemId: itemId })
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiRemoveFromList(listId, itemId) {
        var auth = getAuth(); if (!auth) return Promise.resolve(false);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Lists/' + encodeURIComponent(listId) + '/Items/' + encodeURIComponent(itemId), {
            method: 'DELETE', headers: { Authorization: auth }
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }

    function apiLbImportCsv(csvText) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/Import', {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'text/csv' },
            body: csvText
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    // Uploads raw bytes (ZIP or CSV) — the server detects the format by
    // magic bytes and extracts ratings.csv from the ZIP if needed. Used
    // for the Letterboxd export ZIP which users drop in directly without
    // needing to unzip it first.
    function apiLbImportBytes(bytes, filename) {
        var auth = getAuth(); if (!auth) return Promise.resolve(null);
        var looksZip = /\.zip$/i.test(filename || '');
        return fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/Import', {
            method: 'POST',
            headers: {
                Authorization: auth,
                'Content-Type': looksZip ? 'application/zip' : 'text/csv'
            },
            body: bytes
        }).then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
    }

    // ── Show / hide ───────────────────────────────────────────────────────

    // Set by the panel wiring; called whenever the panel changes film so a
    // half-confirmed Remove never carries over to the next one. [#29]
    var _rbDisarmHook = null;

    var _curId = null;

    function showItem(itemId) {
        var el = ensureEl();
        el.querySelector('.ir-item-view').style.display = '';
        el.querySelector('.ir-recent-panel').style.display = 'none';
        var lbEl = el.querySelector('.ir-lb-view'); if (lbEl) lbEl.style.display = 'none';

        // Load interaction state so the heart/watchlist/fav buttons reflect
        // the real stored state when the panel opens for this item.
        apiInteractionStatus(itemId).then(function (s) {
            if (!s || _curId !== itemId) return;
            var aLike  = el.querySelector('.ir-act-like');
            var aWatch = el.querySelector('.ir-act-watch');
            var aFav   = el.querySelector('.ir-act-fav');
            if (aLike)  aLike .classList.toggle('ir-on', !!s.liked);
            if (aWatch) aWatch.classList.toggle('ir-on', !!s.watchlisted);
            if (aFav)   aFav  .classList.toggle('ir-on', !!s.favorite);
        });

        var lbl = el.querySelector('.ir-label');
        if (lbl) { lbl.textContent = 'Rate'; lbl.style.color = ''; }

        if (_curId !== itemId) {
            _curId = itemId; _pendingStars = 0;
            try { if (_rbDisarmHook) _rbDisarmHook(); } catch (e) {}
            var panel = el.querySelector('.ir-panel'); if (panel) panel.classList.remove('ir-open');
            var tbEl = el.querySelector('.ir-tb'); if (tbEl) tbEl.textContent = 'Show all ratings \u25be';
            var listEl = el.querySelector('.ir-list'); if (listEl) listEl.style.display = 'none';
            var revEl = el.querySelector('.ir-rev'); if (revEl) revEl.value = '';
            var spoilEl0 = el.querySelector('.ir-rev-spoil-cb'); if (spoilEl0) spoilEl0.checked = false;
            if (typeof _revShowEditor === 'function') _revShowEditor();
            if (typeof _revExitFull === 'function') _revExitFull();
            apiGet(itemId).then(function (d) { render(d || { totalRatings: 0, averageRating: 0, userRatings: [] }); });
        }
        el.classList.add('ir-on');
    }

    function showRecent() {
        var el = ensureEl();
        el.querySelector('.ir-item-view').style.display = 'none';
        el.querySelector('.ir-recent-panel').style.display = '';
        var lbEl = el.querySelector('.ir-lb-view'); if (lbEl) lbEl.style.display = 'none';

        var icon = el.querySelector('.ir-star-icon'), avgTxt = el.querySelector('.ir-avg-text'), lbl = el.querySelector('.ir-label');
        if (icon) icon.textContent = '\u2605';
        if (avgTxt) avgTxt.style.display = 'none';
        if (lbl) { lbl.textContent = 'Recent'; lbl.style.color = 'rgba(244,196,48,.8)'; lbl.style.display = ''; }

        _curId = null;
        el.classList.add('ir-on');

        // Community mode: show every user's recent ratings server-wide.
        // Per-user mode (default): only the current user's own ratings.
        var recTitleEl = el.querySelector('.ir-rec-title span');
        if (_STARTRACK_CONFIG.communityRecentMode) {
            if (recTitleEl) recTitleEl.textContent = tr('widget.community_recent_ratings', null, 'Community recent ratings');
            apiRecent(15).then(function (items) { renderRecent(items || [], true); });
        } else {
            if (recTitleEl) recTitleEl.textContent = tr('widget.your_recent_ratings', null, 'Your recent ratings');
            apiMyRatings(15).then(function (items) { renderRecent(items || [], false); });
        }
    }

    function hide() {
        if (_el) {
            _el.classList.remove('ir-on');
            var p = _el.querySelector('.ir-panel'); if (p) p.classList.remove('ir-open');
        }
        _curId = null;
        // Drop the re-placement state too, or the reconciler would rebuild a
        // badge for the item we just navigated away from.
        _lastBadgeData = null; _lastBadgeItemId = null; _badgeRetryCount = 0;
        var b = document.getElementById('ir-page-badge'); if (b) b.remove();
    }

    // ── Navigation ────────────────────────────────────────────────────────

    // [#21, Fubar121] Jellyfin 10.11.11 leaves #videoOsdPage in the DOM after
    // playback ends, carrying class "hide" with display:none and zero client
    // rects. Treating mere EXISTENCE as "playing" meant the active->inactive
    // transition never fired, so the post-playback popup never appeared.
    // Every DOM signal now has to be genuinely visible to count.
    function _isVisible(node) {
        if (!node) return false;
        if (node.classList && node.classList.contains('hide')) return false;
        if (node.offsetParent === null) return false;
        var r = node.getClientRects();
        return !!(r && r.length);
    }

    function isVideoPlayerPage() {
        var hash = window.location.hash;
        if (/videoosd|nowplaying|\/video\b/i.test(hash)) return true;
        if (_isVisible(document.getElementById('videoOsdPage'))) return true;
        var osd = document.querySelector('.videoOsdPage, .videoOsd, .htmlVideoPlayerContainer');
        if (_isVisible(osd)) return true;
        // Heuristic: a playing <video> element exists and has a src
        var vid = document.querySelector('video');
        if (vid && vid.readyState >= 2 && !vid.paused) return true;
        return false;
    }

    // Hide the rating pill on admin dashboard, server settings, and
    // per-user preferences pages. Users never need to rate anything
    // from these screens and the pill just clutters them.
    function isAdminOrDashboardPage() {
        var hash = window.location.hash || '';
        // Jellyfin admin dashboard routes all share the /dashboard prefix,
        // and user preferences pages all start with mypreferences*. Metadata
        // editor, scheduled tasks, plugin pages, library settings, API keys,
        // user edit and server activity are all under /dashboard.
        if (/#!?\/dashboard(\.html|\/|$)/i.test(hash)) return true;
        if (/#!?\/mypreferences/i.test(hash)) return true;
        if (/#!?\/(metadata|scheduledtasks|plugins|library|apikeys|useredit|serveractivity|notificationsettings|addserver|wizard)/i.test(hash)) return true;
        // DOM fallback: Jellyfin wraps admin views in .dashboardGeneralForm
        // or pages with class "page type-interior" which is used for all
        // admin/settings views.
        if (document.querySelector('.page.type-interior:not(.hide)')) return true;
        return false;
    }

    // Hide the pill and sidebar entry on any pre-auth page: login,
    // server-picker, wizard, quick-connect. Also hide if we simply
    // don't have a logged-in user yet — covers the gap between
    // page load and ApiClient init on brand-new sessions.
    function isPreAuthPage() {
        var hash = (window.location.hash || '').toLowerCase();
        var path = (window.location.pathname || '').toLowerCase();
        var combined = path + ' ' + hash;
        if (combined.indexOf('/login.html') >= 0) return true;
        if (combined.indexOf('#!/login') >= 0) return true;
        if (combined.indexOf('#/login') >= 0) return true;
        if (combined.indexOf('#!/addserver') >= 0) return true;
        if (combined.indexOf('#!/selectserver') >= 0) return true;
        if (combined.indexOf('#!/wizard') >= 0) return true;
        if (combined.indexOf('/quickconnect') >= 0) return true;
        if (document.body && document.body.classList && document.body.classList.contains('loginPage')) return true;
        // No credentials yet → treat as pre-auth so nothing renders
        if (!getUserId()) return true;
        return false;
    }

    var _lastId = '', _lastHash = '';

    // Sentinel hash used when we're on a filtered page (video player or admin).
    // Setting _lastHash to this forces the next checkNav() to re-evaluate
    // and re-show the pill when the user navigates back to a normal page,
    // instead of early-returning because the hash "matches" a stale cache.
    var FILTERED_SENTINEL = '__ab_filtered__';

    function checkNav() {
        // Pre-auth gate: on the login / server-pick / wizard pages we have
        // no user context, so neither the pill nor the sidebar entry should
        // exist. Remove anything we've already injected and bail early.
        if (isPreAuthPage()) {
            hide();
            _lastHash = FILTERED_SENTINEL;
            _lastId = '';
            var navLink = document.getElementById('ir-nav-link');
            if (navLink && navLink.parentNode) navLink.parentNode.removeChild(navLink);
            var navSection = document.getElementById('ir-nav-section');
            if (navSection && navSection.parentNode) navSection.parentNode.removeChild(navSection);
            removeHeaderButton();
            return;
        }

        injectSidebar();
        injectHeaderButton();

        // Never show rating pill while watching video
        if (isVideoPlayerPage()) { removeHeaderButton(); hide(); _lastHash = FILTERED_SENTINEL; _lastId = ''; return; }

        // Never show on admin dashboard or user preferences pages
        if (isAdminOrDashboardPage()) { hide(); _lastHash = FILTERED_SENTINEL; _lastId = ''; return; }

        var id    = getItemId();
        var idStr = id || '';
        var hash  = window.location.hash + window.location.search;

        // Keep replacement correct even when Jellyfin mounts its native rating
        // after the initial StarTrack render. This intentionally runs before the
        // unchanged-route fast path below.
        if (id) { _refreshNativeDetailRating(); _reconcilePageBadge(); }

        if (idStr === _lastId && hash === _lastHash) return;
        _lastId = idStr; _lastHash = hash;

        if (!id) {
            // Per-user preference takes priority over admin defaults.
            if (_userPrefs().hideRatePill) { hide(); return; }
            // Outside detail pages the pill is the Recent button; the admin can
            // hide that, or confine the pill to detail pages, or hide it outright.
            if (_STARTRACK_CONFIG.hideRecentButton || _STARTRACK_CONFIG.rateButtonVisibility !== 'everywhere') {
                hide();
                return;
            }
            showRecent();
            return;
        }
        // On detail pages, honour the user's hide-pill preference too
        if (_userPrefs().hideRatePill) { hide(); return; }

        console.log('[StarTrack] item:', id);
        showItem(id);
        getItemType(id).then(function (type) {
            if (id !== _curId) return;
            if (type !== null && type !== 'Movie' && type !== 'Series' &&
                type !== 'Season' && type !== 'Episode') hide();
        });
    }

    function init() {
        var start = function () {
            // Load /public-config + translations in parallel with widget boot
            loadPublicConfig().then(function () {
                var lang = _userLangOverride() || _STARTRACK_CONFIG.language || 'en';
                return loadEnglishThenActive(lang);
            }).then(function () {
                _STARTRACK_READY = true;
                startI18nWatchdog();
                applyConfigVisibility();
                try { startPosterBadges(); } catch (e) {}
                try { startMediaBarReplace(); } catch (e) {}
                try { startMediaBarEnhancedReplace(); } catch (e) {}
                try { startPostPlaybackPopup(); } catch (e) {}
            });

            setInterval(checkNav, 800);
            window.addEventListener('hashchange', function () { setTimeout(checkNav, 200); });
            window.addEventListener('popstate',   function () { setTimeout(checkNav, 200); });
            checkNav();
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
        else start();
    }

    // ── Admin-toggle enforcement ─────────────────────────────────────────
    // applyConfigVisibility() hides pieces of the widget based on server
    // config. It's called on boot + whenever ensureEl mounts.

    // [v1.6.2] (#8, locksoft) per-device rating-size toggle in the panel footer.
    // Cycles Default (admin) → Large → Normal, persisted in localStorage and
    // applied immediately via applyRatingSize().
    function bindSizeToggle(root) {
        var btns = root.querySelectorAll('.ir-size-btn');
        if (!btns.length) return;
        function cur() { try { return localStorage.getItem('startrack_user_size'); } catch (e) { return null; } }
        function labelFor(v) {
            return v === 'large' ? tr('widget.size_large', null, 'Large')
                 : v === 'normal' ? tr('widget.size_normal', null, 'Normal')
                 : tr('widget.size_default', null, 'Default');
        }
        function refresh() {
            var v = cur();
            root.querySelectorAll('.ir-size-label').forEach(function (l) { l.textContent = labelFor(v); });
        }
        refresh();
        btns.forEach(function (btn) {
            btn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var v = cur();
                var next = (v === 'large') ? 'normal' : (v === 'normal') ? null : 'large'; // default→large→normal→default
                try { if (next === null) localStorage.removeItem('startrack_user_size'); else localStorage.setItem('startrack_user_size', next); } catch (e) {}
                applyRatingSize();
                refresh();
            });
        });
    }

    function bindLanguagePickers(root) {
        var btns = root.querySelectorAll('.ir-lang-btn');
        if (!btns.length) return;
        var langs = _STARTRACK_CONFIG.supportedLanguages || ['en','fr','es','de','it','pt','zh','ja'];
        var labelMap = { en: 'EN', fr: 'FR', es: 'ES', de: 'DE', it: 'IT', pt: 'PT', zh: '中', ja: '日' };
        var nameMap  = { en: 'English', fr: 'Français', es: 'Español', de: 'Deutsch', it: 'Italiano', pt: 'Português', zh: '简体中文', ja: '日本語' };

        function currentLang() {
            return _userLangOverride() || _STARTRACK_CONFIG.language || 'en';
        }
        function refreshLabel() {
            var c = currentLang();
            root.querySelectorAll('.ir-lang-label').forEach(function (l) {
                l.textContent = labelMap[c] || c.toUpperCase();
            });
        }
        refreshLabel();

        btns.forEach(function (btn) {
            btn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var existing = document.getElementById('ir-lang-menu');
                if (existing) { existing.remove(); return; }
                // Recompute each time the menu opens so the tick reflects
                // the currently active language, not the one at bind time.
                var cur = currentLang();
                var menu = document.createElement('div');
                menu.id = 'ir-lang-menu';
                menu.style.cssText = 'position:fixed;z-index:2147483647;background:#1a1c23;color:#fff;padding:6px;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.12);min-width:160px';
                langs.forEach(function (l) {
                    var item = document.createElement('div');
                    var isActive = (l === cur);
                    item.style.cssText = 'padding:7px 12px;border-radius:4px;cursor:pointer;font-size:.9em;display:flex;align-items:center;justify-content:space-between;gap:10px;' +
                        (isActive ? 'background:rgba(244,196,48,.16);color:#f4c430;font-weight:600;' : '');
                    item.innerHTML =
                        '<span>' + (nameMap[l] || l) + '</span>' +
                        (isActive ? '<span style="color:#f4c430">\u2713</span>' : '<span></span>');
                    item.addEventListener('click', function () {
                        menu.remove();
                        window.StarTrackSetLanguage(l);
                        refreshLabel();
                    });
                    item.addEventListener('mouseenter', function () {
                        if (!isActive) item.style.background = 'rgba(255,255,255,.08)';
                    });
                    item.addEventListener('mouseleave', function () {
                        if (!isActive) item.style.background = '';
                    });
                    menu.appendChild(item);
                });
                document.body.appendChild(menu);
                var r = btn.getBoundingClientRect();
                menu.style.left = Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.left)) + 'px';
                menu.style.top  = Math.max(8, r.top - menu.offsetHeight - 6) + 'px';
                var off = function (e) {
                    if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('click', off); }
                };
                setTimeout(function () { document.addEventListener('click', off); }, 0);
            });
        });
    }

    // [#23, produceone-pixel] Both buttons are styled with display:...!important,
    // and an INLINE style loses to an !important rule. So `b.style.display =
    // 'none'` set the property and changed nothing on screen — the toggles have
    // never worked in any release. Inline !important is the only thing that
    // outranks a stylesheet !important, so setProperty with priority is
    // required here; plain assignment cannot express that.
    function _setHidden(node, hidden) {
        if (!node) return;
        if (hidden) node.style.setProperty('display', 'none', 'important');
        else        node.style.removeProperty('display');
    }

    function applyConfigVisibility() {
        var el = document.getElementById('ir-widget');
        if (el) {
            // "Never" hides only the pill. The widget stays mounted so the badge
            // on a rated item, which clicks the pill for it, still opens the
            // panel. Done here rather than in showItem: the first checkNav runs
            // before /public-config has answered, and later ticks skip an
            // unchanged route.
            el.classList.toggle('ir-nopill', _STARTRACK_CONFIG.rateButtonVisibility === 'never');
            el.querySelectorAll('.ir-lb-open-btn').forEach(function (b) {
                _setHidden(b, !!_STARTRACK_CONFIG.hideLetterboxdButton);
            });
        }
        var ov = document.getElementById('ir-overlay');
        if (ov) {
            ov.querySelectorAll('.ir-ov-es').forEach(function (b) {
                _setHidden(b, !!_STARTRACK_CONFIG.hideExternalSyncButton);
            });
            // The overlay also carries a Letterboxd button; hiding only the
            // pill's copy left this one visible, which is half the complaint.
            ov.querySelectorAll('.ir-ov-lb').forEach(function (b) {
                _setHidden(b, !!_STARTRACK_CONFIG.hideLetterboxdButton);
            });
        }
    }

    // ── Poster-overlay rating badges ─────────────────────────────────────
    // Scan all item cards on the current page, look up StarTrack ratings
    // for each, and stamp a small badge in the corner.

    function startPosterBadges() {
        if (!_STARTRACK_CONFIG.showRatingsOnPosters) return;
        setInterval(scanPostersOnce, 1500);
    }

    function _extractItemId(el) {
        // Jellyfin stores the item id in multiple attributes/locations
        // depending on card kind. Check each, return the first that
        // looks like a valid Jellyfin item id (a 32-char hex string —
        // sometimes with dashes, sometimes without).
        var candidates = [];
        var selectors = ['[data-id]', '[data-itemid]', '[data-item-id]', 'a[href*="id="]'];
        for (var i = 0; i < selectors.length; i++) {
            var nodes = el.matches(selectors[i]) ? [el] : Array.prototype.slice.call(el.querySelectorAll(selectors[i]));
            for (var j = 0; j < nodes.length; j++) {
                var n = nodes[j];
                candidates.push(n.getAttribute('data-id'));
                candidates.push(n.getAttribute('data-itemid'));
                candidates.push(n.getAttribute('data-item-id'));
                var href = n.getAttribute('href') || '';
                var m = href.match(/[?&#]id=([a-f0-9-]{20,})/i);
                if (m) candidates.push(m[1]);
            }
        }
        for (var k = 0; k < candidates.length; k++) {
            var c = candidates[k];
            if (!c) continue;
            var cleaned = c.replace(/-/g, '').toLowerCase();
            if (/^[a-f0-9]{32}$/.test(cleaned)) return cleaned;
        }
        return null;
    }

    function scanPostersOnce() {
        try {
            // Include both .card (classic Jellyfin) and .listItem variants.
            var cards = document.querySelectorAll('.card:not([data-ir-scanned]), .listItem:not([data-ir-scanned])');
            if (!cards.length) return;

            // One request for the whole screenful, not one per card. A home
            // page is ~60 cards; a big watchlist page is hundreds. Each
            // per-card request queued behind the same lock server-side, so a
            // long list did not just take longer — it took longer per item.
            var pending = [];
            cards.forEach(function (card) {
                card.setAttribute('data-ir-scanned', '1');
                var id = _extractItemId(card);
                if (id) pending.push({ card: card, id: id });
            });
            if (!pending.length) return;

            var ids = [];
            pending.forEach(function (p) { if (ids.indexOf(p.id) === -1) ids.push(p.id); });
            apiGetBatch(ids).then(function (byId) {
                if (!byId) return;
                pending.forEach(function (p) {
                    var card = p.card, d = byId[p.id] || byId[p.id.toLowerCase()];
                    if (!d || !d.totalRatings) return;
                    // Prefer the image container so the badge overlays the poster
                    var host = card.querySelector('.cardImageContainer') ||
                               card.querySelector('.cardPadder') ||
                               card.querySelector('.listItemImage') ||
                               card;
                    if (host.querySelector('.ir-poster-badge')) return;
                    var b = document.createElement('span');
                    b.className = 'ir-poster-badge';
                    // Corner is configurable so the badge can sit off Jellyfin's
                    // watched/played checkmark (which lives top-right).
                    var pos   = _STARTRACK_CONFIG.posterRatingPosition || 'top-right';
                    var vert  = pos.indexOf('bottom') === 0 ? 'bottom:6px' : 'top:6px';
                    var horiz = pos.indexOf('left') !== -1 ? 'left:6px' : 'right:6px';
                    b.style.cssText = 'position:absolute;' + vert + ';' + horiz + ';padding:3px 8px;border-radius:999px;background:rgba(0,0,0,.82);color:#f4c430;font-size:.75em;font-weight:700;z-index:5;pointer-events:none;line-height:1.25;letter-spacing:.02em;box-shadow:0 2px 6px rgba(0,0,0,.5);backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px)';
                    b.textContent = '\u2605 ' + _fmtAvg(d.averageRating);
                    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
                    host.appendChild(b);
                });
            }).catch(function () {});
        } catch (e) {}
    }

    // ── Media Bar plugin rating replacement ──────────────────────────────
    // The Media Bar plugin renders rows with its own rating pill. If present,
    // swap the text to the StarTrack average for that item.

    function startMediaBarReplace() {
        if (!_STARTRACK_CONFIG.replaceMediaBarRating) return;
        setInterval(function () {
            try {
                var pills = document.querySelectorAll('.mediabar-rating[data-id]:not([data-ir-mb])');
                pills.forEach(function (p) {
                    p.setAttribute('data-ir-mb', '1');
                    var id = p.getAttribute('data-id');
                    if (!id) return;
                    apiGet(id).then(function (d) {
                        if (!d || !d.totalRatings) return;
                        p.textContent = '\u2605 ' + _fmtAvg(d.averageRating);
                        p.title = 'StarTrack (' + d.totalRatings + ')';
                    });
                });
            } catch (e) {}
        }, 2000);
    }

    // \u2500\u2500 Media Bar Enhanced rating replacement \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
    // `.star-rating-container` has no id of its own \u2014 the item id lives on
    // the ancestor `.slide[data-item-id]`. Only rendered when the item
    // already has a native CommunityRating; StarTrack takes over that slot
    // when it has a rating. When it doesn't, MBE's native value is left
    // showing rather than replaced.

    // Read/write ONLY the direct text-node children, leaving element children
    // (MBE's \u2605 icon) alone. Using textContent here would swallow the icon and,
    // worse, capture the icon's ligature text ("star") as if it were the
    // rating when we snapshot the native value.
    function _mbeText(c, next) {
        var out = '', n, i;
        for (i = c.childNodes.length - 1; i >= 0; i--) {
            n = c.childNodes[i];
            if (n.nodeType !== 3) continue;          // 3 = text node
            out = n.nodeValue + out;
            if (next !== undefined) c.removeChild(n);
        }
        if (next !== undefined) c.appendChild(document.createTextNode(next));
        return out;
    }

    function _mbeSweep() {
        try {
            var stars = document.querySelectorAll('.slide[data-item-id] .star-rating-container');
            stars.forEach(function (c) {
                var slide = c.closest('.slide[data-item-id]');
                var id = slide && slide.getAttribute('data-item-id');
                if (!id) return;

                // The marker carries the ITEM ID, not just "handled". MBE
                // recycles the same container between carousel slides, so a
                // boolean marker pinned the first item's rating onto every
                // later item that reused the node.
                if (c.getAttribute('data-ir-mbe') === id) return;
                c.setAttribute('data-ir-mbe', id);

                // Snapshot MBE's own value once, so an unrated item can restore
                // it instead of inheriting the previous item's StarTrack number.
                if (!c.hasAttribute('data-ir-mbe-native'))
                    c.setAttribute('data-ir-mbe-native', _mbeText(c).trim());

                // Hidden while the lookup is in flight: MBE renders its native
                // rating synchronously, so a slow swap flashes the wrong number.
                c.style.visibility = 'hidden';

                apiGet(id).then(function (d) {
                    // The slide may have been recycled again mid-flight; if so
                    // this response is for the wrong item, so drop it.
                    if (c.getAttribute('data-ir-mbe') !== id) return;

                    var sep = c.nextElementSibling;
                    if (sep && !sep.classList.contains('separator-icon')) sep = null;
                    var rated = !!(d && d.totalRatings && typeof d.averageRating === 'number');

                    // Toggle, never one-way add \u2014 the class has to come back off
                    // when a recycled node lands on a rated item, or an admin's
                    // `.ir-mbe-unrated{display:none}` rule would hide it forever.
                    c.classList.toggle('ir-mbe-unrated', !rated);
                    if (sep) sep.classList.toggle('ir-mbe-unrated', !rated);

                    _mbeText(c, rated ? _fmtAvg(d.averageRating)
                                      : (c.getAttribute('data-ir-mbe-native') || ''));
                    if (rated) c.title = tr('widget.startrack_count', { n: d.totalRatings },
                                            'StarTrack (' + d.totalRatings + ')');
                    else       c.removeAttribute('title');
                }).catch(function () {
                    // Leave MBE's own value in place on failure.
                    if (c.getAttribute('data-ir-mbe') === id) c.removeAttribute('data-ir-mbe');
                }).finally(function () { c.style.visibility = ''; });
            });
        } catch (e) {}
    }

    var _mbeStarted = false, _mbePending = null;
    function startMediaBarEnhancedReplace() {
        if (!_STARTRACK_CONFIG.replaceMediaBarEnhancedRating) return;
        if (_mbeStarted) return;                 // config reloads must not stack timers
        _mbeStarted = true;

        // A permanent 300ms poll costs ~3 sweeps/sec forever on every page,
        // including TV and mobile where that is a real battery cost. A
        // MutationObserver fires exactly when MBE re-renders a slide, so it is
        // both cheaper AND faster to react than the poll was. The slow interval
        // is only a safety net for changes the observer can't see.
        var schedule = function () {
            if (_mbePending) return;
            _mbePending = setTimeout(function () { _mbePending = null; _mbeSweep(); }, 50);
        };

        try {
            new MutationObserver(schedule).observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['data-item-id']
            });
        } catch (e) {}

        setInterval(_mbeSweep, 2000);
        _mbeSweep();
    }

    // ── Post-playback rating popup ───────────────────────────────────────
    // When a video player closes after playing a Movie or Episode the user
    // is rated, show a quick rating prompt if they haven't already rated it.

    var _lastPlayedId = null, _wasPlaying = false, _ppTick = 0;

    // [#34, autolusi] Ids already prompted for in this page session, so a
    // detector that flaps cannot ask about the same episode twice.
    var _ppPrompted = Object.create(null);

    // [#34] The candidate successor item and how many consecutive observations
    // have reported it. A change of item has to hold before we believe it.
    var _ppNextId = null, _ppNextSeen = 0;

    // [#34] Items that have finished and still owe the user a prompt.
    //
    // Only one toast is on screen at a time, so during a binge the next
    // episode can finish while the previous episode's prompt is still up.
    // Dropping that one silently is what a lab run caught: three episodes
    // played, episode 2 was never asked about, because its prompt was
    // declined while episode 1's was showing and nothing ever retried.
    // They queue instead, and the heartbeat drains them in the order they
    // were watched.
    var _ppPending = [], _ppBusy = false;

    function startPostPlaybackPopup() {
        if (!_STARTRACK_CONFIG.postPlaybackRatingPopup) return;

        // Detection runs at 1s intervals. Two things end an item:
        //
        //   (a) the player closing — isPlayerLikelyActive() goes true -> false.
        //   (b) the item CHANGING while the player stays active, which is what
        //       happens on every autoplayed episode.
        //
        // (b) is the #34 follow-up. A binge never produces (a): episode A is
        // replaced by episode B inside the same player, so the falling edge
        // never arrived and nothing was ever asked about A. Worse,
        // _lastPlayedId had already been overwritten with B, so closing the
        // player part-way through B asked about B — the episode he had not
        // finished — instead of A, the one he had.
        setInterval(function () {
            try {
                _ppDrain();                       // anything still owed a prompt
                var active = isPlayerLikelyActive();
                if (active) {
                    // [#21] Ask the server what is playing. Throttled to every
                    // 5th tick — the answer only changes when playback does,
                    // and this runs for the length of the film.
                    _ppTick = (_ppTick + 1) % 5;
                    if (!_lastPlayedId || _ppTick === 0) {
                        refreshNowPlayingFromSessions().then(function (sid) {
                            if (sid) _observePlaying(sid);
                        });
                    }
                    // /Sessions is authoritative for what is playing. The URL
                    // is only a bootstrap for the first tick, before the server
                    // has answered: during an autoplay transition the two
                    // disagree for a moment, and feeding both into the item
                    // change detector would make it oscillate.
                    if (!_lastSessionNowPlaying) {
                        var id = currentPlayingId();
                        if (id) _observePlaying(id);
                    }
                    _wasPlaying = true;
                    return;
                }
                if (_wasPlaying && _lastPlayedId) {
                    _wasPlaying = false;
                    var pid = _lastPlayedId;
                    _lastPlayedId = null;
                    _ppNextId = null;
                    _ppNextSeen = 0;
                    // The cached NowPlayingItem is stale the moment the player
                    // is gone; leaving it set would block the URL bootstrap on
                    // the next playback.
                    _lastSessionNowPlaying = null;
                    _maybePromptFor(pid, false);
                }
            } catch (e) {}
        }, 1000);
    }

    // [#34] One observation of what is playing now. While the player stays
    // active, a NEW id means the previous item finished.
    //
    // The change has to be seen twice before we act on it. At every transition
    // the URL and /Sessions briefly disagree, and acting on the first
    // disagreement would prompt about whichever source lost the race — which
    // is the same class of mistake as #21, where a stale lookup offered the
    // Movies library to rate instead of the film.
    function _observePlaying(id) {
        if (!id) return;

        if (!_lastPlayedId) {                 // first item of this player session
            _lastPlayedId = id;
            _ppNextId = null;
            _ppNextSeen = 0;
            return;
        }
        if (id === _lastPlayedId) {           // still the same thing
            _ppNextId = null;
            _ppNextSeen = 0;
            return;
        }
        if (id !== _ppNextId) {               // first sighting of a successor
            _ppNextId = id;
            _ppNextSeen = 1;
            return;
        }
        if (++_ppNextSeen < 2) return;        // not yet convinced

        var finished = _lastPlayedId;
        _lastPlayedId = id;
        _ppNextId = null;
        _ppNextSeen = 0;
        // The player is still up and the next episode is already running, so
        // the prompt must not take the remote's focus away from it.
        _maybePromptFor(finished, true);
    }

    // Note that an item finished and owes the user a prompt. Queued rather
    // than shown, because only one toast fits on screen; _ppDrain decides when.
    function _maybePromptFor(itemId, playerStillActive) {
        if (!itemId || _ppPrompted[itemId]) return;
        if (_userPrefs().hidePostPlayback) return;
        for (var i = 0; i < _ppPending.length; i++) {
            if (_ppPending[i].id === itemId) return;      // already waiting
        }
        _ppPending.push({ id: itemId, active: !!playerStillActive });
        _ppDrain();
    }

    // Show the oldest queued prompt, if the screen is free.
    //
    // Runs from the 1s heartbeat as well as on arrival, so an item whose turn
    // came while another toast was up is asked about as soon as that one is
    // dismissed or times out, instead of being lost.
    function _ppDrain() {
        if (_ppBusy || !_ppPending.length) return;
        if (document.getElementById('ir-pp-prompt')) return;   // screen is busy
        if (_userPrefs().hidePostPlayback) { _ppPending.length = 0; return; }

        var next = _ppPending[0];
        _ppBusy = true;

        apiGet(next.id).then(function (d) {
            var uid  = getUserId();
            var mine = (d && d.userRatings || []).find(function (u) { return u.userId === uid; });
            if (mine) {                       // rated in the meantime; nothing to ask
                _ppDrop(next.id);
                return;
            }
            // [#34] Name the item. Asking "rate this?" over the episode that is
            // already playing is ambiguous otherwise, which is half of what he
            // reported: he could not tell which episode he was being asked about.
            return _ppItemLabel(next.id).then(function (label) {
                if (showPostPlaybackPrompt(next.id, label, next.active)) {
                    _ppPrompted[next.id] = true;
                    _ppDrop(next.id);
                }
                // If it still would not render, leave it queued; the next tick
                // tries again.
            });
        }).catch(function () {
            // A lookup that fails is not worth retrying forever.
            _ppDrop(next.id);
        }).finally(function () { _ppBusy = false; });
    }

    function _ppDrop(itemId) {
        for (var i = 0; i < _ppPending.length; i++) {
            if (_ppPending[i].id === itemId) { _ppPending.splice(i, 1); return; }
        }
    }

    // Best-effort "Series - S01E02 - Title", or just the title, or null.
    function _ppItemLabel(itemId) {
        var auth = getAuth(), uid = getUserId();
        if (!auth || !uid) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Users/' + uid + '/Items/' + itemId, { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (it) {
                if (!it || !it.Name) return null;
                if (it.Type !== 'Episode') return it.Name;
                var code = '';
                if (it.ParentIndexNumber != null && it.IndexNumber != null) {
                    code = 'S' + String(it.ParentIndexNumber).padStart(2, '0') +
                           'E' + String(it.IndexNumber).padStart(2, '0') + ' ';
                }
                return (it.SeriesName ? it.SeriesName + ' - ' : '') + code + it.Name;
            })
            .catch(function () { return null; });
    }

    // Sticky "is the player chrome up at all?" — true while a <video> exists
    // in the DOM or the URL hash points at videoosd/nowplaying, regardless of
    // paused state. The previous version only fired during active playback,
    // which made paused/credits scenarios look like "stopped" prematurely.
    // [#34, autolusi] On Jellyfin 12 the web client keeps #videoOsdPage in the
    // DOM for the whole session, hidden (display:none, class "hide"), instead
    // of creating it when playback starts. Testing for the element's EXISTENCE
    // therefore answered "player active" on every page from the moment the
    // client loaded, so the active -> inactive edge this watches for never
    // arrived and the post-playback prompt could never fire. Every marker now
    // has to be on screen as well as present.
    function _onScreen(el) {
        if (!el) return false;
        // offsetParent is null for display:none and for a detached node. It is
        // also null for position:fixed, so fall back to the box.
        if (el.offsetParent !== null) return true;
        var r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    function isPlayerLikelyActive() {
        var hash = window.location.hash || '';
        if (/videoosd|nowplaying|\/video\b/i.test(hash)) return true;
        if (_onScreen(document.getElementById('videoOsdPage'))) return true;
        var osd = document.querySelectorAll('.videoOsdPage, .videoOsd, .htmlVideoPlayerContainer, .videoPlayerContainer, .skinHeader-withBackground.videoOsd');
        for (var i = 0; i < osd.length; i++) if (_onScreen(osd[i])) return true;
        // A <video> with a real source still counts as live — paused playback,
        // the end-of-credits hold and seek scrubs all qualify — but only while
        // it is actually on screen, for the same reason as above.
        var vids = document.querySelectorAll('video');
        for (var j = 0; j < vids.length; j++) {
            if ((vids[j].currentSrc || vids[j].src) && _onScreen(vids[j])) return true;
        }
        return false;
    }

    // Best-effort id extraction. Tries the URL first (videoosd?id=..., or
    // ?id= / &id= anywhere in hash+query), then falls back to nowPlayingItem
    // exposed by the Jellyfin web ApiClient if the URL is stale.
    function currentPlayingId() {
        var fromUrl = getItemId();
        if (fromUrl) return fromUrl;
        try {
            if (window.ApiClient && typeof window.ApiClient.getCurrentUser === 'function') {
                // Some Jellyfin builds expose getCurrentSession/nowPlayingItem on the client.
                var sess = window.ApiClient._currentSession || null;
                if (sess && sess.NowPlayingItem && sess.NowPlayingItem.Id) return sess.NowPlayingItem.Id;
            }
        } catch (e) {}
        // [#21, Fubar121] Ask the server what is actually playing. During
        // playback the URL is #/video with no id, and the old fallback
        // `document.querySelector('[data-itemid]')` returned whatever came
        // first in the DOM — he measured it returning the Movies LIBRARY id,
        // not the film. Rating the wrong item is worse than not prompting, so
        // /Sessions (which reports NowPlayingItem.Id) is consulted instead and
        // the blind DOM scrape is gone.
        try {
            var auth = getAuth();
            if (auth && _lastSessionNowPlaying) return _lastSessionNowPlaying;
        } catch (e) {}
        return null;
    }

    // Cache of NowPlayingItem.Id from /Sessions, refreshed by the playback
    // poller. Kept separate so currentPlayingId() stays synchronous.
    var _lastSessionNowPlaying = null;

    function refreshNowPlayingFromSessions() {
        var auth = getAuth();
        if (!auth) return Promise.resolve(null);
        return fetch(_ST_BASE + '/Sessions', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (list) {
                if (!list || !list.length) return null;
                // Match this browser's own session where possible; otherwise
                // take any session that is playing something.
                var devId = null;
                try { devId = window.ApiClient && window.ApiClient.deviceId && window.ApiClient.deviceId(); } catch (e) {}
                var mine = null;
                for (var i = 0; i < list.length; i++) {
                    var sn = list[i];
                    if (!sn || !sn.NowPlayingItem || !sn.NowPlayingItem.Id) continue;
                    if (devId && sn.DeviceId === devId) { mine = sn; break; }
                    if (!mine) mine = sn;
                }
                _lastSessionNowPlaying = mine ? mine.NowPlayingItem.Id : null;
                return _lastSessionNowPlaying;
            })
            .catch(function () { return null; });
    }

    /// Shows the rating toast. Returns true if it was put on screen.
    /// [#34] `label` names the item, because during a binge the prompt is
    /// about the episode that just finished while the next one is already
    /// playing. `playerStillActive` suppresses the TV focus grab for the same
    /// reason: stealing the remote mid-episode is worse than no prompt.
    function showPostPlaybackPrompt(itemId, label, playerStillActive) {
        if (document.getElementById('ir-pp-prompt')) return false;
        var prompt = document.createElement('div');
        prompt.id = 'ir-pp-prompt';
        prompt.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:2147483646;background:#1a1c23;color:#fff;padding:14px 18px;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.5);font-family:inherit;max-width:360px;border:1px solid rgba(244,196,48,.3)';
        prompt.innerHTML =
            '<div style="font-weight:600;margin-bottom:8px;color:#f4c430">' + esc(tr('ui.pill.rate_label')) + '?</div>' +
            '<div style="margin-bottom:10px;opacity:.85;font-size:.9em">' +
                esc(label || tr('widget.your_rating_legacy') || 'Your rating:') + '</div>' +
            '<div class="ir-pp-stars" style="display:flex;gap:4px;margin-bottom:10px;cursor:pointer;font-size:1.5em">' +
                '<span data-v="1" tabindex="0" role="button" class="focusable ir-pp-star">\u2606</span><span data-v="2" tabindex="0" role="button" class="focusable ir-pp-star">\u2606</span><span data-v="3" tabindex="0" role="button" class="focusable ir-pp-star">\u2606</span><span data-v="4" tabindex="0" role="button" class="focusable ir-pp-star">\u2606</span><span data-v="5" tabindex="0" role="button" class="focusable ir-pp-star">\u2606</span>' +
            '</div>' +
            '<div style="display:flex;gap:8px;justify-content:flex-end">' +
                '<button class="ir-pp-later" style="background:transparent;color:#aaa;border:none;cursor:pointer">' + esc(tr('btn.cancel')) + '</button>' +
                '<button class="ir-pp-save" style="background:#f4c430;color:#111;border:none;padding:6px 12px;border-radius:6px;font-weight:600;cursor:pointer">' + esc(tr('btn.save_rating')) + '</button>' +
            '</div>';
        document.body.appendChild(prompt);

        var selected = 0;
        var stars = prompt.querySelectorAll('.ir-pp-stars span');
        function _ppSelect(s) {
            selected = parseInt(s.getAttribute('data-v'), 10);
            stars.forEach(function (ss, i) { ss.textContent = (i < selected) ? '\u2605' : '\u2606'; });
        }
        stars.forEach(function (s) {
            s.addEventListener('click', function () { _ppSelect(s); });
            // [v1.6.2] (#8, locksoft) TV D-pad: stars are focusable buttons; OK/Enter selects.
            s.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); _ppSelect(s); } });
        });
        // [v1.6.2] (#8, locksoft) On TV, move focus into the popup so the remote
        // lands on the stars \u2014 previously the popup was unreachable by D-pad.
        if (_ST_IS_TV && stars[0] && !playerStillActive) {
            try { setTimeout(function () { stars[0].focus(); }, 60); } catch (e) {}
        }
        prompt.querySelector('.ir-pp-later').addEventListener('click', function () { prompt.remove(); });
        prompt.querySelector('.ir-pp-save').addEventListener('click', function () {
            if (!selected) { prompt.remove(); return; }
            var auth = getAuth();
            if (!auth) { prompt.remove(); return; }
            fetch(_ST_BASE + '/Plugins/StarTrack/Ratings/' + itemId, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: auth },
                body: JSON.stringify({ stars: selected })
            }).finally(function () { prompt.remove(); });
        });
        setTimeout(function () { if (prompt.parentNode) prompt.remove(); }, 30000);
        return true;
    }

    // ── User Preferences dialog ─────────────────────────────────────
    // Personal overrides a user can toggle from the My Ratings overlay —
    // stored in localStorage, not on the server. Covers the case where
    // a user wants to turn the Rate pill off just for themselves without
    // admin help.
    function openUserPreferences() {
        if (document.getElementById('ir-prefs-modal')) return;
        var prefs = _userPrefs();
        var curLang = _userLangOverride() || _STARTRACK_CONFIG.language || 'en';
        var langs = [
            ['en', 'English'],
            ['fr', 'Français'],
            ['es', 'Español'],
            ['de', 'Deutsch'],
            ['it', 'Italiano'],
            ['pt', 'Português'],
            ['zh', '简体中文'],
            ['ja', '日本語']
        ];
        var nameOf = function (code) {
            for (var i = 0; i < langs.length; i++) if (langs[i][0] === code) return langs[i][1];
            return code;
        };
        // Build a custom language selector — native <select> dropdowns
        // get styled weirdly inside Jellyfin's high-specificity themes
        // and some mobile webviews break them entirely. A plain button
        // + list is predictable everywhere.
        var selectedLang = curLang;
        var langRowsHtml = langs.map(function (l) {
            var isSel = l[0] === selectedLang;
            return '<div class="ir-prefs-lang-item" data-lang="' + l[0] + '"' +
                   ' style="padding:10px 14px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:10px;border-top:1px solid rgba(255,255,255,.05);' +
                   (isSel ? 'background:rgba(244,196,48,.14);color:#f4c430' : 'color:#fff') + '">' +
                        '<span>' + esc(l[1]) + '</span>' +
                        '<span style="font-size:1.1em;color:' + (isSel ? '#f4c430' : 'transparent') + '">\u2713</span>' +
                   '</div>';
        }).join('');

        var modal = document.createElement('div');
        modal.id = 'ir-prefs-modal';
        modal.style.cssText =
            'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.72);' +
            'display:flex;align-items:center;justify-content:center;font-family:inherit;padding:20px';
        modal.innerHTML =
            '<div style="background:#161821;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:24px 26px;max-width:480px;width:100%;color:#fff;box-shadow:0 12px 40px rgba(0,0,0,.6);max-height:90vh;overflow-y:auto">' +
                '<div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">' +
                    '<span style="font-size:1.4em;color:#f4c430">\u2699</span>' +
                    '<h3 style="margin:0;font-size:1.15em;font-weight:700">' + esc(tr('prefs.title', null, 'My preferences')) + '</h3>' +
                '</div>' +
                '<p style="margin:0 0 18px;color:rgba(255,255,255,.55);font-size:.85em;line-height:1.45">' +
                    esc(tr('prefs.intro', null, 'These settings apply only to you on this browser.')) +
                '</p>' +

                '<div style="padding:14px 0;border-top:1px solid rgba(255,255,255,.08)">' +
                    '<div style="color:#fff;font-size:.95em;margin-bottom:4px">' +
                        '\ud83c\udf10 ' + esc(tr('prefs.language', null, 'Language')) +
                    '</div>' +
                    '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-bottom:10px">' +
                        esc(tr('prefs.language_sub', null, 'Applies to the StarTrack widget and overlay on this browser.')) +
                    '</div>' +
                    '<button id="ir-prefs-lang-btn" type="button" style="width:100%;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.15);color:#fff;border-radius:8px;padding:11px 14px;font-size:.95em;outline:none;cursor:pointer;text-align:left;display:flex;align-items:center;justify-content:space-between;gap:8px">' +
                        '<span id="ir-prefs-lang-label">' + esc(nameOf(selectedLang)) + '</span>' +
                        '<span style="color:rgba(255,255,255,.5)">\u25be</span>' +
                    '</button>' +
                    '<div id="ir-prefs-lang-list" style="display:none;margin-top:6px;background:#0f1117;border:1px solid rgba(255,255,255,.12);border-radius:8px;overflow:hidden">' +
                        langRowsHtml +
                    '</div>' +
                '</div>' +

                // [v1.6.2] (#8, locksoft) Per-device rating size, promoted from the tiny
                // panel-footer icon into Preferences where users actually look for it.
                // "Default" clears the override (follow the admin setting); Large/Normal pin it.
                '<div class="ir-prefs-row" style="padding:14px 0;border-top:1px solid rgba(255,255,255,.08)">' +
                    '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.size_title', null, 'Rating size on this device')) + '</div>' +
                    '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px;margin-bottom:10px">' + esc(tr('prefs.size_sub', null, 'Overrides the server default, just for you on this device. Handy for making the ratings bigger on a TV.')) + '</div>' +
                    '<div id="ir-prefs-size" style="display:flex;gap:8px;flex-wrap:wrap">' +
                        '<button type="button" class="ir-prefs-size-opt focusable" data-size="normal" style="flex:1;min-width:90px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.15);color:#fff;border-radius:8px;padding:10px 12px;font-size:.9em;cursor:pointer;outline:none">' + esc(tr('widget.size_normal_default', null, 'Normal (default)')) + '</button>' +
                        '<button type="button" class="ir-prefs-size-opt focusable" data-size="large" style="flex:1;min-width:90px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.15);color:#fff;border-radius:8px;padding:10px 12px;font-size:.9em;cursor:pointer;outline:none">' + esc(tr('widget.size_large', null, 'Large')) + '</button>' +
                        '<button type="button" class="ir-prefs-size-opt focusable" data-size="largetv" style="flex:1;min-width:90px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.15);color:#fff;border-radius:8px;padding:10px 12px;font-size:.9em;cursor:pointer;outline:none">' + esc(tr('widget.size_large_tv', null, 'Large (TV only)')) + '</button>' +
                    '</div>' +
                '</div>' +

                '<label class="ir-prefs-row" style="display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid rgba(255,255,255,.08);cursor:pointer">' +
                    '<div style="flex:1;min-width:0">' +
                        '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.hide_pill', null, 'Hide the StarTrack floating Rate pill')) + '</div>' +
                        '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px">' + esc(tr('prefs.hide_pill_sub', null, 'You can still open My Ratings from the sidebar at any time.')) + '</div>' +
                    '</div>' +
                    '<span class="ir-toggle"><input type="checkbox" id="ir-prefs-hidepill" /><span class="ir-toggle-track"><span class="ir-toggle-thumb"></span></span></span>' +
                '</label>' +
                '<label class="ir-prefs-row" style="display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid rgba(255,255,255,.08);cursor:pointer">' +
                    '<div style="flex:1;min-width:0">' +
                        '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.hide_post_playback', null, 'Hide the post-playback rating popup')) + '</div>' +
                        '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px">' + esc(tr('prefs.hide_post_playback_sub', null, 'No rating prompt when a movie or episode finishes.')) + '</div>' +
                    '</div>' +
                    '<span class="ir-toggle"><input type="checkbox" id="ir-prefs-hidepostplay" /><span class="ir-toggle-track"><span class="ir-toggle-thumb"></span></span></span>' +
                '</label>' +
                // Server-side privacy toggles. Persist across browsers and gate
                // server-side responses (Members list and profile fetches).
                '<label class="ir-prefs-row" style="display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid rgba(255,255,255,.08);cursor:pointer">' +
                    '<div style="flex:1;min-width:0">' +
                        '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.hide_member', null, 'Hide me from Members')) + '</div>' +
                        '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px">' + esc(tr('prefs.hide_member_sub', null, 'Other users won’t see your card or be able to open your profile.')) + '</div>' +
                    '</div>' +
                    '<span class="ir-toggle"><input type="checkbox" id="ir-prefs-hidemember" /><span class="ir-toggle-track"><span class="ir-toggle-thumb"></span></span></span>' +
                '</label>' +
                '<label class="ir-prefs-row" style="display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid rgba(255,255,255,.08);cursor:pointer">' +
                    '<div style="flex:1;min-width:0">' +
                        '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.hide_followers', null, 'Hide my followers')) + '</div>' +
                        '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px">' + esc(tr('prefs.hide_followers_sub', null, 'Your follower count and follower list will be hidden from others. You’ll still see them yourself.')) + '</div>' +
                    '</div>' +
                    '<span class="ir-toggle"><input type="checkbox" id="ir-prefs-hidefollow" /><span class="ir-toggle-track"><span class="ir-toggle-thumb"></span></span></span>' +
                '</label>' +
                '<label class="ir-prefs-row" style="display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid rgba(255,255,255,.08);cursor:pointer">' +
                    '<div style="flex:1;min-width:0">' +
                        '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.hide_following', null, 'Hide who I follow')) + '</div>' +
                        '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px">' + esc(tr('prefs.hide_following_sub', null, 'Your following count and list will be hidden from others. You’ll still see them yourself.')) + '</div>' +
                    '</div>' +
                    '<span class="ir-toggle"><input type="checkbox" id="ir-prefs-hidefollowing" /><span class="ir-toggle-track"><span class="ir-toggle-thumb"></span></span></span>' +
                '</label>' +
                '<label class="ir-prefs-row" style="display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid rgba(255,255,255,.08);cursor:pointer">' +
                    '<div style="flex:1;min-width:0">' +
                        '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.hide_stats', null, 'Hide my stats')) + '</div>' +
                        '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px">' + esc(tr('prefs.hide_stats_sub', null, 'Activity timeline, top genres / directors / actors, year breakdown and decade chart will be hidden from others. You still see your own.')) + '</div>' +
                    '</div>' +
                    '<span class="ir-toggle"><input type="checkbox" id="ir-prefs-hidestats" /><span class="ir-toggle-track"><span class="ir-toggle-thumb"></span></span></span>' +
                '</label>' +
                '<label class="ir-prefs-row" style="display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid rgba(255,255,255,.08);cursor:pointer">' +
                    '<div style="flex:1;min-width:0">' +
                        '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.hide_activity', null, 'Hide my recent activity')) + '</div>' +
                        '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px">' + esc(tr('prefs.hide_activity_sub', null, 'Your ratings, diary entries and reviews won’t appear in the Activity feed for other users. You still see your own activity.')) + '</div>' +
                    '</div>' +
                    '<span class="ir-toggle"><input type="checkbox" id="ir-prefs-hideactivity" /><span class="ir-toggle-track"><span class="ir-toggle-thumb"></span></span></span>' +
                '</label>' +
                // [#24, khutede] Connecting Letterboxd lives inside the rating
                // pill's Letterboxd panel, which is not where anyone looks for
                // an account setting — "finding the option to login with
                // Letterboxd was kinda hard". This does not duplicate the form
                // (one set of credential fields, one set of bugs); it just puts
                // a signpost where people already go looking and takes them there.
                '<div class="ir-prefs-row" style="padding:14px 0;border-top:1px solid rgba(255,255,255,.08)">' +
                    '<div style="color:#fff;font-size:.95em">' + esc(tr('prefs.accounts', null, 'Connected accounts')) + '</div>' +
                    '<div style="color:rgba(255,255,255,.5);font-size:.78em;margin-top:3px;margin-bottom:10px">' + esc(tr('prefs.accounts_sub', null, 'Link Letterboxd or Serializd to import your history and push new ratings back.')) + '</div>' +
                    '<button type="button" id="ir-prefs-open-lb" class="focusable" style="width:100%;background:rgba(244,196,48,.10);border:1px solid rgba(244,196,48,.35);color:#f4c430;border-radius:8px;padding:10px 14px;font-size:.9em;cursor:pointer;outline:none;text-align:left">' +
                        esc(tr('prefs.accounts_open', null, 'Open Letterboxd & Serializd settings')) + ' →' +
                    '</button>' +
                '</div>' +

                '<div style="display:flex;justify-content:flex-end;gap:10px;margin-top:22px;padding-top:16px;border-top:1px solid rgba(255,255,255,.08)">' +
                    '<button id="ir-prefs-cancel" style="background:transparent;color:rgba(255,255,255,.7);border:1px solid rgba(255,255,255,.18);border-radius:8px;padding:8px 18px;cursor:pointer;font-size:.88em">' + esc(tr('btn.cancel', null, 'Cancel')) + '</button>' +
                    '<button id="ir-prefs-save" style="background:#f4c430;color:#111;border:none;border-radius:8px;padding:8px 20px;cursor:pointer;font-weight:700;font-size:.88em">' + esc(tr('admin.save', null, 'Save')) + '</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(modal);
        modal.querySelector('#ir-prefs-hidepill').checked = !!prefs.hideRatePill;
        modal.querySelector('#ir-prefs-hidepostplay').checked = !!prefs.hidePostPlayback;

        // Privacy toggles persist server-side. Load current state asynchronously
        // and reflect into the checkboxes when the response arrives — they
        // start unchecked until then which is the same as their default.
        apiGetPrivacy().then(function (pr) {
            var a = modal.querySelector('#ir-prefs-hidemember');
            var b = modal.querySelector('#ir-prefs-hidefollow');
            var c = modal.querySelector('#ir-prefs-hidefollowing');
            var d = modal.querySelector('#ir-prefs-hidestats');
            var e = modal.querySelector('#ir-prefs-hideactivity');
            if (a) a.checked = !!(pr && pr.hideFromMembers);
            if (b) b.checked = !!(pr && pr.hideFollowerCount);
            if (c) c.checked = !!(pr && pr.hideFollowing);
            if (d) d.checked = !!(pr && pr.hideStats);
            if (e) e.checked = !!(pr && pr.hideActivity);
        });

        // [#24] Close Preferences and reveal the Letterboxd panel. The panel is
        // a section of the My Ratings overlay, so this only works while that
        // overlay is open — which it always is, because Preferences is reached
        // from a button inside it. Guarded anyway: if the panel is not in the
        // DOM the row hides itself rather than offering a dead button.
        var openLbBtn = modal.querySelector('#ir-prefs-open-lb');
        if (openLbBtn) {
            var lbToggle = _overlay && _overlay.querySelector('.ir-ov-lb');
            if (!lbToggle) {
                var row = openLbBtn.parentNode;
                if (row && row.parentNode) row.parentNode.removeChild(row);
            } else {
                openLbBtn.addEventListener('click', function () {
                    try { modal.parentNode && modal.parentNode.removeChild(modal); } catch (e) {}
                    var panel = _overlay.querySelector('.ir-ov-lb-panel');
                    // Only click the toggle when the panel is closed, or we'd
                    // shut a panel the user was already looking at.
                    if (!panel || panel.style.display === 'none') lbToggle.click();
                    try {
                        var target = _overlay.querySelector('.ir-ov-lb-panel');
                        if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    } catch (e) {}
                });
            }
        }

        // Custom language dropdown behaviour
        var langBtn = modal.querySelector('#ir-prefs-lang-btn');
        var langList = modal.querySelector('#ir-prefs-lang-list');
        var langLabel = modal.querySelector('#ir-prefs-lang-label');
        langBtn.addEventListener('click', function () {
            langList.style.display = (langList.style.display === 'none') ? 'block' : 'none';
        });
        modal.querySelectorAll('.ir-prefs-lang-item').forEach(function (item) {
            item.addEventListener('click', function () {
                var code = item.getAttribute('data-lang');
                selectedLang = code;
                langLabel.textContent = nameOf(code);
                // Update row highlight
                modal.querySelectorAll('.ir-prefs-lang-item').forEach(function (row) {
                    var isSel = row.getAttribute('data-lang') === code;
                    row.style.background = isSel ? 'rgba(244,196,48,.14)' : '';
                    row.style.color = isSel ? '#f4c430' : '#fff';
                    var tick = row.querySelector('span:last-child');
                    if (tick) tick.style.color = isSel ? '#f4c430' : 'transparent';
                });
                langList.style.display = 'none';
            });
            item.addEventListener('mouseenter', function () {
                if (item.getAttribute('data-lang') !== selectedLang) {
                    item.style.background = 'rgba(255,255,255,.06)';
                }
            });
            item.addEventListener('mouseleave', function () {
                if (item.getAttribute('data-lang') !== selectedLang) {
                    item.style.background = '';
                }
            });
        });

        // [v1.6.2] (#8, locksoft) Per-device size selector — same vocabulary as the
        // admin settings page (normal / large / largetv). Pre-selects the user's own
        // override if set, otherwise the admin's effective default.
        var _sizeStored = (function () { try { return localStorage.getItem('startrack_user_size'); } catch (e) { return null; } })();
        var _sizeSel = (_sizeStored === 'normal' || _sizeStored === 'large' || _sizeStored === 'largetv')
            ? _sizeStored
            : (_STARTRACK_CONFIG.ratingSize || 'normal');
        function _paintSize() {
            modal.querySelectorAll('.ir-prefs-size-opt').forEach(function (b) {
                var on = b.getAttribute('data-size') === _sizeSel;
                b.style.background = on ? 'rgba(244,196,48,.16)' : 'rgba(255,255,255,.05)';
                b.style.borderColor = on ? '#f4c430' : 'rgba(255,255,255,.15)';
                b.style.color = on ? '#f4c430' : '#fff';
            });
        }
        modal.querySelectorAll('.ir-prefs-size-opt').forEach(function (b) {
            b.addEventListener('click', function () { _sizeSel = b.getAttribute('data-size'); _paintSize(); });
        });
        _paintSize();

        var close = function () { if (modal.parentNode) modal.remove(); };
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
        modal.querySelector('#ir-prefs-cancel').addEventListener('click', close);
        modal.querySelector('#ir-prefs-save').addEventListener('click', function () {
            var p = _userPrefs();
            p.hideRatePill       = modal.querySelector('#ir-prefs-hidepill').checked;
            p.hidePostPlayback   = modal.querySelector('#ir-prefs-hidepostplay').checked;
            _saveUserPrefs(p);
            // [v1.6.2] Apply the per-device rating size immediately.
            try {
                localStorage.setItem('startrack_user_size', _sizeSel);
                applyRatingSize();
            } catch (e) {}
            // Persist privacy server-side so it applies on every browser.
            var hm = !!(modal.querySelector('#ir-prefs-hidemember') && modal.querySelector('#ir-prefs-hidemember').checked);
            var hf = !!(modal.querySelector('#ir-prefs-hidefollow') && modal.querySelector('#ir-prefs-hidefollow').checked);
            var hg = !!(modal.querySelector('#ir-prefs-hidefollowing') && modal.querySelector('#ir-prefs-hidefollowing').checked);
            var hs = !!(modal.querySelector('#ir-prefs-hidestats') && modal.querySelector('#ir-prefs-hidestats').checked);
            var ha = !!(modal.querySelector('#ir-prefs-hideactivity') && modal.querySelector('#ir-prefs-hideactivity').checked);
            apiSetPrivacy(hm, hf, hg, hs, ha);
            if (selectedLang && selectedLang !== curLang) {
                window.StarTrackSetLanguage(selectedLang);
            }
            close();
            try { _lastId = '__force_rerun__'; checkNav(); } catch (e) {}
        });
    }

    // ══════════════════════════════════════════════════════════════════
    // Admin config page wiring (lives here, not in configPage.html,
    // because Jellyfin's SPA loader strips inline <script> tags from
    // plugin config pages. widget.js is injected globally via the
    // ScriptInjectionMiddleware on every page load — admin included —
    // so it's the reliable place for this logic.
    // ══════════════════════════════════════════════════════════════════

    var STARTRACK_PLUGIN_ID = 'a8b5e2f3-4c1d-4e8a-b2f9-6d3c7e1a5b2f';
    var _adminEn = null, _adminTr = null;
    var _adminCachedConfig = null;
    var _adminLocalDirty = false;
    var _adminLastKnownPage = null;

    function _adminLog() {
        try { console.log.apply(console, ['[StarTrack admin]'].concat([].slice.call(arguments))); } catch (e) {}
    }

    function _adminPickKey(c, pascal) {
        if (c == null) return undefined;
        if (pascal in c) return c[pascal];
        var camel = pascal.charAt(0).toLowerCase() + pascal.slice(1);
        if (camel in c) return c[camel];
        return undefined;
    }

    function _adminSetCheckbox(el, val) {
        if (!el) return;
        el.checked = !!val;
    }

    function _adminFillForm(c) {
        if (!c) return;
        _adminLog('fillForm:', c);
        var root = document.querySelector('#StarTrackConfigPage');
        if (!root) return;
        var lang = root.querySelector('#stLanguage');
        if (lang) {
            var override = null;
            try { override = localStorage.getItem('startrack_lang'); } catch (e) {}
            lang.value = override || _adminPickKey(c, 'Language') || 'en';
        }
        _adminSetCheckbox(root.querySelector('#stHideRecentButton'),        _adminPickKey(c, 'HideRecentButton'));
        _adminSetCheckbox(root.querySelector('#stHideLetterboxdButton'),    _adminPickKey(c, 'HideLetterboxdButton'));
        _adminSetCheckbox(root.querySelector('#stHideExternalSyncButton'), _adminPickKey(c, 'HideExternalSyncButton'));
        var traktId = root.querySelector('#stTraktClientId');
        if (traktId) traktId.value = _adminPickKey(c, 'TraktClientId') || '';
        var traktSecret = root.querySelector('#stTraktClientSecret');
        if (traktSecret) traktSecret.value = _adminPickKey(c, 'TraktClientSecret') || '';
        var simklId = root.querySelector('#stSimklClientId');
        if (simklId) simklId.value = _adminPickKey(c, 'SimklClientId') || '';
        var simklSecret = root.querySelector('#stSimklClientSecret');
        if (simklSecret) simklSecret.value = _adminPickKey(c, 'SimklClientSecret') || '';
        var rbv = root.querySelector('#stRateButtonVisibility');
        if (rbv) {
            var rv = _adminPickKey(c, 'RateButtonVisibility');
            if (rv !== 'everywhere' && rv !== 'detail' && rv !== 'never') rv = _adminPickKey(c, 'RateButtonOnlyInMediaItem') ? 'detail' : 'everywhere';
            rbv.value = rv;
        }
        _adminSetCheckbox(root.querySelector('#stReplaceMediaDetails'),     _adminPickKey(c, 'ReplaceMediaDetailsRating'));
        _adminSetCheckbox(root.querySelector('#stReplaceMediaBar'),         _adminPickKey(c, 'ReplaceMediaBarRating'));
        _adminSetCheckbox(root.querySelector('#stReplaceMediaBarEnhanced'), _adminPickKey(c, 'ReplaceMediaBarEnhancedRating'));
        _adminSetCheckbox(root.querySelector('#stShowRatingsOnPosters'),    _adminPickKey(c, 'ShowRatingsOnPosters'));
        var posSel = root.querySelector('#stPosterPosition');
        if (posSel) posSel.value = _adminPickKey(c, 'PosterRatingPosition') || 'top-right';
        var mrl = root.querySelector('#stMaxReviewLength');
        if (mrl) mrl.value = _adminPickKey(c, 'MaxReviewLength') || 10000;
        _adminSetCheckbox(root.querySelector('#stCompactMediaBadge'), _adminPickKey(c, 'CompactMediaBadge'));
        var rdm = root.querySelector('#stRatingDisplayMode');
        if (rdm) { var v = _adminPickKey(c, 'RatingDisplayMode'); rdm.value = (v === 'both' || v === 'ten') ? v : 'stars'; }
        _adminSetCheckbox(root.querySelector('#stMirrorToNativeRating'), _adminPickKey(c, 'MirrorToNativeRating'));
        _adminSetCheckbox(root.querySelector('#stRetainUnmatchedLetterboxdRows'), _adminPickKey(c, 'RetainUnmatchedLetterboxdRows'));
        var fsUrl = root.querySelector('#stFlareSolverrUrl');
        if (fsUrl) fsUrl.value = _adminPickKey(c, 'FlareSolverrUrl') || '';
        var rsz = root.querySelector('#stRatingSize');
        if (rsz) rsz.value = _adminPickKey(c, 'RatingSize') || 'normal';
        _adminSetCheckbox(root.querySelector('#stPostPlaybackPopup'),    _adminPickKey(c, 'PostPlaybackRatingPopup'));
        _adminSetCheckbox(root.querySelector('#stLogWatchesToDiary'),   _adminPickKey(c, 'LogWatchesToDiary'));
        _adminSetCheckbox(root.querySelector('#stLogDiaryOnRating'),   _adminPickKey(c, 'LogDiaryOnRating'));
        _adminSetCheckbox(root.querySelector('#stCommunityRecentMode'),  _adminPickKey(c, 'CommunityRecentMode'));

        // Hidden views come through as a comma-separated string. Check
        // the corresponding tick boxes (one per view).
        var raw = _adminPickKey(c, 'HiddenOverlayViews') || '';
        var hiddenSet = {};
        String(raw).split(',').forEach(function (v) {
            var t = v.trim().toLowerCase();
            if (t) hiddenSet[t] = true;
        });
        root.querySelectorAll('.st-cb[data-view]').forEach(function (cb) {
            var v = (cb.getAttribute('data-view') || '').toLowerCase();
            cb.checked = !!hiddenSet[v];
        });
    }

    function _adminReadForm(existing) {
        var root = document.querySelector('#StarTrackConfigPage');
        var c = Object.assign({}, existing || {});
        if (!root) return c;
        c.Language                  = root.querySelector('#stLanguage') ? root.querySelector('#stLanguage').value : 'en';
        c.HideRecentButton          = !!(root.querySelector('#stHideRecentButton')         && root.querySelector('#stHideRecentButton').checked);
        c.HideLetterboxdButton      = !!(root.querySelector('#stHideLetterboxdButton')     && root.querySelector('#stHideLetterboxdButton').checked);
        c.HideExternalSyncButton    = !!(root.querySelector('#stHideExternalSyncButton')   && root.querySelector('#stHideExternalSyncButton').checked);
        var _traktId = root.querySelector('#stTraktClientId');
        if (_traktId) c.TraktClientId = _traktId.value || '';
        var _traktSecret = root.querySelector('#stTraktClientSecret');
        if (_traktSecret) c.TraktClientSecret = _traktSecret.value || '';
        var _simklId = root.querySelector('#stSimklClientId');
        if (_simklId) c.SimklClientId = _simklId.value || '';
        var _simklSecret = root.querySelector('#stSimklClientSecret');
        if (_simklSecret) c.SimklClientSecret = _simklSecret.value || '';
        var _rbv = root.querySelector('#stRateButtonVisibility');
        if (_rbv) {
            c.RateButtonVisibility = (_rbv.value === 'detail' || _rbv.value === 'never') ? _rbv.value : 'everywhere';
            c.RateButtonOnlyInMediaItem = c.RateButtonVisibility !== 'everywhere';
        }
        c.ReplaceMediaDetailsRating     = !!(root.querySelector('#stReplaceMediaDetails')     && root.querySelector('#stReplaceMediaDetails').checked);
        c.ReplaceMediaBarRating         = !!(root.querySelector('#stReplaceMediaBar')         && root.querySelector('#stReplaceMediaBar').checked);
        c.ReplaceMediaBarEnhancedRating = !!(root.querySelector('#stReplaceMediaBarEnhanced') && root.querySelector('#stReplaceMediaBarEnhanced').checked);
        c.ShowRatingsOnPosters          = !!(root.querySelector('#stShowRatingsOnPosters')    && root.querySelector('#stShowRatingsOnPosters').checked);
        var _pos = root.querySelector('#stPosterPosition');
        if (_pos) c.PosterRatingPosition = _pos.value || 'top-right';
        var _mrl = root.querySelector('#stMaxReviewLength');
        if (_mrl) { var _mrlN = parseInt(_mrl.value, 10); c.MaxReviewLength = isNaN(_mrlN) ? 10000 : Math.min(10000, Math.max(1, _mrlN)); }
        c.CompactMediaBadge = !!(root.querySelector('#stCompactMediaBadge') && root.querySelector('#stCompactMediaBadge').checked);
        var _rdm = root.querySelector('#stRatingDisplayMode');
        if (_rdm) c.RatingDisplayMode = (_rdm.value === 'both' || _rdm.value === 'ten') ? _rdm.value : 'stars';
        c.MirrorToNativeRating = !!(root.querySelector('#stMirrorToNativeRating') && root.querySelector('#stMirrorToNativeRating').checked);
        c.RetainUnmatchedLetterboxdRows = !!(root.querySelector('#stRetainUnmatchedLetterboxdRows') && root.querySelector('#stRetainUnmatchedLetterboxdRows').checked);
        var _fs = root.querySelector('#stFlareSolverrUrl');
        if (_fs) c.FlareSolverrUrl = (_fs.value || '').trim();
        var _rsz = root.querySelector('#stRatingSize');
        if (_rsz) c.RatingSize = (_rsz.value === 'large' || _rsz.value === 'largetv') ? _rsz.value : 'normal';
        c.PostPlaybackRatingPopup   = !!(root.querySelector('#stPostPlaybackPopup')    && root.querySelector('#stPostPlaybackPopup').checked);
        c.LogWatchesToDiary         = !!(root.querySelector('#stLogWatchesToDiary')   && root.querySelector('#stLogWatchesToDiary').checked);
        c.LogDiaryOnRating          = !!(root.querySelector('#stLogDiaryOnRating')    && root.querySelector('#stLogDiaryOnRating').checked);
        c.CommunityRecentMode       = !!(root.querySelector('#stCommunityRecentMode')  && root.querySelector('#stCommunityRecentMode').checked);

        // Hidden views — collect every st-cb[data-view] that's checked and
        // serialize to the comma string format the server expects.
        var hidden = [];
        root.querySelectorAll('.st-cb[data-view]').forEach(function (cb) {
            if (cb.checked) {
                var v = (cb.getAttribute('data-view') || '').toLowerCase();
                if (v) hidden.push(v);
            }
        });
        c.HiddenOverlayViews = hidden.join(',');
        return c;
    }

    function _adminGetClient() {
        return window.ApiClient ||
            (window.connectionManager && window.connectionManager.currentApiClient && window.connectionManager.currentApiClient()) ||
            null;
    }

    function _adminLoadSettings(attempt) {
        attempt = attempt || 0;
        var client = _adminGetClient();
        var cache = function (c) { _adminCachedConfig = c; _adminFillForm(c); return c; };
        if (!client || typeof client.getPluginConfiguration !== 'function') {
            var auth = getAuth();
            if (!auth) {
                if (attempt < 10) return new Promise(function (res) { setTimeout(res, 500); }).then(function () { return _adminLoadSettings(attempt + 1); });
                _adminLog('giving up — ApiClient never initialised');
                return Promise.resolve();
            }
            return fetch(_ST_BASE + '/Plugins/StarTrack/AdminConfig', { headers: { Authorization: auth } })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(cache)
                .catch(function (e) { _adminLog('AdminConfig fetch failed', e); });
        }
        return client.getPluginConfiguration(STARTRACK_PLUGIN_ID)
            .then(cache)
            .catch(function (e) { _adminLog('getPluginConfiguration failed', e); });
    }

    function _adminSaveSettings(ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        var root = document.querySelector('#StarTrackConfigPage');
        var s = root && root.querySelector('#stSaveStatus');
        var markOk = function () {
            _adminCachedConfig = _adminReadForm(_adminCachedConfig);
            _adminLocalDirty = false;
            if (s) { s.style.opacity = '1'; s.style.color = '#52b54b'; s.textContent = '\u2713 Saved'; setTimeout(function () { s.style.opacity = '0'; }, 2000); }
        };
        var markErr = function (msg) { if (s) { s.style.opacity = '1'; s.style.color = '#ff8080'; s.textContent = '\u2717 ' + (msg || 'Save failed'); } };

        // Keep the admin's chosen language visible immediately
        try {
            var chosen = root && root.querySelector('#stLanguage') && root.querySelector('#stLanguage').value;
            if (chosen) localStorage.setItem('startrack_lang', chosen);
        } catch (e) {}

        var client = _adminGetClient();
        if (client && typeof client.updatePluginConfiguration === 'function' && typeof client.getPluginConfiguration === 'function') {
            client.getPluginConfiguration(STARTRACK_PLUGIN_ID).then(function (existing) {
                var body = _adminReadForm(existing);
                return client.updatePluginConfiguration(STARTRACK_PLUGIN_ID, body);
            }).then(markOk).catch(function (err) { markErr(err && err.message); });
        } else {
            var auth = getAuth(); if (!auth) { markErr('No auth'); return false; }
            var body = _adminReadForm(null);
            fetch(_ST_BASE + '/Plugins/StarTrack/AdminConfig', {
                method: 'POST',
                headers: { Authorization: auth, 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            }).then(function (r) { return r.ok ? markOk() : markErr('HTTP ' + r.status); }).catch(function (e) { markErr(e.message); });
        }
        return false;
    }

    function _adminCurrentLang() {
        try { var ls = localStorage.getItem('startrack_lang'); if (ls) return ls; } catch (e) {}
        var root = document.querySelector('#StarTrackConfigPage');
        var sel = root && root.querySelector('#stLanguage');
        return (sel && sel.value) || 'en';
    }

    function _adminLoadTranslations(lang) {
        return Promise.resolve().then(function () {
            if (_adminEn) return null;
            return fetch(_trUrl('en')).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { _adminEn = j || {}; });
        }).then(function () {
            if (lang === 'en') { _adminTr = _adminEn; return; }
            return fetch(_trUrl(lang)).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j) _adminTr = j; });
        }).catch(function () { _adminTr = _adminEn; });
    }

    function _adminTranslatePage() {
        if (!_adminEn) { _adminLog('translate skipped: _adminEn not loaded'); return; }
        var active = _adminTr || _adminEn;
        var nodes = document.querySelectorAll('#StarTrackConfigPage [data-tr]');
        var hit = 0, miss = 0;
        nodes.forEach(function (el) {
            var english = el.getAttribute('data-tr');
            if (!english) return;
            var found = false;
            for (var k in _adminEn) {
                if (_adminEn[k] === english) {
                    el.textContent = active[k] || english;
                    found = true; hit++;
                    break;
                }
            }
            if (!found) miss++;
        });
        _adminLog('translated', hit, 'hit,', miss, 'miss, total', nodes.length);
    }

    function _adminLoadStats() {
        var auth = getAuth(); if (!auth) return;
        var el = document.getElementById('irStats');
        if (!el) return;
        fetch(_ST_BASE + '/Plugins/StarTrack/Stats', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (!d || !el) return;
                el.innerHTML = '<b>' + d.totalRatings + '</b> total rating' + (d.totalRatings !== 1 ? 's' : '') +
                    ' across <b>' + d.totalItems + '</b> item' + (d.totalItems !== 1 ? 's' : '');
            })
            .catch(function () {});
    }

    // ── Admin: set up Letterboxd sync on behalf of any user ────────────────
    // Renders one row per Jellyfin user with their current Letterboxd link
    // (if any). Saving posts to the elevated AdminSettings endpoint, which
    // both stores the username and runs an immediate sync.

    function _adminLoadLetterboxdUsers() {
        var auth = getAuth(); if (!auth) return;
        var el = document.getElementById('stLetterboxdUsers');
        if (!el) return;
        fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/AdminUsers', { headers: { Authorization: auth } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (list) { _adminRenderLetterboxdUsers(list || []); })
            .catch(function () {
                if (el) el.textContent = tr('cfg.lb_users_load_failed', null, 'Could not load users.');
            });
    }

    function _adminRenderLetterboxdUsers(list) {
        var el = document.getElementById('stLetterboxdUsers');
        if (!el) return;
        if (!list.length) {
            el.textContent = tr('cfg.lb_no_users', null, 'No users found.');
            return;
        }
        var rows = list.map(function (u) {
            return '<tr data-user-id="' + esc(u.userId) + '">' +
                '<td>' + esc(u.userName) + '</td>' +
                '<td><input type="text" class="st-lb-username" value="' + esc(u.username || '') + '" placeholder="letterboxd username"></td>' +
                '<td><input type="checkbox" class="st-cb st-lb-autosync"' + (u.enableAutoSync ? ' checked' : '') + '></td>' +
                '<td><button type="button" class="st-lb-save">' + tr('cfg.lb_save_sync', null, 'Save & Sync') + '</button> ' +
                    '<button type="button" class="st-lb-save st-lb-fullsync" style="background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(244,196,48,.55)" title="' + esc(tr('cfg.lb_fullsync_tip', null, 'Import this user’s entire Letterboxd history: every rating, including films rated but never logged, and every diary entry. Safe to run again.')) + '">' + tr('cfg.lb_fullsync', null, '⟳ Sync everything') + '</button></td>' +
                '<td class="st-lb-status"></td>' +
                '</tr>';
        }).join('');
        el.innerHTML =
            '<table class="st-lb-table"><thead><tr>' +
            '<th>' + tr('cfg.lb_col_user', null, 'User') + '</th>' +
            '<th>' + tr('cfg.lb_col_username', null, 'Letterboxd username') + '</th>' +
            '<th>' + tr('cfg.lb_col_autosync', null, 'Auto-sync') + '</th>' +
            '<th></th><th></th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table>';
    }

    // Admin-triggered "Sync everything" for one user, via the elevated routes.
    // Same narration as the user-facing button, written into the row's status cell.
    function _adminFullSyncLetterboxdUser(row, btn) {
        var userId = row.getAttribute('data-user-id');
        var status = row.querySelector('.st-lb-status');
        var say = function (t, kind) { if (status) { status.textContent = t; status.style.color = kind === 'err' ? '#ff8080' : kind === 'ok' ? '#52b54b' : 'rgba(255,255,255,.6)'; } };
        var auth = getAuth(); if (!auth) return;
        btn.disabled = true;
        say(tr('lb.full_starting', null, 'Reading your whole Letterboxd profile…'), '');
        fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/FullSync/' + userId, { method: 'POST', headers: { Authorization: auth } })
            .then(function (r) {
                if (r.status === 400) return r.text().then(function (t) { say('✗ ' + t, 'err'); btn.disabled = false; return null; });
                if (!r.ok && r.status !== 409) { say(tr('lb.full_failed_start', null, 'Could not start the full sync. Is a Letterboxd username saved?'), 'err'); btn.disabled = false; return null; }
                var ticks = 0;
                var poll = function () {
                    fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/FullSyncStatus/' + userId, { headers: { Authorization: auth }, cache: 'no-store' })
                        .then(function (r2) { return r2.ok ? r2.json() : null; })
                        .then(function (p) {
                            if (p && p.running) {
                                var pages = p.pagesTotal ? ' — ' + tr('lb.full_pages', { done: p.pagesDone, total: p.pagesTotal }, 'page {done} of {total}') : '';
                                say(tr('lb.full_running', { phase: p.phase || '' }, 'Syncing: {phase}') + pages, '');
                                if (++ticks < 600) return setTimeout(poll, 2000);
                            }
                            btn.disabled = false;
                            if (!p || p.error || (p.result && p.result.error)) { say('✗ ' + ((p && (p.error || (p.result && p.result.error))) || tr('lb.full_failed', null, 'Full sync failed.')), 'err'); return; }
                            var res = p.result || {};
                            say('✓ ' + tr('lb.full_done', { ratings: p.ratingsFound || 0, diary: p.diaryFound || 0, imported: res.imported || 0, updated: res.updated || 0, unmatched: res.unmatched || 0, watchlist: res.watchlistAdded || 0, likes: res.likesAdded || 0 },
                                '{ratings} ratings and {diary} diary entries on Letterboxd — {imported} imported, {updated} updated, {unmatched} not in library; watchlist +{watchlist}, likes +{likes}') +
                                (p.warning ? ' ⚠ ' + p.warning : ''), p.warning ? 'warn' : 'ok');
                        }).catch(function () { btn.disabled = false; });
                };
                setTimeout(poll, 1500);
                return null;
            }).catch(function () { say(tr('lb.full_failed', null, 'Full sync failed.'), 'err'); btn.disabled = false; });
    }

    function _adminSaveLetterboxdUser(row) {
        var userId = row.getAttribute('data-user-id');
        var usernameInput = row.querySelector('.st-lb-username');
        var autoSyncInput = row.querySelector('.st-lb-autosync');
        var saveBtn = row.querySelector('.st-lb-save');
        var status = row.querySelector('.st-lb-status');
        var auth = getAuth();
        if (!userId || !auth) return;

        var username = usernameInput ? usernameInput.value.trim() : '';
        var enableAutoSync = !!(autoSyncInput && autoSyncInput.checked);

        var show = function (msg, ok) {
            if (!status) return;
            status.style.color = ok ? '#52b54b' : '#ff8080';
            status.textContent = msg;
        };

        if (saveBtn) saveBtn.disabled = true;
        show(tr('cfg.lb_saving', null, 'Saving…'), true);

        fetch(_ST_BASE + '/Plugins/StarTrack/Letterboxd/AdminSettings/' + encodeURIComponent(userId), {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: username, enableAutoSync: enableAutoSync })
        })
            .then(function (r) {
                if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
                return r.json();
            })
            .then(function (result) {
                if (!username) { show('✓ ' + tr('cfg.lb_cleared', null, 'Cleared'), true); return; }
                if (result && result.error) { show('✗ ' + result.error, false); return; }
                var n = (result && (result.imported + result.updated)) || 0;
                show('✓ ' + n + ' ' + tr('cfg.lb_synced', null, 'ratings synced'), true);
            })
            .catch(function (e) { show('✗ ' + (e && e.message || 'Failed'), false); })
            .finally(function () { if (saveBtn) saveBtn.disabled = false; });
    }

    // ── Self-check ────────────────────────────────────────────────────────
    //
    // Answers "why isn't StarTrack showing up" in one click. The server half
    // reports what it did; the two checks below are ones ONLY the browser can
    // answer, and they are the two a maintainer always ends up asking for by
    // hand in an issue thread:
    //
    //   scriptTagPresent — is the <script> actually in the page's HTML? If not,
    //     the server never injected, and no amount of browser debugging helps.
    //   widgetExecuted   — did it then RUN? A tag that is present but did not
    //     execute means the request was blocked, and the usual culprit is a
    //     content blocker matching "Track" in the URL path.
    //
    // Those two split the problem cleanly in half, which is exactly the question
    // that takes days to resolve over issue comments.
    function _adminRunSelfCheck(page) {
        var out = page.querySelector('#stSelfCheckResults');
        var raw = page.querySelector('#stSelfCheckRaw');
        var rawText = page.querySelector('#stSelfCheckRawText');
        if (!out) return;
        out.innerHTML = '<div style="color:rgba(255,255,255,.6);font-size:.85em">' +
                        esc(tr('selfcheck.running', null, 'Checking…')) + '</div>';

        var auth = getAuth();
        if (!auth) {
            out.innerHTML = '<div style="color:#ff8080;font-size:.85em">' +
                            esc(tr('selfcheck.noauth', null, 'Not signed in — reload the dashboard and try again.')) + '</div>';
            return;
        }

        fetch(_ST_BASE + '/Plugins/StarTrack/SelfCheck', { headers: { Authorization: auth }, cache: 'no-store' })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (!d) {
                    // A 404 here is itself the answer, and the most important one
                    // the tool can give: the plugin is installed but not running,
                    // which on a manual install usually means the wrong build.
                    out.innerHTML =
                        '<div style="color:#ff8080;font-size:.88em;line-height:1.6">' +
                        esc(tr('selfcheck.notrunning', null,
                            'StarTrack did not answer. The plugin is installed but not running — on a manual install this almost always means the downloaded build does not match your Jellyfin version. Check Dashboard → Plugins: anything other than "Active" is the cause.')) +
                        '</div>';
                    return;
                }

                var checks = (d.checks || []).slice();

                // ---- browser-side halves ----
                var tag = document.querySelector('script[src*="/Plugins/StarTrack/Widget"]');
                checks.push({
                    id: 'scriptTagPresent',
                    label: tr('selfcheck.tag', null, 'Script tag present in this page'),
                    ok: !!tag,
                    detail: tag
                        ? tag.getAttribute('src')
                        : tr('selfcheck.tag_missing', null,
                            'Not in the HTML. The server did not inject it — this is a server-side problem, not a browser one. A reverse proxy or CDN caching index.html is the usual cause.')
                });

                // If this code is running, the widget ran — it lives in the same
                // file. Stated explicitly because it is the half that rules a
                // content blocker in or out.
                checks.push({
                    id: 'widgetExecuted',
                    label: tr('selfcheck.exec', null, 'Widget script executed here'),
                    ok: true,
                    detail: tr('selfcheck.exec_ok', null,
                        'Yes — this panel is drawn by the widget itself. If ratings still do not appear on media pages, it is not being blocked.')
                });

                // Stale-cache check: compare the token this page loaded against
                // the one the server is serving now.
                if (tag && d.widgetToken) {
                    var loaded = (tag.getAttribute('src').split('v=')[1] || '').trim();
                    var fresh  = loaded === d.widgetToken;
                    checks.push({
                        id: 'tokenFresh',
                        label: tr('selfcheck.cache', null, 'Browser is running the current widget'),
                        ok: fresh,
                        detail: fresh
                            ? tr('selfcheck.cache_ok', null, 'Up to date.')
                            : tr('selfcheck.cache_stale', { loaded: loaded, server: d.widgetToken },
                                'This page loaded an older widget ({loaded}) than the server has ({server}). Reload with Ctrl+Shift+R. Recently-changed settings may appear to do nothing until you do.')
                    });
                }

                out.innerHTML = checks.map(function (c) {
                    // Server-side rows carry English labels; translate by id.
                    // Details stay as sent — they are diagnostic text with
                    // paths and versions, and go into bug reports verbatim.
                    c.label = tr('selfcheck.row.' + c.id, null, c.label);
                    var mark  = c.ok ? '✓' : '✕';
                    var col   = c.ok ? '#52b54b' : '#ff8080';
                    return '<div style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-top:1px solid rgba(255,255,255,.06)">' +
                               '<span style="color:' + col + ';font-weight:700;flex:0 0 auto">' + mark + '</span>' +
                               '<span style="flex:1;min-width:0">' +
                                   '<div style="color:#fff;font-size:.88em">' + esc(c.label) + '</div>' +
                                   '<div style="color:rgba(255,255,255,.55);font-size:.78em;margin-top:2px;word-break:break-word">' + esc(c.detail || '') + '</div>' +
                               '</span>' +
                           '</div>';
                }).join('');

                if (raw && rawText) {
                    raw.style.display = '';
                    rawText.value = JSON.stringify({
                        version: d.version, framework: d.framework, baseUrl: d.baseUrl,
                        widgetToken: d.widgetToken, webPath: d.webPath, lastError: d.lastError,
                        userAgent: navigator.userAgent,
                        checks: checks.map(function (c) { return { id: c.id, ok: c.ok, detail: c.detail }; })
                    }, null, 2);
                }
            })
            .catch(function (e) {
                out.innerHTML = '<div style="color:#ff8080;font-size:.85em">' +
                                esc(tr('selfcheck.failed', null, 'Self-check failed: ') + (e && e.message ? e.message : 'network error')) + '</div>';
            });
    }

    function _adminWireInstance(page) {
        if (!page || page.dataset.stWired === '1') return;
        page.dataset.stWired = '1';
        _adminLog('wiring config page instance', page);

        var form = page.querySelector('#starTrackSettingsForm');
        if (form) {
            form.addEventListener('submit', _adminSaveSettings);
            form.addEventListener('change', function () { _adminLocalDirty = true; });
            form.addEventListener('input',  function () { _adminLocalDirty = true; });
        }

        var selfCheckBtn = page.querySelector('#stRunSelfCheck');
        if (selfCheckBtn) selfCheckBtn.addEventListener('click', function () { _adminRunSelfCheck(page); });

        // External Sync credentials form — saves via the same handler, but shows its own status badge.
        var esForm = page.querySelector('#starTrackExternalSyncForm');
        if (esForm) {
            esForm.addEventListener('submit', function (ev) {
                if (ev && ev.preventDefault) ev.preventDefault();
                var s = page.querySelector('#stEsSaveStatus');
                var markOk = function () {
                    _adminCachedConfig = _adminReadForm(_adminCachedConfig);
                    _adminLocalDirty = false;
                    if (s) { s.style.opacity = '1'; s.style.color = '#52b54b'; s.textContent = '✓ Saved'; setTimeout(function () { s.style.opacity = '0'; }, 2000); }
                };
                var markErr = function (msg) {
                    if (s) { s.style.opacity = '1'; s.style.color = '#ff8080'; s.textContent = '✗ ' + (msg || 'Save failed'); setTimeout(function () { s.style.opacity = '0'; }, 3000); }
                };
                var client = _adminGetClient();
                if (client && typeof client.updatePluginConfiguration === 'function' && typeof client.getPluginConfiguration === 'function') {
                    client.getPluginConfiguration(STARTRACK_PLUGIN_ID).then(function (existing) {
                        var body = _adminReadForm(existing);
                        return client.updatePluginConfiguration(STARTRACK_PLUGIN_ID, body);
                    }).then(markOk).catch(function (err) { markErr(err && err.message); });
                } else {
                    var auth = getAuth(); if (!auth) { markErr('No auth'); return; }
                    var body = _adminReadForm(null);
                    fetch(_ST_BASE + '/Plugins/StarTrack/AdminConfig', {
                        method: 'POST',
                        headers: { Authorization: auth, 'Content-Type': 'application/json' },
                        body: JSON.stringify(body)
                    }).then(function (r) { if (r.ok) markOk(); else markErr('HTTP ' + r.status); })
                      .catch(function (e) { markErr(e && e.message); });
                }
            });
            esForm.addEventListener('change', function () { _adminLocalDirty = true; });
            esForm.addEventListener('input',  function () { _adminLocalDirty = true; });
        }

        var langSel = page.querySelector('#stLanguage');
        if (langSel) {
            langSel.addEventListener('change', function () {
                try { localStorage.setItem('startrack_lang', langSel.value); } catch (e) {}
                _adminLoadTranslations(langSel.value).then(_adminTranslatePage);
            });
        }

        // [v1.6.4] (#12, damientkyt) One-shot backfill of existing ratings into the
        // native field. Explicit admin action; independent of the mirror toggle.
        var backfillBtn = page.querySelector('#stBackfillNative');
        if (backfillBtn) {
            backfillBtn.addEventListener('click', function () {
                var st = page.querySelector('#stBackfillStatus');
                var show = function (msg, ok) { if (st) { st.style.opacity = '1'; st.style.color = ok ? '#52b54b' : '#ff8080'; st.textContent = msg; } };
                var auth = getAuth();
                if (!auth) { show('✗ ' + tr('cfg.backfill_no_auth', null, 'Not signed in'), false); return; }
                backfillBtn.disabled = true;
                show(tr('cfg.backfill_running', null, 'Backfilling…'), true);
                fetch(_ST_BASE + '/Plugins/StarTrack/BackfillNativeRatings', { method: 'POST', headers: { Authorization: auth } })
                    .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
                    .then(function (res) {
                        var n = (res && res.written) || 0;
                        show('✓ ' + n + ' ' + tr('cfg.backfill_done', null, 'ratings written to the native field'), true);
                    })
                    .catch(function (e) { show('✗ ' + (e && e.message || 'Failed'), false); })
                    .finally(function () { backfillBtn.disabled = false; });
            });
        }

        // Delegated: the per-user Letterboxd rows are rendered dynamically
        // by _adminRenderLetterboxdUsers, so the buttons don't exist yet
        // when this instance is first wired.
        var lbContainer = page.querySelector('#stLetterboxdUsers');
        if (lbContainer) {
            lbContainer.addEventListener('click', function (ev) {
                var btn = ev.target.closest('.st-lb-save');
                if (!btn) return;
                var row = btn.closest('tr[data-user-id]');
                if (!row) return;
                if (btn.classList.contains('st-lb-fullsync')) { _adminFullSyncLetterboxdUser(row, btn); return; }
                _adminSaveLetterboxdUser(row);
            });
        }
    }

    function _adminTick() {
        var page = document.querySelector('#StarTrackConfigPage');
        if (!page) { _adminLastKnownPage = null; return; }
        if (page !== _adminLastKnownPage) {
            _adminLastKnownPage = page;
            _adminLocalDirty = false;
            _adminLog('new page element detected');
            _adminWireInstance(page);
            _adminLoadTranslations(_adminCurrentLang()).then(_adminTranslatePage);
            _adminLoadSettings();
            _adminLoadStats();
            _adminLoadLetterboxdUsers();
        } else if (_adminCachedConfig && !_adminLocalDirty) {
            // Reassert cached state — protects against Jellyfin or theme
            // scripts that silently clear the checkboxes after render.
            _adminFillForm(_adminCachedConfig);
        }
    }

    if (!window.__starTrackAdminPollerInstalled) {
        window.__starTrackAdminPollerInstalled = true;
        setInterval(_adminTick, 500);
        _adminLog('global poller installed (from widget.js)');
    }
    _adminTick();

})();
