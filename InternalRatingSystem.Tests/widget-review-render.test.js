'use strict';

// Rendering a stored review (Letterboxd-style formatting) in the widget.
// Run: node InternalRatingSystem.Tests/widget-review-render.test.js
//
// A review is text a member typed, and other members see it, so the one
// property that matters most is that nothing but Letterboxd's own tags
// (b, strong, i, em, blockquote, a href) ever becomes markup.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const widgetPath = path.join(__dirname, '..', 'InternalRatingSystem', 'Web', 'widget.js');
const source = fs.readFileSync(widgetPath, 'utf8');

function extractFunction(name) {
    const marker = `function ${name}(`;
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, `${name} must exist`);
    const bodyStart = source.indexOf('{', start);
    let depth = 0;
    for (let i = bodyStart; i < source.length; i++) {
        if (source[i] === '{') depth++;
        if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error(`Could not find the end of ${name}`);
}

const simple = source.match(/var _REV_SIMPLE = \{[^}]*\};/);
assert.ok(simple, '_REV_SIMPLE must exist');

// esc() in the widget goes through the DOM; this is the same mapping.
const context = {
    esc: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    tr: (_k, _v, fallback) => fallback,
    getUserId: () => 'aaaa-bbbb',
    _wireSpoilers: () => {},
};
vm.createContext(context);
vm.runInContext(simple[0] + '\n' + extractFunction('reviewHtml') + '\n' + extractFunction('reviewSnippet') + '\n' + extractFunction('_isMe') + '\n' +
    extractFunction('reviewBlock') + '\nthis.reviewHtml = reviewHtml; this.reviewBlock = reviewBlock; this._isMe = _isMe;', context);
const { reviewHtml, reviewBlock, _isMe } = context;

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok - ' + name); }

test('formatting tags render', () => {
    assert.equal(reviewHtml('<b>bold</b> <i>it</i> <strong>s</strong> <em>e</em>'),
        '<b>bold</b> <i>it</i> <strong>s</strong> <em>e</em>');
});

test('line breaks become <br>, but not around a quote', () => {
    assert.equal(reviewHtml('one\ntwo\n\n<blockquote>q</blockquote>\n\nthree'),
        'one<br>two<blockquote>q</blockquote>three');
});

test('an http(s) link renders, opening safely in a new tab', () => {
    assert.equal(reviewHtml('<a href="https://example.com/x?a=1&b=2">here</a>'),
        '<a href="https://example.com/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer nofollow ugc">here</a>');
});

test('script and event handlers stay text', () => {
    const out = reviewHtml('<script>alert(1)</script><img src=x onerror=alert(1)><b onclick="x()">t</b>');
    // Not one of these is a Letterboxd tag (a <b> with attributes included),
    // so nothing at all may come out as markup.
    assert.ok(!out.includes('<'), out);
});

test('javascript: and data: links are refused', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', ' javascript:alert(1)', 'JaVaScRiPt:alert(1)']) {
        const out = reviewHtml('<a href="' + bad + '">x</a>');
        assert.ok(!out.includes('<a '), bad + ' -> ' + out);
    }
});

// Every <a> that comes out must be exactly href + target + rel, with an href
// that holds no raw quote: then nothing typed can become another attribute.
const SAFE_A = /^<a href="https?:\/\/[^"<>]*" target="_blank" rel="noopener noreferrer nofollow ugc">$/;
function anchorsAreSafe(out) {
    for (const tag of out.match(/<a\b[^>]*>/g) || []) assert.match(tag, SAFE_A, out);
}

test('a quote cannot break out of the href', () => {
    for (const attempt of [
        '<a href="https://a.com/"onmouseover="alert(1)">x</a>',
        '<a href="https://a.com/&quot;onmouseover=alert(1)">x</a>',
        "<a href='https://a.com/' onmouseover='alert(1)'>x</a>",
        '<a href="https://a.com/" style="x">x</a>',
    ]) anchorsAreSafe(reviewHtml(attempt));
});

test('unclosed tags are closed, stray closers stay text', () => {
    assert.equal(reviewHtml('<b>open <blockquote>q'), '<b>open<blockquote>q</blockquote></b>');
    assert.equal(reviewHtml('text</i>'), 'text&lt;/i&gt;');
    assert.equal(reviewHtml('<i>a<b>b</i>c'), '<i>a<b>b</b></i>c');
});

test('nested links are refused', () => {
    const out = reviewHtml('<a href="https://a.com">1<a href="https://b.com">2</a></a>');
    assert.equal((out.match(/<a /g) || []).length, 1, out);
});

test("someone else's spoiler review is hidden behind Show", () => {
    const out = reviewBlock('div', 'x', '<b>He dies</b>', true, false);
    assert.ok(out.includes('ir-spoil-show'));
    assert.ok(/<span class="ir-spoil-body" hidden><b>He dies<\/b><\/span>/.test(out), out);
});

test('the author sees their own spoiler review, tagged', () => {
    const out = reviewBlock('div', 'x', 'He dies', true, true);
    assert.ok(!out.includes('hidden'));
    assert.ok(out.includes('ir-spoil-tag'));
});

test('a full-view spoiler review is covered, even for its author', () => {
    for (const mine of [false, true]) {
        const out = reviewBlock('div', 'x', '<b>He dies</b>', true, mine, true);
        assert.ok(out.includes('ir-spoil-cover'), out);
        assert.ok(out.includes('ir-spoil-show'), out);
        assert.ok(/<span class="ir-spoil-body" hidden><b>He dies<\/b><\/span>/.test(out), out);
        assert.ok(/class="ir-spoil-blur" aria-hidden="true"/.test(out), out);
    }
});

test('the cover is only for spoiler reviews', () => {
    assert.equal(reviewBlock('div', 'x', 'fine', false, false, true), '<div class="x ir-rv">fine</div>');
});

test('a one-line preview is plain text with no line breaks or tags', () => {
    const out = reviewBlock('div', 'x', '<i><b>First</b></i>\n\nSecond <blockquote>q</blockquote> <a href="https://a.com">link</a>', false, false, 'line');
    assert.equal(out, '<div class="x ir-rv">First Second q link</div>');
    const spoil = reviewBlock('div', 'x', 'He\n<b>dies</b>', true, false, 'line');
    assert.ok(/<span class="ir-spoil-body" hidden>He dies<\/span>/.test(spoil), spoil);
    assert.ok(!reviewBlock('div', 'x', '<script>x</script>&', false, false, 'line').includes('<script'));
});

test('a review without spoilers is shown as is', () => {
    assert.equal(reviewBlock('div', 'x', 'fine', false, false), '<div class="x ir-rv">fine</div>');
});

test('_isMe ignores dashes and case', () => {
    assert.ok(_isMe('AAAABBBB'));
    assert.ok(!_isMe('cccc'));
    assert.ok(!_isMe(null));
});

console.log(`\n${passed} passed`);
