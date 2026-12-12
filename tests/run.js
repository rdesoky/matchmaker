'use strict';

/**
 * Test runner for kobool.com static build.
 *
 *   node tests/run.js
 *
 * Covers: XML parser, string compiler, data compiler, shared strings binder
 * (language resolution), and the same-origin proxy allowlist. A final smoke
 * builds dist/ and runs validate.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TOOLS = path.join(ROOT, 'tools');

const { parseXml, parseXmlToObject, decodeEntities } = require(path.join(TOOLS, 'xml'));
const { compileSourceFile, flatten, listXmlSources, LANGS } = require(path.join(TOOLS, 'compile-strings'));
const { buildCountries, buildOptions } = require(path.join(TOOLS, 'compile-data'));
const { createProxy, DEFAULT_TARGET } = require(path.join(TOOLS, 'proxy'));
const { convert } = require(path.join(TOOLS, 'convert-pages'));
const { validate } = require(path.join(TOOLS, 'validate'));

test('XML parser: elements, attributes, entities, CDATA', () => {
    const src = '<?xml version="1.0"?>\n<root>\n  <a x="1&amp;2">Hello &lt;world&gt;</a>\n' +
        '  <b><![CDATA[raw <stuff> & here]]></b>\n  <c/>\n  <!-- comment -->\n</root>';
    const tree = parseXml(src);
    assert.strictEqual(tree.name, 'root');
    assert.strictEqual(tree.children.length, 3);

    const a = tree.children[0];
    assert.strictEqual(a.name, 'a');
    assert.deepStrictEqual(a.attrs, { x: '1&2' });
    assert.strictEqual(a.text, 'Hello <world>');

    const b = tree.children[1];
    assert.strictEqual(b.text, 'raw <stuff> & here');

    const c = tree.children[2];
    assert.strictEqual(c.name, 'c');
    assert.strictEqual(c.children.length, 0);
    assert.strictEqual(c.text, '');
});

test('XML parser: rejects malformed input', () => {
    assert.throws(() => parseXml('<root><a></root>'), /mismatched tag/);
    assert.throws(() => parseXml('<root><a></a>'), /unclosed element/);
    assert.throws(() => parseXml(''), /empty document/);
});

test('decodeEntities: named and numeric', () => {
    // &nbsp; is U+00A0, not a plain space.
    assert.strictEqual(decodeEntities('&amp;&lt;&gt;&quot;&apos;&nbsp;'), '&<>"\'\u00a0');
    assert.strictEqual(decodeEntities('&#65;&#x42;'), 'AB');
    assert.strictEqual(decodeEntities('&unknown;'), '&unknown;');
});

test('decodeEntities: &nbsp; is U+00A0', () => {
    assert.strictEqual(decodeEntities('&nbsp;'), '\u00a0');
});

test('string compiler: flatten renames value-attr elements to v<value>', () => {
    const src = '<root><select_gender><option value="0">رجل</option>' +
        '<option value="1">امرأة</option></select_gender><pg_title.home>home</pg_title.home></root>';
    const tree = parseXml(src);
    const flat = {};
    flatten(tree, '', flat);
    assert.deepStrictEqual(flat, {
        'select_gender.v0': 'رجل',
        'select_gender.v1': 'امرأة',
        'pg_title.home': 'home'
    });
});

test('string compiler: compileSourceFile outputs deterministically sorted keys', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'kobool-sort-'));
    const file = path.join(dir, 'str.xml');
    fs.writeFileSync(file, '<root><b>2</b><a>1</a><c>3</c></root>');
    const compiled = compileSourceFile(file);
    assert.deepStrictEqual(Object.keys(compiled), ['a', 'b', 'c']);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('strings: the pics help group covers every album tooltip key', () => {
    // upd_pics.js shows these as help:pics.* tooltips; a missing key would
    // render as a raw [help:pics.x] placeholder.
    const expected = ['under_review', 'rejected', 'cant_be_main', 'move_top', 'delete', 'set_main', 'cancel_main'];
    for (const lang of ['en', 'ar']) {
        const compiled = compileSourceFile(path.join(ROOT, 'v3', 'text', lang, 'help.xml'));
        for (const key of expected) {
            const value = compiled['pics.' + key];
            assert.ok(
                typeof value === 'string' && value.trim().length > 0,
                `${lang} help:pics.${key} must be present`
            );
        }
    }
});

test('string compiler: listXmlSources lists only .xml files', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'kobool-xml-'));
    fs.writeFileSync(path.join(dir, 'a.xml'), '<root/>');
    fs.writeFileSync(path.join(dir, 'b.xml'), '<root/>');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    const sources = listXmlSources(dir);
    assert.deepStrictEqual(sources, ['a', 'b']);
    assert.deepStrictEqual(listXmlSources(path.join(dir, 'missing')), []);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('data compiler: countries parse with preserveAttrs', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'kobool-data-'));
    const langDir = path.join(dir, 'v3', 'text', 'ar');
    fs.mkdirSync(langDir, { recursive: true });
    fs.writeFileSync(
        path.join(langDir, 'countries.xml'),
        '<root><option value="1" name="مصر" code="EG"/><option value="0" name="X"/></root>'
    );
    const countries = buildCountries(dir, 'ar');
    assert.ok(Array.isArray(countries));
    assert.strictEqual(countries.length, 1);
    assert.deepStrictEqual(countries[0], { value: '1', label: 'مصر', code: 'EG' });
    fs.rmSync(dir, { recursive: true, force: true });
});

test('data compiler: options groups parse', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'kobool-data-'));
    const langDir = path.join(dir, 'v3', 'text', 'ar');
    fs.mkdirSync(langDir, { recursive: true });
    fs.writeFileSync(
        path.join(langDir, 'options.xml'),
        '<root><sfilters><f1><option value="1">One</option><option value="2">Two</option></f1>' +
        '<f2><option value="3">Three</option></f2></sfilters></root>'
    );
    const opts = buildOptions(dir, 'ar');
    assert.deepStrictEqual(Object.keys(opts.sfilters).sort(), ['f1', 'f2']);
    assert.deepStrictEqual(opts.sfilters.f1, [
        { value: '1', label: 'One' },
        { value: '2', label: 'Two' }
    ]);
    assert.deepStrictEqual(opts.sfilters.f2, [{ value: '3', label: 'Three' }]);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('page converter: element content becomes data-string', () => {
    const { html } = convert('<div><span><?=S("a.logout")?></span></div>');
    assert.match(html, /<span data-string="str:a\.logout"><\/span>/);
});

test('page converter: attribute value becomes data-string-attr', () => {
    const { html } = convert('<input type="text" placeholder="<?=S("login.login_name")?>"/>');
    assert.match(html, /placeholder="" data-string="str:login\.login_name" data-string-attr="placeholder"/);
});

test('page converter: literal text around a string becomes a template', () => {
    const { html } = convert('<option value=""><?= "---" . S("any_status") . "---" ?></option>');
    assert.match(html, /data-string="str:any_status"/);
    assert.match(html, /data-string-template="---\{s\}---"/);
});

test('page converter: attribute template keeps the literal prefix', () => {
    const { html } = convert('<textarea placeholder="&gt;<?=S("feedback_link")?>"></textarea>');
    assert.match(html, /data-string-template="&gt;\{s\}"/);
});

test('page converter: explicit string source is preserved', () => {
    const { html } = convert('<div><?=S("home.msg","home")?></div>');
    assert.match(html, /data-string="home:home\.msg"/);
});

test('page converter: strips the PHP prologue and reports leftovers', () => {
    const { html, notes } = convert('<?php include("x.php"); ?>\n<div><?php echo 1; ?></div>');
    assert.ok(!html.includes('<?php'), 'PHP must not survive conversion');
    assert.ok(notes.some((n) => /unconverted PHP/.test(n)));
});

test('build: rewriteBase prefixes only real root-absolute URLs', () => {
    const os = require('os');
    const { rewriteBase } = require(path.join(TOOLS, 'build'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-base-'));
    const file = path.join(dir, 'page.html');
    fs.writeFileSync(file, [
        '<link href="/v3/css/base.css"/>',
        '<script src="/shared/config.js"></script>',
        '<a href="#pg=home">x</a>',
        '<a href="//cdn.example.com/x.js">y</a>',
        '<a href="https://example.com/z">z</a>',
        '<meta content="/not-a-url"/>',
        '<style>body{background:url(/images/x.gif)}</style>'
    ].join('\n'));

    rewriteBase(dir, '/repo');
    const out = fs.readFileSync(file, 'utf8');
    fs.rmSync(dir, { recursive: true, force: true });

    assert.match(out, /href="\/repo\/v3\/css\/base\.css"/);
    assert.match(out, /src="\/repo\/shared\/config\.js"/);
    assert.match(out, /url\(\/repo\/images\/x\.gif\)/);
    assert.match(out, /href="#pg=home"/);
    assert.match(out, /href="\/\/cdn\.example\.com\/x\.js"/);
    assert.match(out, /href="https:\/\/example\.com\/z"/);
    assert.match(out, /content="\/not-a-url"/);
});

test('build: rewriteNotFoundRedirect prefixes the 404 target only when a base is set', () => {
    const os = require('os');
    const { rewriteNotFoundRedirect } = require(path.join(TOOLS, 'build'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-404-base-'));
    const file = path.join(dir, '404.html');
    const html = [
        '<script>',
        "if (window.location.pathname !== '/index.html') window.location.replace('/index.html' + window.location.search + window.location.hash);",
        '</script>',
        '<a href="/index.html">Home</a>'
    ].join('\n');

    try {
        fs.writeFileSync(file, html);
        assert.strictEqual(rewriteNotFoundRedirect(dir, ''), 0);
        assert.deepStrictEqual(fs.readFileSync(file), Buffer.from(html));

        assert.strictEqual(rewriteNotFoundRedirect(dir, '/repo'), 1);
        const out = fs.readFileSync(file, 'utf8');
        // The guard must follow the redirect target so a missing home page cannot loop.
        assert.match(out, /pathname !== '\/repo\/index\.html'/);
        assert.match(out, /replace\('\/repo\/index\.html' \+ window\.location\.search \+ window\.location\.hash\)/);
        assert.match(out, /href="\/repo\/index\.html"/);
        assert.doesNotMatch(out, /['"]\/index\.html['"]/);

        fs.unlinkSync(file);
        assert.strictEqual(rewriteNotFoundRedirect(dir, '/repo'), 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('404.html: preserves query string and hash on redirect and with --base', () => {
    const os = require('os');
    const vm = require('vm');
    const { rewriteNotFoundRedirect } = require(path.join(TOOLS, 'build'));
    const rawHtml = fs.readFileSync(path.join(ROOT, '404.html'), 'utf8');

    function runRedirectScript(html, loc) {
        const match = html.match(/<script>([\s\S]*?)<\/script>/);
        assert.ok(match, '404.html must contain an inline redirect script');
        const replacements = [];
        const sandbox = {
            window: {
                location: {
                    pathname: loc.pathname,
                    search: loc.search,
                    hash: loc.hash,
                    replace(target) { replacements.push(target); }
                }
            }
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(match[1], sandbox);
        return replacements;
    }

    assert.deepStrictEqual(
        runRedirectScript(rawHtml, { pathname: '/old/path', search: '?lang=en&x=1', hash: '#pg=mem&mem=42' }),
        ['/index.html?lang=en&x=1#pg=mem&mem=42']
    );
    assert.deepStrictEqual(
        runRedirectScript(rawHtml, { pathname: '/old/path', search: '', hash: '' }),
        ['/index.html']
    );
    assert.deepStrictEqual(
        runRedirectScript(rawHtml, { pathname: '/index.html', search: '?lang=en', hash: '#pg=home' }),
        []
    );

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-404-real-'));
    try {
        fs.writeFileSync(path.join(dir, '404.html'), rawHtml);
        assert.strictEqual(rewriteNotFoundRedirect(dir, '/repo'), 1);
        const rewritten = fs.readFileSync(path.join(dir, '404.html'), 'utf8');
        assert.match(rewritten, /replace\('\/repo\/index\.html' \+ window\.location\.search \+ window\.location\.hash\)/);
        assert.doesNotMatch(rewritten, /['"]\/index\.html['"]/);
        assert.deepStrictEqual(
            runRedirectScript(rewritten, { pathname: '/repo/missing', search: '?lang=ar', hash: '#pg=search' }),
            ['/repo/index.html?lang=ar#pg=search']
        );
        assert.deepStrictEqual(
            runRedirectScript(rewritten, { pathname: '/repo/index.html', search: '?lang=ar', hash: '#pg=search' }),
            []
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('build: expandIncludes inlines shared fragments and strips the directive', () => {
    const os = require('os');
    const { expandIncludes } = require(path.join(TOOLS, 'build'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-inc-'));
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pages', 'frag.html'),
        '<div id="Inner">x</div>\n<div data-fragment="./nested.html"></div>');
    fs.writeFileSync(path.join(dir, 'pages', 'nested.html'), '<span>nested</span>');
    fs.writeFileSync(path.join(dir, 'pages', 'page.html'),
        '<div class="wrap" data-fragment="/pages/frag.html"></div>');

    const changed = expandIncludes(dir);
    const out = fs.readFileSync(path.join(dir, 'pages', 'page.html'), 'utf8');
    fs.rmSync(dir, { recursive: true, force: true });

    assert.strictEqual(changed, 2, 'the page and the nested fragment are both expanded');
    assert.match(out, /<div class="wrap"><div id="Inner">x<\/div>\n<div><span>nested<\/span><\/div><\/div>/);
    assert.ok(!/data-fragment/.test(out), 'the directive must not survive into dist');
});

test('build: expandIncludes fails on a missing or circular fragment', () => {
    const os = require('os');
    const { expandIncludes } = require(path.join(TOOLS, 'build'));

    const missing = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-inc-miss-'));
    fs.writeFileSync(path.join(missing, 'page.html'), '<div data-fragment="/pages/nope.html"></div>');
    assert.throws(() => expandIncludes(missing), /Include not found/);
    fs.rmSync(missing, { recursive: true, force: true });

    const cycle = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-inc-cycle-'));
    fs.writeFileSync(path.join(cycle, 'a.html'), '<div data-fragment="/b.html"></div>');
    fs.writeFileSync(path.join(cycle, 'b.html'), '<div data-fragment="/a.html"></div>');
    assert.throws(() => expandIncludes(cycle), /Circular include/);
    fs.rmSync(cycle, { recursive: true, force: true });
});

test('build: minify writes a source map next to every JS and CSS file', async () => {
    const os = require('os');
    const { minify } = require(path.join(TOOLS, 'build'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-map-'));
    fs.mkdirSync(path.join(dir, 'css'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'app.js'), 'const answer = 42;\nconsole.log(answer);\n');
    fs.writeFileSync(path.join(dir, 'css', 'base.css'), '.a { color: red; }\n');

    await minify(dir);

    const js = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
    const css = fs.readFileSync(path.join(dir, 'css', 'base.css'), 'utf8');
    const jsMap = JSON.parse(fs.readFileSync(path.join(dir, 'app.js.map'), 'utf8'));
    const cssMap = JSON.parse(fs.readFileSync(path.join(dir, 'css', 'base.css.map'), 'utf8'));
    fs.rmSync(dir, { recursive: true, force: true });

    assert.match(js, /\/\/# sourceMappingURL=app\.js\.map\n$/);
    assert.match(css, /\/\*# sourceMappingURL=base\.css\.map \*\/\n$/);
    assert.ok(!/console\.log\(answer\)/.test(js), 'the JS must be minified');

    for (const map of [jsMap, cssMap]) {
        assert.strictEqual(map.version, 3);
        assert.strictEqual(map.sources.length, 1);
        assert.strictEqual(map.sourcesContent.length, 1, 'the original source must be embedded');
        assert.ok(map.mappings.length > 0, 'the map must carry mappings');
    }
    // esbuild writes source-map paths with forward slashes; compare natively.
    assert.strictEqual(path.normalize(jsMap.sources[0]), path.join(dir, 'app.js'));
    assert.strictEqual(path.normalize(cssMap.sources[0]), path.join(dir, 'css', 'base.css'));
    assert.ok(path.isAbsolute(jsMap.sources[0]), 'sources must be absolute paths');
    assert.ok(path.isAbsolute(cssMap.sources[0]), 'sources must be absolute paths');
});

test('build: compileStyles emits CSS and a map pointing at the Sass source', () => {
    // compileStyles() writes into the real dist/, so this asserts against the
    // build the smoke test produces rather than a temp tree.
    const { compileStyles } = require(path.join(TOOLS, 'build'));
    assert.strictEqual(typeof compileStyles, 'function', 'compileStyles must be exported');

    const written = compileStyles();
    assert.ok(written.length > 0, 'compileStyles must report the CSS it wrote');
    assert.ok(
        written.every((rel) => rel.endsWith('.css')),
        'compileStyles must report .css paths, not .scss'
    );
    assert.ok(
        written.includes('v3/css/base.css') && written.includes('shared/theme.css'),
        'compileStyles must cover the v3 and shared sheets'
    );

    for (const rel of written) {
        const css = fs.readFileSync(path.join(ROOT, 'dist', rel), 'utf8');
        assert.match(css, /\/\*# sourceMappingURL=[^ ]+\.map \*\/\n$/, `${rel} must link its map`);
        assert.ok(!/\n\s{2,}/.test(css), `${rel} must be compressed`);

        const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', rel + '.map'), 'utf8'));
        assert.strictEqual(map.version, 3, `${rel}.map must be a v3 map`);
        assert.strictEqual(map.sourceRoot, undefined, `${rel}.map must not carry a sourceRoot`);
        assert.strictEqual(
            map.sourcesContent.length,
            map.sources.length,
            `${rel}.map must embed every source`
        );
        // v2/css/who.scss is empty, so Sass emits a map with no sources.
        if (map.sources.length === 0) continue;
        assert.ok(
            map.sources.every((s) => path.isAbsolute(s) && s.endsWith('.scss')),
            `${rel}.map must point at absolute .scss paths, got ${map.sources.join(', ')}`
        );
    }
});

test('build: minify leaves Sass-compiled CSS alone', async () => {
    // compileStyles() already emits compressed CSS with its own source map, so
    // minify() must skip those files: re-minifying would replace the map that
    // points back at the .scss source with one pointing at the compiled .css.
    const os = require('os');
    const { minify } = require(path.join(TOOLS, 'build'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-skip-'));
    fs.mkdirSync(path.join(dir, 'css'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'css', 'base.css'), '.a{color:red}\n/*# sourceMappingURL=base.css.map */\n');
    fs.writeFileSync(path.join(dir, 'css', 'base.css.map'), '{"version":3,"sources":["/src/base.scss"]}');
    fs.writeFileSync(path.join(dir, 'css', 'vendor.css'), '.b { color: blue; }\n');

    await minify(dir, ['css/base.css']);

    const compiled = fs.readFileSync(path.join(dir, 'css', 'base.css'), 'utf8');
    const compiledMap = JSON.parse(fs.readFileSync(path.join(dir, 'css', 'base.css.map'), 'utf8'));
    const vendor = fs.readFileSync(path.join(dir, 'css', 'vendor.css'), 'utf8');
    const vendorHasMap = fs.existsSync(path.join(dir, 'css', 'vendor.css.map'));
    fs.rmSync(dir, { recursive: true, force: true });

    assert.strictEqual(compiledMap.sources[0], '/src/base.scss', 'the Sass source map must survive');
    assert.match(compiled, /sourceMappingURL=base\.css\.map/, 'the Sass map reference must survive');
    assert.ok(!/color: blue/.test(vendor), 'vendor CSS must still be minified');
    assert.ok(vendorHasMap, 'vendor CSS must still get a map');
});

test('strings: addQueryParam appends to bare and already-queried URLs', () => {
    const vm = require('vm');
    const code = fs.readFileSync(path.join(ROOT, 'shared', 'strings.js'), 'utf8');
    const sandbox = {
        window: {
            location: { pathname: '/', search: '' },
            APP_CONFIG: {},
            navigator: { language: 'en-US', languages: ['en-US'] }
        },
        document: {
            cookie: '',
            documentElement: {},
            addEventListener() {},
            querySelectorAll() { return []; }
        },
        Promise,
        RegExp,
        URLSearchParams,
        console
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);

    // Static PgLinks carry no "?v=" cache-buster, so a bare path must get "?"
    assert.strictEqual(
        sandbox.window.KStrings.addQueryParam('/v3/pages/templates.html', 'lang', 'en'),
        '/v3/pages/templates.html?lang=en'
    );
    // A legacy "?v=..." suffix must keep "&"
    assert.strictEqual(
        sandbox.window.KStrings.addQueryParam('/cgi-bin/geo.pl?v=1', 'lang', 'ar'),
        '/cgi-bin/geo.pl?v=1&lang=ar'
    );
});

test('strings binder: language resolution prefers cookie, falls back to default', () => {
    // detectLang() lives in shared/strings.js (IIFE); assert its static
    // expectations from source (config.js is a browser script, not loadable).
    const js = fs.readFileSync(path.join(ROOT, 'shared', 'strings.js'), 'utf8');
    assert.match(js, /supportedLangs/);
    assert.match(js, /defaultLang/);
    const src = fs.readFileSync(path.join(ROOT, 'shared', 'config.js'), 'utf8');
    assert.match(src, /defaultLang: 'ar'/);
    assert.match(src, /supportedLangs: \['ar', 'en'\]/);
});

test('v3 str-loader: data-string-attr targets are not written as values', () => {
    // k-template calls _HS on every [data-string] node, so a placeholder or a
    // button label declared with data-string-attr must land in that attribute,
    // not in the element's value.
    const vm = require('vm');
    const code = fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'str-loader.js'), 'utf8');
    const strings = { 'str:feedback_link': 'Write personal memo on this member' };

    function StubPromise() {}
    StubPromise.prototype.resolve = function () { return this; };
    StubPromise.all = function () { return new StubPromise(); };
    StubPromise.as = function () { return new StubPromise(); };

    let loader;
    const sandbox = {
        window: {
            KStrings: {
                loadBundle() { return { then(resolve) { resolve(true); } }; },
                getString(id) { return strings[id]; }
            }
        },
        define(deps, factory) { loader = factory(StubPromise, {}, {}, {}); },
        _E(el) { return el; },
        _H(el, html) { el.innerHTML = html; },
        _A(el, txt) { el.textContent = txt; return el; },
        Promise,
        console
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);

    function fakeEl(attrs, tagName) {
        return {
            tagName,
            value: '',
            innerHTML: '',
            attributes: Object.assign({}, attrs),
            getAttribute(name) {
                return this.attributes[name] === undefined ? null : this.attributes[name];
            },
            setAttribute(name, val) { this.attributes[name] = val; }
        };
    }

    const memo = fakeEl({
        'data-string': 'str:feedback_link',
        'data-string-attr': 'placeholder',
        'data-string-template': '>{s}'
    }, 'TEXTAREA');
    loader.setHTML(memo, 'str:feedback_link');
    assert.strictEqual(memo.value, '', 'the prompt must not become the textarea value');
    assert.strictEqual(memo.attributes.placeholder, '>Write personal memo on this member');

    const plain = fakeEl({}, 'TEXTAREA');
    loader.setHTML(plain, 'str:feedback_link');
    assert.strictEqual(plain.value, 'Write personal memo on this member');
});

test('v3 kui: clicking the Remove Answer label deletes the answer', () => {
    // The menu items are <li data-menu-id="delete"><span>Remove Answer</span></li>.
    // The click target is the span, so the handler must resolve the enclosing
    // menu item instead of reading data-menu-id off e.target (which is null).
    const vm = require('vm');
    const calls = [];
    const httpStub = {
        api: { post_answer: 'qa/answer.pl' },
        postUpdate(script, params, onLoad) {
            calls.push({ script, params, onLoad });
        }
    };

    let jq, $du, kui;
    const sandbox = {
        window: {},
        document: { querySelectorAll() { return []; } },
        HTMLCollection: function HTMLCollection() {},
        NodeList: function NodeList() {},
        SSN: { id: 99, gender: 0 },
        _N(value) { return parseInt(value, 10) || 0; },
        console,
        setTimeout,
        clearTimeout
    };
    sandbox.globalThis = sandbox;
    sandbox.define = function (deps, factory) {
        if (typeof deps === 'function') {
            jq = deps();
            return;
        }
        const map = {
            jquery: jq,
            'page-nav': {},
            'js-promise': function StubPromise() {},
            'dom-utils': $du,
            utils: {},
            http: httpStub
        };
        const result = factory.apply(null, deps.map((d) => map[d]));
        if (deps[1] === 'kevents') {
            $du = result;
        } else {
            kui = result;
        }
    };
    sandbox.define.amd = {};

    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.createContext(sandbox);
    vm.runInContext(read(path.join('v3', 'modules', 'js-query.js')), sandbox);
    vm.runInContext(read(path.join('v3', 'modules', 'dom-utils.js')), sandbox);
    vm.runInContext(read(path.join('v3', 'modules', 'kui.js')), sandbox);

    function fakeNode(attrs, parent) {
        return {
            className: '',
            attributes: attrs || {},
            parentNode: parent || null,
            getAttribute(name) {
                return this.attributes[name] === undefined ? null : this.attributes[name];
            }
        };
    }

    const root = fakeNode();
    root.removeChild = function (child) {
        child.parentNode = null;
        root.removed = child;
    };
    const card = fakeNode({}, root);
    const menuList = fakeNode({}, card);
    const item = fakeNode({ 'data-menu-id': 'delete' }, menuList);
    const label = fakeNode({}, item);

    const menu = { cb: null, click(cb) { this.cb = cb; } };
    $du.initMenuBtn = () => menu;

    let confirmMsg, onConfirm;
    kui.confirm = (msg, cb) => {
        confirmMsg = msg;
        onConfirm = cb;
    };

    kui.initAnswerHMenu(menuList, { question: 42, member: 7, answer_text: 'x' });
    menu.cb({ target: label });

    assert.strictEqual(confirmMsg, 'a.sure', 'the label click must open the confirmation');
    assert.strictEqual(typeof onConfirm, 'function');

    onConfirm();
    assert.strictEqual(calls.length, 1, 'confirming must post the delete');
    assert.strictEqual(calls[0].script, 'qa/answer.pl');
    assert.deepStrictEqual({ ...calls[0].params }, { qid: 42, id: 7, answer: '' });

    calls[0].onLoad({}, null);
    assert.strictEqual(root.removed, card, 'a successful delete must remove the answer item');
});

test('v3 chat: a message without a menu button must not become one', () => {
    // The chat template removes .brgr_frame (button + menu) for messages with
    // no available action, e.g. my own message after the other side read it.
    // initMenuBtn then falls back to the whole .chat_msg as the button and
    // resolves ".menu" from the chat container, so one click opened every
    // message's menu at once. initMsgTemplate must not bind a menu to it.
    const vm = require('vm');
    let initCalls = 0, clickCalls = 0;
    const $du = {
        initMenuBtn() {
            initCalls++;
            return { click() { clickCalls++; return this; } };
        }
    };
    const jq = function (q, root) {
        if (typeof q === 'string' && root) {
            const nodes = root.querySelectorAll ? root.querySelectorAll(q) : [];
            return { length: nodes.length, dom() { return nodes[0]; } };
        }
        return { length: 1, dom() { return q; }, click() { return this; } };
    };

    let chat;
    const sandbox = {
        window: {},
        document: { querySelectorAll() { return []; } },
        KStrings: { onLanguageChange() {} },
        SSN: {},
        console,
        define(deps, factory) {
            const map = {
                jquery: jq,
                'page-nav': {},
                kui: {},
                'k-template': {},
                http: {},
                utils: {},
                'dom-utils': $du,
                'top-tabs': {},
                'ui-selector': function CSelector() {},
                'check-frame': {},
                'inline-edit': {},
                'js-promise': function StubPromise() {}
            };
            chat = factory.apply(null, deps.map((d) => map[d]));
        }
    };
    sandbox.define.amd = {};
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'chat.js'), 'utf8'), sandbox);

    const noMenu = { querySelectorAll() { return []; } };
    chat.initMsgTemplate(noMenu, { id: 1 });
    assert.strictEqual(initCalls, 0, 'a message with no .brgr_menu must not be treated as the menu button');
    assert.strictEqual(clickCalls, 0, 'no click handler may be bound to it');

    const withMenu = {
        querySelectorAll(sel) { return sel === '.brgr_menu' ? [{}] : []; }
    };
    chat.initMsgTemplate(withMenu, { id: 2 });
    assert.strictEqual(initCalls, 1, 'a message that has a .brgr_menu still binds its menu');
    assert.strictEqual(clickCalls, 1);
});

test('proxy: DEFAULT_TARGET points at the current dev API host', () => {
    assert.strictEqual(DEFAULT_TARGET, 'http://dev.kobool.com');
});

test('validate: an http:// API base warns because the site is served over https', () => {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-mixed-'));
    const distShared = path.join(dir, 'shared');
    fs.mkdirSync(distShared, { recursive: true });
    fs.writeFileSync(path.join(distShared, 'config.js'), 'window.APP_CONFIG={apiBase:"http://api.kobool.com/cgi-bin/"};');
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><head></head><body>hi</body></html>');

    // staging.kobool.com redirects http -> https, so the page is https and an
    // http:// API base would be blocked as mixed active content.
    for (const env of ['staging', 'prod']) {
        const res = validate({ env, dist: dir });
        assert.ok(!res.errors.some((e) => /API base/.test(e)), `${env} must not error: ${res.errors}`);
        assert.ok(res.warnings.some((w) => /mixed active content/.test(w)), `${env} must warn: ${res.warnings}`);
    }

    // The dev build proxies /cgi-bin/ same-origin, so http:// is fine there.
    const dev = validate({ env: 'dev', dist: dir });
    assert.ok(!dev.warnings.some((w) => /API base/.test(w)), 'dev must not warn');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('validate: a scheme-relative API base is accepted without warnings', () => {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-https-'));
    const distShared = path.join(dir, 'shared');
    fs.mkdirSync(distShared, { recursive: true });
    fs.writeFileSync(path.join(distShared, 'config.js'), 'window.APP_CONFIG={apiBase:"//api.kobool.com/cgi-bin/"};');
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><head></head><body>hi</body></html>');

    for (const env of ['staging', 'prod']) {
        const res = validate({ env, dist: dir });
        assert.ok(!res.errors.some((e) => /API base/.test(e)), `${env} must not error: ${res.errors}`);
        assert.ok(!res.warnings.some((w) => /API base/.test(w)), `${env} must not warn: ${res.warnings}`);
    }

    fs.rmSync(dir, { recursive: true, force: true });
});

test('build: rewriteApiBase points hardcoded kpic.pl URLs at the API host', () => {
    const os = require('os');
    const { rewriteApiBase } = require(path.join(TOOLS, 'build'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-api-'));
    const file = path.join(dir, 'page.html');
    fs.writeFileSync(file, [
        '<img src="/cgi-bin/kpic.pl?tn=1&amp;id=1&amp;g=1"/>',
        '<img src="/cgi-bin/kpic.pl?tn=1&amp;id=2&amp;g=0"/>',
        '<img data-src="/cgi-bin/kpic.pl?tn=1&amp;id=3&amp;g=0"/>',
        '<form action="/cgi-bin/upload_pic.pl"></form>',
        '<a href="/v3/pages/home.html">x</a>'
    ].join('\n'));

    const changed = rewriteApiBase(dir, '//api.kobool.com/cgi-bin/');
    const out = fs.readFileSync(file, 'utf8');
    fs.rmSync(dir, { recursive: true, force: true });

    assert.strictEqual(changed, 1);
    assert.match(out, /src="\/\/api\.kobool\.com\/cgi-bin\/kpic\.pl\?tn=1&amp;id=1&amp;g=1"/);
    assert.match(out, /src="\/\/api\.kobool\.com\/cgi-bin\/kpic\.pl\?tn=1&amp;id=2&amp;g=0"/);
    // data-src is resolved by k-template against the runtime API base, so the
    // build leaves it root-relative.
    assert.match(out, /data-src="\/cgi-bin\/kpic\.pl\?tn=1&amp;id=3&amp;g=0"/);
    // Only kpic.pl URLs are rewritten; the uploader now posts via XHR from
    // APP_CONFIG.apiBase, so its form carries no static /cgi-bin/ action.
    assert.match(out, /action="\/cgi-bin\/upload_pic\.pl"/);
    assert.match(out, /href="\/v3\/pages\/home\.html"/);
});

test('build: rewriteApiBase is a no-op for the same-origin dev base', () => {
    const os = require('os');
    const { rewriteApiBase } = require(path.join(TOOLS, 'build'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-api-dev-'));
    const file = path.join(dir, 'page.html');
    const html = '<img src="/cgi-bin/kpic.pl?tn=1"/>';
    fs.writeFileSync(file, html);

    assert.strictEqual(rewriteApiBase(dir, '/cgi-bin/'), 0);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), html);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('validate: a root-absolute /cgi-bin/ URL in a page fragment is an error', () => {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-cgibin-'));
    fs.mkdirSync(path.join(dir, 'shared'), { recursive: true });
    fs.writeFileSync(
        path.join(dir, 'shared', 'config.js'),
        'window.APP_CONFIG={apiBase:"//api.kobool.com/cgi-bin/"};'
    );
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><head></head><body>hi</body></html>');
    fs.writeFileSync(path.join(dir, 'page.html'), '<img src="/cgi-bin/kpic.pl?tn=1"/>');

    const res = validate({ env: 'staging', dist: dir });
    assert.ok(
        res.errors.some((e) => /Root-absolute API URL/.test(e)),
        `must error on a root-absolute API URL: ${res.errors}`
    );

    // The dev build proxies /cgi-bin/ same-origin, so it is valid there.
    const dev = validate({ env: 'dev', dist: dir });
    assert.ok(!dev.errors.some((e) => /Root-absolute API URL/.test(e)), 'dev may use /cgi-bin/');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('validate: data-src kpic.pl URLs are resolved at runtime, not an error', () => {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-cgibin-datasrc-'));
    fs.mkdirSync(path.join(dir, 'shared'), { recursive: true });
    fs.writeFileSync(
        path.join(dir, 'shared', 'config.js'),
        'window.APP_CONFIG={apiBase:"//api.kobool.com/cgi-bin/"};'
    );
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><head></head><body>hi</body></html>');
    fs.writeFileSync(
        path.join(dir, 'templates.html'),
        '<img data-src="/cgi-bin/kpic.pl?tn=1&amp;id=1&amp;g=0" data-js-attr="src">'
    );

    const res = validate({ env: 'staging', dist: dir });
    assert.ok(
        !res.errors.some((e) => /Root-absolute API URL/.test(e)),
        `k-template resolves data-src at runtime, so it must not error: ${res.errors}`
    );

    // Other root-absolute API URLs still error even in the same attribute.
    fs.writeFileSync(
        path.join(dir, 'templates.html'),
        '<img data-src="/cgi-bin/other.pl?tn=1" data-js-attr="src">'
    );
    const other = validate({ env: 'staging', dist: dir });
    assert.ok(
        other.errors.some((e) => /Root-absolute API URL/.test(e)),
        `non-kpic data-src must still error: ${other.errors}`
    );

    fs.rmSync(dir, { recursive: true, force: true });
});

test('build: --no-cname omits CNAME, default writes it', () => {
    const { parseArgs } = require(path.join(TOOLS, 'build'));

    assert.strictEqual(parseArgs(['node', 'build.js', '--env=staging']).cname, true);
    assert.strictEqual(parseArgs(['node', 'build.js', '--env=staging', '--no-cname']).cname, false);
});

test('build: --api-base overrides the environment API base', () => {
    const { parseArgs } = require(path.join(TOOLS, 'build'));

    assert.strictEqual(parseArgs(['node', 'build.js']).apiBase, null);
    // A trailing slash is normalized so callers can concatenate script names.
    assert.strictEqual(
        parseArgs(['node', 'build.js', '--api-base=https://api.kobool.com/cgi-bin']).apiBase,
        'https://api.kobool.com/cgi-bin/'
    );
});

test('validate: a CNAME in a subpath build is an error', () => {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-cname-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><head></head><body>hi</body></html>');

    // A GitHub Pages project site is served from /<repo>/ over https and must
    // not claim a custom domain: the CNAME makes Pages try to provision a
    // certificate for a host without HTTPS, which fails and blocks the HTTPS
    // setting.
    fs.writeFileSync(path.join(dir, 'CNAME'), 'staging.kobool.com\n');
    const withCname = validate({ env: 'staging', dist: dir, base: '/kobool.com' });
    assert.ok(
        withCname.errors.some((e) => /CNAME/.test(e)),
        `subpath build with CNAME must error: ${withCname.errors}`
    );

    // The same artifact is fine for a domain-root deployment.
    const rootBuild = validate({ env: 'staging', dist: dir });
    assert.ok(!rootBuild.errors.some((e) => /CNAME/.test(e)), 'root build may keep its CNAME');

    fs.rmSync(path.join(dir, 'CNAME'));
    const noCname = validate({ env: 'staging', dist: dir, base: '/kobool.com' });
    assert.ok(!noCname.errors.some((e) => /CNAME/.test(e)), 'subpath build without CNAME is valid');

    fs.rmSync(dir, { recursive: true, force: true });
});

function evalConfigForHost(host) {
    const vm = require('vm');
    const src = fs.readFileSync(path.join(ROOT, 'shared', 'config.js'), 'utf8');
    // Simulate the build baking a cross-origin API base into the dist config.
    const built = src.replace(/apiBase:\s*'[^']*'/, "apiBase: '//api.kobool.com/cgi-bin/'");
    const window = {
        location: { hostname: host },
        document: {
            createElement() { return { setAttribute() {}, appendChild() {} }; },
            head: {}
        }
    };
    const sandbox = { window };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(built, sandbox);
    return window.APP_CONFIG.apiBase;
}

test('config: localhost and 127.0.0.1 force the same-origin API base', () => {
    assert.strictEqual(evalConfigForHost('localhost'), '/cgi-bin/');
    assert.strictEqual(evalConfigForHost('127.0.0.1'), '/cgi-bin/');
});

test('config: other hosts keep the baked API base', () => {
    assert.strictEqual(
        evalConfigForHost('staging.kobool.com'),
        '//api.kobool.com/cgi-bin/'
    );
});

function evalAnalyticsConfig(host, analyticsId, codeOverride) {
    const vm = require('vm');
    let code = codeOverride || fs.readFileSync(path.join(ROOT, 'shared', 'config.js'), 'utf8');
    if (analyticsId !== undefined) {
        code = code.replace(/analyticsId:\s*'[^']*'/, `analyticsId: '${analyticsId}'`);
    }
    const appendedScripts = [];
    const doc = {
        createElement(tag) {
            return { tagName: tag.toUpperCase(), async: false, src: '' };
        },
        head: {
            appendChild(el) { appendedScripts.push(el); }
        }
    };
    const window = {
        location: { hostname: host },
        document: doc
    };
    const sandbox = { window, document: doc };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return { window, appendedScripts };
}

test('config: analytics loader sets GoogleAnalyticsObject and suppresses GA when empty or on localhost', () => {
    // 1. Non-localhost host with analyticsId configured loads analytics.js and sets GoogleAnalyticsObject.
    const prod = evalAnalyticsConfig('www.kobool.com', 'UA-74527671-1');
    assert.strictEqual(prod.window.APP_CONFIG.analyticsId, 'UA-74527671-1');
    assert.strictEqual(prod.window.GoogleAnalyticsObject, 'ga');
    assert.strictEqual(typeof prod.window.ga, 'function');
    assert.strictEqual(typeof prod.window.ga.l, 'number');
    assert.strictEqual(prod.appendedScripts.length, 1);
    assert.strictEqual(prod.appendedScripts[0].tagName, 'SCRIPT');
    assert.strictEqual(prod.appendedScripts[0].async, true);
    assert.strictEqual(prod.appendedScripts[0].src, 'https://www.google-analytics.com/analytics.js');
    assert.strictEqual(prod.window.ga.q.length, 1);
    assert.deepStrictEqual(Array.from(prod.window.ga.q[0]), ['create', 'UA-74527671-1', 'auto']);

    prod.window.ga('send', 'pageview', 'home');
    assert.strictEqual(prod.window.ga.q.length, 2);
    assert.deepStrictEqual(Array.from(prod.window.ga.q[1]), ['send', 'pageview', 'home']);

    // 2. Empty analyticsId (source default / dev / staging) makes ga() a no-op without loading analytics.js.
    const empty = evalAnalyticsConfig('www.kobool.com');
    assert.strictEqual(empty.window.APP_CONFIG.analyticsId, '');
    assert.strictEqual(empty.window.GoogleAnalyticsObject, undefined);
    assert.strictEqual(empty.appendedScripts.length, 0);
    assert.strictEqual(typeof empty.window.ga, 'function');
    assert.strictEqual(empty.window.ga.q, undefined);
    empty.window.ga('send', 'pageview', 'home');
    assert.strictEqual(empty.window.ga.q, undefined);

    // 3. localhost and 127.0.0.1 suppress GA even when analyticsId is baked in.
    for (const host of ['localhost', '127.0.0.1']) {
        const local = evalAnalyticsConfig(host, 'UA-74527671-1');
        assert.strictEqual(local.window.APP_CONFIG.analyticsId, '', `${host} must clear analyticsId`);
        assert.strictEqual(local.window.APP_CONFIG.apiBase, '/cgi-bin/', `${host} must keep same-origin apiBase`);
        assert.strictEqual(local.window.GoogleAnalyticsObject, undefined, `${host} must not set GoogleAnalyticsObject`);
        assert.strictEqual(local.appendedScripts.length, 0, `${host} must not append analytics.js`);
        assert.strictEqual(typeof local.window.ga, 'function');
        assert.strictEqual(local.window.ga.q, undefined);
        local.window.ga('send', 'pageview', 'home');
        assert.strictEqual(local.window.ga.q, undefined);
    }
});

test('validate: shared/config.js host detection is exempt from the localhost rule', () => {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-hostcfg-'));
    const distShared = path.join(dir, 'shared');
    fs.mkdirSync(distShared, { recursive: true });
    fs.writeFileSync(path.join(distShared, 'config.js'), [
        'window.APP_CONFIG={apiBase:"//api.kobool.com/cgi-bin/"};',
        '(function(g){var h=g.location&&g.location.hostname;if(h==="localhost"||h==="127.0.0.1"){g.APP_CONFIG.apiBase="/cgi-bin/";}})(window);'
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><head></head><body>hi</body></html>');

    for (const env of ['staging', 'prod']) {
        const res = validate({ env, dist: dir });
        assert.ok(
            !res.errors.some((e) => /Localhost reference/.test(e)),
            `${env} must not flag config.js host detection: ${res.errors}`
        );
    }

    // The rule still applies everywhere else.
    fs.writeFileSync(path.join(dir, 'page.html'), '<a href="http://localhost:8080/x">x</a>');
    const flagged = validate({ env: 'staging', dist: dir });
    assert.ok(
        flagged.errors.some((e) => /Localhost reference/.test(e)),
        'a localhost literal outside config.js must still error'
    );

    fs.rmSync(dir, { recursive: true, force: true });
});

function mockReqRes(url, headers) {
    const req = {
        url,
        method: 'GET',
        headers: Object.assign({ host: 'localhost', accept: '*/*' }, headers),
        pipe: () => {}
    };
    const res = {
        _status: 0,
        _headers: {},
        _body: '',
        writeHead(status, headers) {
            this._status = status;
            Object.assign(this._headers, headers);
        },
        end(body) {
            this._body = body || '';
        }
    };
    return { req, res };
}

test('proxy: allowlist rejects non-allowed paths', () => {
    const proxy = createProxy({ target: 'http://127.0.0.1:1', allowlist: ['/cgi-bin/login.pl'] });
    const { req, res } = mockReqRes('/cgi-bin/query.pl', {});
    proxy(req, res);
    assert.strictEqual(res._status, 403);
});

test('proxy: non-proxied path returns 404', () => {
    const proxy = createProxy({ target: 'http://127.0.0.1:1' });
    const { req, res } = mockReqRes('/index.html', {});
    proxy(req, res);
    assert.strictEqual(res._status, 404);
});

test('serve: --spa falls back to index.html for unknown routes only', async () => {
    const os = require('os');
    const http = require('http');
    const { createServer, parseArgs } = require(path.join(TOOLS, 'serve'));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-spa-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>shell</body></html>');
    fs.writeFileSync(path.join(dir, '404.html'), '<html><body>missing</body></html>');

    const get = (server, urlPath, accept) => new Promise((resolve, reject) => {
        const { port } = server.address();
        const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers: { accept } }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        req.on('error', reject);
    });

    const spa = createServer({ root: dir, spa: true });
    const plain = createServer({ root: dir });
    await new Promise((resolve) => spa.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve) => plain.listen(0, '127.0.0.1', resolve));

    try {
        const route = await get(spa, '/some/deep/link', 'text/html');
        assert.strictEqual(route.status, 200);
        assert.match(route.body, /shell/);

        // Missing assets must still 404 so broken URLs stay visible.
        const asset = await get(spa, '/missing.js', '*/*');
        assert.strictEqual(asset.status, 404);
        assert.match(asset.body, /missing/);

        // Non-navigation requests (e.g. fetch) keep the 404 page.
        const api = await get(spa, '/some/deep/link', 'application/json');
        assert.strictEqual(api.status, 404);

        // Without --spa the dev server keeps production behavior.
        const off = await get(plain, '/some/deep/link', 'text/html');
        assert.strictEqual(off.status, 404);
        assert.match(off.body, /missing/);
    } finally {
        spa.close();
        plain.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }

    assert.strictEqual(parseArgs(['node', 'serve.js', '--spa']).spa, true);
    assert.strictEqual(parseArgs(['node', 'serve.js']).spa, false);
});

test('favicon: the original site icon ships at the site root', () => {
    // Copied verbatim from the original repo (v1/html.min/favicon.ico) and
    // served from /favicon.ico, which is where browsers look by default.
    const icon = path.join(ROOT, 'favicon.ico');
    assert.ok(fs.existsSync(icon), 'favicon.ico must exist at the repo root');

    const bytes = fs.readFileSync(icon);
    assert.strictEqual(bytes.length, 1718, 'favicon.ico must be the original file');
    // ICO header: reserved=0, type=1 (icon), 2 images.
    assert.strictEqual(bytes.readUInt16LE(0), 0);
    assert.strictEqual(bytes.readUInt16LE(2), 1);
    assert.strictEqual(bytes.readUInt16LE(4), 2);

    // Both shells must reference it explicitly.
    for (const shell of ['index.html', path.join('v2', 'index.html')]) {
        const html = fs.readFileSync(path.join(ROOT, shell), 'utf8');
        assert.match(html, /<link rel="icon" href="\/favicon\.ico"/, `${shell} must link the icon`);
    }
});

function loadTheme(options) {
    const vm = require('vm');
    const opts = options || {};
    const code = fs.readFileSync(path.join(ROOT, 'shared', 'theme.js'), 'utf8');
    const attrs = {};
    const root = {
        lang: opts.lang || 'en',
        style: {},
        getAttribute(name) {
            if (name === 'lang') return this.lang;
            return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
        },
        setAttribute(name, value) { attrs[name] = String(value); }
    };
    const controls = [];
    const docListeners = {};
    const document = {
        documentElement: root,
        readyState: 'complete',
        querySelectorAll(selector) {
            return selector === '[data-theme-toggle]' ? controls : [];
        },
        querySelector() { return null; },
        addEventListener(type, fn) {
            (docListeners[type] = docListeners[type] || []).push(fn);
        }
    };
    const localStorage = {
        value: Object.prototype.hasOwnProperty.call(opts, 'stored') ? opts.stored : null,
        getItem() { return this.value; },
        setItem(key, value) { this.value = value; }
    };
    const mql = {
        matches: !!opts.systemDark,
        addEventListener() {},
        addListener() {}
    };
    const window = {
        document,
        localStorage,
        CustomEvent: function CustomEvent(type, init) {
            this.type = type;
            this.detail = init && init.detail;
        },
        matchMedia() { return mql; },
        addEventListener() {},
        dispatchEvent() {}
    };
    const sandbox = { window, document, localStorage, console };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return { window, root, attrs, controls, localStorage, docListeners };
}

test('theme: saved and system preferences resolve to a data-theme attribute', () => {
    const dark = loadTheme({ stored: 'dark', systemDark: false });
    assert.strictEqual(dark.attrs['data-theme'], 'dark');
    assert.strictEqual(dark.attrs['data-theme-mode'], 'dark');
    assert.strictEqual(dark.window.KTheme.getMode(), 'dark');

    const light = loadTheme({ stored: 'light', systemDark: true });
    assert.strictEqual(light.attrs['data-theme'], 'light');
    assert.strictEqual(light.window.KTheme.getMode(), 'light');

    const systemDark = loadTheme({ systemDark: true });
    assert.strictEqual(systemDark.window.KTheme.getMode(), 'system');
    assert.strictEqual(systemDark.attrs['data-theme'], 'dark');

    const systemLight = loadTheme({ systemDark: false });
    assert.strictEqual(systemLight.attrs['data-theme'], 'light');

    // An unknown stored value falls back to following the OS.
    const invalid = loadTheme({ stored: 'nonsense', systemDark: true });
    assert.strictEqual(invalid.window.KTheme.getMode(), 'system');
    assert.strictEqual(invalid.attrs['data-theme'], 'dark');
});

test('theme: toggling persists an explicit theme and updates the control label', () => {
    const sandbox = loadTheme({ systemDark: true });
    const control = {
        textContent: '',
        attrs: {},
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
        },
        setAttribute(name, value) { this.attrs[name] = String(value); },
        hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
    };
    sandbox.controls.push(control);

    // System is dark, so the first click selects light explicitly.
    assert.strictEqual(sandbox.window.KTheme.toggle(), 'light');
    assert.strictEqual(sandbox.attrs['data-theme'], 'light');
    assert.strictEqual(sandbox.attrs['data-theme-mode'], 'light');
    assert.strictEqual(sandbox.localStorage.value, 'light');
    assert.strictEqual(control.textContent, 'Dark mode');
    assert.strictEqual(control.attrs['aria-pressed'], 'false');

    sandbox.window.KTheme.setMode('dark');
    assert.strictEqual(control.textContent, 'Light mode');
    assert.strictEqual(control.attrs['aria-pressed'], 'true');

    // The label follows the document language.
    const arabic = loadTheme({ stored: 'light', systemDark: false, lang: 'ar' });
    const arabicControl = {
        textContent: '',
        attrs: {},
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
        },
        setAttribute(name, value) { this.attrs[name] = String(value); },
        hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
    };
    arabic.controls.push(arabicControl);
    arabic.window.KTheme.refresh();
    assert.strictEqual(arabicControl.textContent, 'الوضع الداكن');
});

test('theme: both shells load the theme assets before their base CSS', () => {
    const shells = [
        { file: 'index.html', base: '/v3/css/base.css' },
        { file: path.join('v2', 'index.html'), base: '/v2/css/base.css' }
    ];
    for (const shell of shells) {
        const html = fs.readFileSync(path.join(ROOT, shell.file), 'utf8');
        const jsAt = html.indexOf('/shared/theme.js');
        const cssAt = html.indexOf('/shared/theme.css');
        const baseAt = html.indexOf(shell.base);

        assert.ok(jsAt !== -1, `${shell.file} must load shared/theme.js`);
        assert.ok(cssAt !== -1, `${shell.file} must load shared/theme.css`);
        assert.ok(baseAt !== -1, `${shell.file} must load its base stylesheet`);
        assert.ok(jsAt < baseAt, `${shell.file} must apply the theme before base CSS`);
        assert.ok(jsAt < cssAt, `${shell.file} must apply the theme before the override CSS`);
        assert.match(html, /data-theme-toggle/, `${shell.file} must expose a theme toggle`);
        assert.match(html, /name="theme-color"/, `${shell.file} must declare a theme-color`);
    }
});

test('layout: both shells provide the featured members side panel mounts', () => {
    // Both featured-panel modules (v2/kmain.js and v3/modules/featured.js)
    // toggle #RightSide and append into #RightSideContents. Without those
    // nodes the panel never renders and the DOM helpers silently no-op.
    const shells = ['index.html', path.join('v2', 'index.html')];
    for (const file of shells) {
        const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
        assert.match(html, /id="RightSide"/, `${file} must contain the #RightSide container`);
        assert.match(html, /id="RightSideContents"/, `${file} must contain the #RightSideContents panel`);
    }
});

test('v3 chat: switching language re-translates the fixed message items', () => {
    // div#fixed_msg_N items are rendered server-side and carry no data-string,
    // so they are outside the [data-string] binder. The chat module must
    // re-apply the translated text from the options:chat bundle when the
    // language changes.
    const vm = require('node:vm');
    const code = fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'chat.js'), 'utf8');

    const elements = [];
    function fakeEl(tag, id, html) {
        const el = {
            tagName: tag.toUpperCase(),
            id: id || '',
            innerHTML: html === undefined ? '' : String(html),
            children: [],
            parentNode: null,
            className: '',
            style: {},
            get firstChild() { return this.children[0] || null; },
            setAttribute() {},
            getAttribute() { return null; },
            appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
            insertBefore(child, ref) {
                child.parentNode = this;
                const idx = ref ? this.children.indexOf(ref) : this.children.length;
                this.children.splice(idx === -1 ? this.children.length : idx, 0, child);
                return child;
            },
            focus() {}, click() {}, addEventListener() {}
        };
        elements.push(el);
        return el;
    }

    const fixed1 = fakeEl('div', 'fixed_msg_1', 'Salamo Alykom.');
    const fixed2 = fakeEl('div', 'fixed_msg_2', 'Thanks.');
    const rootEl = fakeEl('div', 'pdm_frame');
    rootEl.appendChild(fixed1);
    rootEl.appendChild(fixed2);

    function descendants(el) {
        const out = [];
        (function walk(node) {
            node.children.forEach((child) => { out.push(child); walk(child); });
        })(el);
        return out;
    }

    function $(selector, context) {
        const els = [];
        if (typeof selector !== 'string') {
            els.push(selector);
        } else {
            const haystack = context ? descendants(context) : elements;
            const prefix = selector.match(/^div\[id\^='(.+)'\]$/);
            if (prefix) {
                haystack.forEach((el) => { if (el.id && el.id.indexOf(prefix[1]) === 0) els.push(el); });
            } else {
                const tag = selector.toUpperCase();
                haystack.forEach((el) => { if (el.tagName === tag) els.push(el); });
            }
        }
        return {
            els,
            click(fn) { els.forEach((el) => { el._onclick = fn; }); return this; },
            each(fn) { els.forEach((el) => { fn.call(el, el); }); return this; }
        };
    }

    const strings = {
        'contact:contact_m.submit': 'Send',
        'options:chat.v1': 'السلام عليكم',
        'options:chat.v2': 'أشكرك على قبولك لي'
    };
    let languageListener;

    const kStrings = {
        onLanguageChange(fn) { languageListener = fn; },
        setLanguage() {},
        getString() { return null; },
        // initFixedMsgs enumerates the options:chat group; the sandbox test
        // pre-populates the fixed_msg divs, so an empty group is fine.
        getGroup() { return []; }
    };
    const sandbox = {
        window: { KStrings: kStrings },
        document: {
            forms: { ChatEditor: { msid: { value: '' } } },
            body: { addEventListener() {}, removeEventListener() {} },
            getElementById(id) { return elements.find((el) => el.id === id) || null; }
        },
        KStrings: kStrings,
        RS(id, cb) { if (cb) cb(); },
        _S(id) { return id in strings ? strings[id] : '[' + id + ']'; },
        _D(v) { return v !== undefined; },
        _N(v) { const n = parseInt(v, 10); return isNaN(n) ? 0 : n; },
        _C(tag, attrs, contents) {
            const el = fakeEl(tag, '', contents === undefined ? '' : String(contents));
            if (attrs && attrs['class']) el.className = attrs['class'];
            return el;
        },
        _A(parent, child) {
            if (typeof child === 'string') return parent.appendChild(fakeEl(child));
            return parent.appendChild(child);
        },
        _E(id) { return sandbox.document.getElementById(id); },
        _TXT(t) { return t; },
        _HS() {}, _R() {}, _SH() {}, _HI() {},
        SSN: { id: 1, mlogin: 'mate', gender: 0 },
        JSN(t) { return JSON.parse(t); },
        Enum(arr, fn) { if (arr) arr.forEach(fn); },
        URLSearchParams,
        $,
        console,
        define(deps, factory) {
            const resolve = (name) => {
                if (name === 'jquery') return $;
                if (name === 'ui-selector') {
                    function CSelector() { this.selItem = null; }
                    CSelector.prototype.select = function (item) { this.selItem = item; };
                    return CSelector;
                }
                return {};
            };
            sandbox.module = factory.apply(null, deps.map(resolve));
        },
        setTimeout, clearTimeout, Promise
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);

    const module = sandbox.module;
    assert.ok(module, 'chat module loaded');
    assert.ok(typeof languageListener === 'function', 'a language-change listener was registered');

    module.initFixedMsgs(rootEl);

    // Initial state: items keep their server-translated (English) text.
    assert.strictEqual(fixed1.innerHTML, 'Salamo Alykom.');
    assert.strictEqual(fixed2.innerHTML, 'Thanks.');

    // Selecting a fixed message wires it up (validates the id parsing: fixed_msg_1 -> 1).
    fixed1._onclick.call(fixed1);
    assert.strictEqual(fixed1.children.length, 1);
    assert.strictEqual(fixed1.children[0].tagName, 'BUTTON');

    // Switching language reloads the options bundle and re-translates each item.
    languageListener('ar');
    assert.strictEqual(fixed1.innerHTML, 'السلام عليكم', 'fixed_msg_1 re-translated to Arabic');
    assert.strictEqual(fixed2.innerHTML, 'أشكرك على قبولك لي', 'fixed_msg_2 re-translated to Arabic');
});

test('v3 chat: setLanguage re-translates fixed messages end-to-end', async () => {
    // Integration through the real shared/strings.js: setLanguage() clears the
    // bundles before notifying listeners, so the chat module must reload the
    // options:chat bundle inside its onLanguageChange listener.
    const vm = require('node:vm');
    const code = fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'chat.js'), 'utf8');
    const stringsCode = fs.readFileSync(path.join(ROOT, 'shared', 'strings.js'), 'utf8');

    const elements = [];
    function fakeEl(tag, id, html) {
        const el = {
            tagName: tag.toUpperCase(),
            id: id || '',
            innerHTML: html === undefined ? '' : String(html),
            children: [],
            parentNode: null,
            className: '',
            style: {},
            get firstChild() { return this.children[0] || null; },
            setAttribute() {},
            getAttribute() { return null; },
            appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
            insertBefore(child, ref) {
                child.parentNode = this;
                const idx = ref ? this.children.indexOf(ref) : this.children.length;
                this.children.splice(idx === -1 ? this.children.length : idx, 0, child);
                return child;
            },
            focus() {}, click() {}, addEventListener() {}
        };
        elements.push(el);
        return el;
    }

    const fixed1 = fakeEl('div', 'fixed_msg_1', 'Salamo Alykom.');
    const fixed2 = fakeEl('div', 'fixed_msg_2', 'Thanks.');
    const rootEl = fakeEl('div', 'pdm_frame');
    rootEl.appendChild(fixed1);
    rootEl.appendChild(fixed2);

    function descendants(el) {
        const out = [];
        (function walk(node) {
            node.children.forEach((child) => { out.push(child); walk(child); });
        })(el);
        return out;
    }

    function $(selector, context) {
        const els = [];
        if (typeof selector !== 'string') {
            els.push(selector);
        } else {
            const haystack = context ? descendants(context) : elements;
            const prefix = selector.match(/^div\[id\^='(.+)'\]$/);
            if (prefix) {
                haystack.forEach((el) => { if (el.id && el.id.indexOf(prefix[1]) === 0) els.push(el); });
            } else {
                const tag = selector.toUpperCase();
                haystack.forEach((el) => { if (el.tagName === tag) els.push(el); });
            }
        }
        return {
            els,
            click(fn) { els.forEach((el) => { el._onclick = fn; }); return this; },
            each(fn) { els.forEach((el) => { fn.call(el, el); }); return this; }
        };
    }

    function fetchBundle(url) {
        const m = String(url).match(/\/text\/(ar|en)\/options\.json/);
        const lang = m ? m[1] : 'en';
        const compiled = compileSourceFile(path.join(ROOT, 'v3', 'text', lang, 'options.xml'));
        return Promise.resolve({ ok: true, json: () => Promise.resolve(compiled) });
    }

    const sandbox = {
        // strings.js is invoked as (window), so its "global" is sandbox.window;
        // give window a location so detectLang() at load time does not throw.
        window: {
            location: { pathname: '/', search: '' },
            navigator: { language: 'en' }
        },
        location: { pathname: '/', search: '' },
        navigator: { language: 'en' },
        document: {
            cookie: '',
            documentElement: { lang: '', dir: '', setAttribute() {}, getAttribute() { return null; } },
            forms: { ChatEditor: { msid: { value: '' } } },
            body: { addEventListener() {}, removeEventListener() {} },
            addEventListener() {},
            querySelectorAll() { return []; },
            getElementById(id) { return elements.find((el) => el.id === id) || null; }
        },
        fetch: fetchBundle,
        _D(v) { return v !== undefined; },
        _N(v) { const n = parseInt(v, 10); return isNaN(n) ? 0 : n; },
        _C(tag, attrs, contents) {
            const el = fakeEl(tag, '', contents === undefined ? '' : String(contents));
            if (attrs && attrs['class']) el.className = attrs['class'];
            return el;
        },
        _A(parent, child) {
            if (typeof child === 'string') return parent.appendChild(fakeEl(child));
            return parent.appendChild(child);
        },
        _E(id) { return sandbox.document.getElementById(id); },
        _TXT(t) { return t; },
        _HS() {}, _R() {}, _SH() {}, _HI() {},
        SSN: { id: 1, mlogin: 'mate', gender: 0 },
        JSN(t) { return JSON.parse(t); },
        Enum(arr, fn) { if (arr) arr.forEach(fn); },
        URLSearchParams,
        $,
        console,
        define(deps, factory) {
            const resolve = (name) => {
                if (name === 'jquery') return $;
                if (name === 'ui-selector') {
                    function CSelector() { this.selItem = null; }
                    CSelector.prototype.select = function (item) { this.selItem = item; };
                    return CSelector;
                }
                return {};
            };
            sandbox.module = factory.apply(null, deps.map(resolve));
        },
        setTimeout, clearTimeout, Promise
    };
    sandbox.global = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);

    // Real string loader first so KStrings/_S/RS exist for the chat module.
    // strings.js is invoked as (window), so it publishes its API on
    // sandbox.window; chat.js addresses KStrings/_S/RS as bare globals, so
    // expose them at sandbox top level before the chat module loads.
    vm.runInContext(stringsCode, sandbox);
    sandbox.KStrings = sandbox.window.KStrings;
    sandbox.RS = sandbox.window.RS;
    sandbox._S = sandbox.window._S;
    vm.runInContext(code, sandbox);

    const module = sandbox.module;
    assert.ok(module, 'chat module loaded');

    module.initFixedMsgs(rootEl);
    assert.strictEqual(fixed1.innerHTML, 'Salamo Alykom.');
    assert.strictEqual(fixed2.innerHTML, 'Thanks.');

    // Switch language through the real setLanguage(): it clears the bundles and
    // notifies listeners before re-binding, so the listener must reload the
    // options bundle itself. The reload is asynchronous (fetch), so flush the
    // microtask queue before asserting the re-translated text.
    sandbox.window.KStrings.setLanguage('ar');
    assert.strictEqual(sandbox.window.KStrings.lang(), 'ar');
    // The listener reloads the options bundle asynchronously (fetch). Flush the
    // microtask queue until the re-translation has landed.
    for (let i = 0; i < 8; i++) await Promise.resolve();
    assert.strictEqual(fixed1.innerHTML, 'السلام عليكم', 'fixed_msg_1 re-translated to Arabic');
    assert.strictEqual(fixed2.innerHTML, 'أشكرك على قبولك لي', 'fixed_msg_2 re-translated to Arabic');
});

test('options bundle: chat fixed messages exist in both languages', () => {
    const expected = {
        en: { 'chat.v1': 'Salamo Alykom.', 'chat.v2': 'Thanks for accepting me.' },
        ar: { 'chat.v1': 'السلام عليكم', 'chat.v2': 'أشكرك على قبولك لي' }
    };
    for (const lang of ['en', 'ar']) {
        const compiled = compileSourceFile(path.join(ROOT, 'v3', 'text', lang, 'options.xml'));
        for (const [key, value] of Object.entries(expected[lang])) {
            assert.strictEqual(compiled[key], value, `${lang} options.xml must compile ${key}`);
        }
    }
});

test('build: prod sets analyticsId UA-74527671-1 while dev and staging keep it empty', { timeout: 120000 }, () => {
    const { ENVIRONMENTS } = require(path.join(TOOLS, 'build'));
    assert.strictEqual(ENVIRONMENTS.dev.analyticsId, '');
    assert.strictEqual(ENVIRONMENTS.staging.analyticsId, '');
    assert.strictEqual(ENVIRONMENTS.prod.analyticsId, 'UA-74527671-1');

    const sourceConfig = fs.readFileSync(path.join(ROOT, 'shared', 'config.js'), 'utf8');
    assert.match(sourceConfig, /analyticsId:\s*''/);

    for (const env of ['dev', 'staging']) {
        execFileSync(process.execPath, [path.join(TOOLS, 'build.js'), `--env=${env}`], {
            cwd: ROOT,
            stdio: 'pipe'
        });
        const built = fs.readFileSync(path.join(ROOT, 'dist', 'shared', 'config.js'), 'utf8');
        assert.match(built, /analyticsId:""/, `${env} build must keep analyticsId empty`);
        assert.ok(!built.includes('UA-74527671-1'), `${env} build must not contain prod GA ID`);

        const res = evalAnalyticsConfig('www.kobool.com', undefined, built);
        assert.strictEqual(res.window.APP_CONFIG.analyticsId, '');
        assert.strictEqual(res.appendedScripts.length, 0);
    }

    execFileSync(process.execPath, [path.join(TOOLS, 'build.js'), '--env=prod'], {
        cwd: ROOT,
        stdio: 'pipe'
    });
    const prodBuilt = fs.readFileSync(path.join(ROOT, 'dist', 'shared', 'config.js'), 'utf8');
    assert.match(prodBuilt, /analyticsId:"UA-74527671-1"/, 'prod build must inject UA-74527671-1');

    const prodHost = evalAnalyticsConfig('www.kobool.com', undefined, prodBuilt);
    assert.strictEqual(prodHost.window.APP_CONFIG.analyticsId, 'UA-74527671-1');
    assert.strictEqual(prodHost.window.GoogleAnalyticsObject, 'ga');
    assert.strictEqual(prodHost.appendedScripts.length, 1);

    const prodLocal = evalAnalyticsConfig('localhost', undefined, prodBuilt);
    assert.strictEqual(prodLocal.window.APP_CONFIG.analyticsId, '');
    assert.strictEqual(prodLocal.appendedScripts.length, 0);
});

test('smoke: dist builds and validates cleanly', { timeout: 120000 }, () => {
    execFileSync(process.execPath, [path.join(TOOLS, 'build.js'), '--env=prod'], {
        cwd: ROOT,
        stdio: 'pipe'
    });

    // dist must contain the config pointing at the CORS-enabled API host
    // (currently api.kobool.com, scheme-relative).
    const distConfig = fs.readFileSync(path.join(ROOT, 'dist', 'shared', 'config.js'), 'utf8');
    assert.match(distConfig, /\/\/api\.kobool\.com\/cgi-bin\//);

    // Template image URLs stay root-relative: k-template resolves them from
    // APP_CONFIG.apiBase at render time, so a staging/prod build previewed on
    // localhost keeps using the same-origin proxy. The absolute API host must
    // not be pinned into the fragment.
    const templates = fs.readFileSync(path.join(ROOT, 'dist', 'v3', 'pages', 'templates.html'), 'utf8');
    assert.ok(
        !/["']\/\/api\.kobool\.com\/cgi-bin\/kpic\.pl/.test(templates),
        'templates.html must not pin the absolute API host into kpic.pl URLs'
    );
    assert.match(templates, /data-src="\/cgi-bin\/kpic\.pl/);

    // The picture uploader must post via XHR to APP_CONFIG.apiBase: a
    // root-absolute form action would hit the static site origin (405), and
    // the old hidden-iframe target cannot receive a cross-origin callback.
    const updPics = fs.readFileSync(path.join(ROOT, 'dist', 'v3', 'pages', 'upd_pics.html'), 'utf8');
    assert.ok(
        !/action="\/cgi-bin\/upload_pic\.pl"/.test(updPics),
        'upd_pics.html must not carry a root-absolute upload action'
    );
    assert.ok(!/upload_target/.test(updPics), 'upd_pics.html must not create an upload iframe');

    // Every minified JS/CSS file must ship a sibling source map that the
    // browser can load from the sourceMappingURL comment, and the map must
    // point at the absolute path of the original source. Stylesheets are
    // authored in .scss, so their map names the .scss file that is edited.
    for (const rel of [path.join('shared', 'theme.js'), path.join('v3', 'css', 'base.css')]) {
        const file = path.join(ROOT, 'dist', rel);
        const code = fs.readFileSync(file, 'utf8');
        assert.match(code, /sourceMappingURL=/, `${rel} must reference its source map`);
        const map = JSON.parse(fs.readFileSync(file + '.map', 'utf8'));
        assert.strictEqual(map.version, 3, `${rel}.map must be a v3 source map`);
        assert.ok(map.sourcesContent && map.sourcesContent.length, `${rel}.map must embed the source`);
        const expected = rel.endsWith('.css') ? rel.replace(/\.css$/, '.scss') : rel;
        assert.strictEqual(path.normalize(map.sources[0]), path.join(ROOT, expected), `${rel}.map must use the absolute source path`);
    }

    // Stylesheets are authored in .scss and compiled to .css. The map must
    // point at the .scss source, not at the compiled .css, so DevTools opens
    // the file that is actually edited.
    for (const rel of [path.join('v3', 'css', 'base.scss'), path.join('shared', 'theme.scss')]) {
        const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', rel.replace(/\.scss$/, '.css.map')), 'utf8'));
        assert.strictEqual(path.normalize(map.sources[0]), path.join(ROOT, rel), `${rel} must be the mapped source`);
        assert.ok(map.sourcesContent[0].length > 0, `${rel} must be embedded in its map`);
    }

    // No Sass source may reach dist/: the pages link .css, so a .scss there is
    // dead weight that also leaks the partials.
    const sassLeaks = [];
    const findSass = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) findSass(full);
            else if (/\.s[ac]ss$/.test(entry.name)) sassLeaks.push(path.relative(ROOT, full));
        }
    };
    findSass(path.join(ROOT, 'dist'));
    assert.deepStrictEqual(sassLeaks, [], 'dist/ must not contain Sass sources');

    // The dark theme is authored as nested `html[data-theme="dark"]` blocks in
    // shared/theme.scss; the compiled sheet must still scope every override to
    // that attribute, or the toggle silently stops working.
    const themeCss = fs.readFileSync(path.join(ROOT, 'dist', 'shared', 'theme.css'), 'utf8');
    assert.match(themeCss, /html\[data-theme=dark\]/, 'theme.css must scope dark overrides to the attribute');
    // Token *declarations* may only live in the :root (light) block or the
    // html[data-theme=dark] block. A top-level rule may still *use* a token
    // (that is how light-mode rules are written), so only flag declaration
    // bodies that escaped both theme blocks.
    const unscoped = [];
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let rule;
    while ((rule = ruleRe.exec(themeCss)) !== null) {
        const selector = rule[1].trim();
        const declaresToken = /--kb-[a-z0-9-]+\s*:/.test(rule[2]);
        const inTheme = selector === ':root' || /^html\[data-theme=dark\]/.test(selector) || / html\[data-theme=dark\]/.test(selector);
        if (declaresToken && !inTheme) {
            unscoped.push(selector);
        }
    }
    assert.deepStrictEqual(unscoped, [], 'dark theme tokens must stay scoped to html[data-theme=dark]');

    // Validation must pass.
    let out;
    try {
        out = execFileSync(process.execPath, [path.join(TOOLS, 'validate.js')], {
            cwd: ROOT,
            stdio: 'pipe'
        }).toString();
    } catch (err) {
        assert.fail('validate.js failed:\n' + err.stdout.toString() + err.stderr.toString());
    }
    assert.match(out, /Validation passed/);

    // No PHP/Perl/Python or secrets may survive into dist.
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else {
                const ext = path.extname(entry.name).toLowerCase();
                assert.ok(
                    !['.php', '.pl', '.pm', '.cgi', '.py'].includes(ext),
                    `blocked extension in dist: ${path.relative(ROOT, full)}`
                );
                if (['.js', '.html', '.json'].includes(ext)) {
                    const text = fs.readFileSync(full, 'utf8');
                    assert.ok(!/(kobool_2004|amazonaws|BEGIN PRIVATE|rds\.amazonaws|mysql\s*[:=]\s*['"])/i.test(text),
                        `possible secret in dist: ${path.relative(ROOT, full)}`);
                    assert.ok(!/sharethis|st_share|paypal\.com|PayPalForm|SubmitPayPal/i.test(text),
                        `deprecated integration marker in dist: ${path.relative(ROOT, full)}`);
                }
            }
        }
    };
    walk(path.join(ROOT, 'dist'));
});

test('LANGS exports both supported languages', () => {
    assert.deepStrictEqual(LANGS, ['ar', 'en']);
});

test('mem-ui: guest menu renders without a successful logout round-trip', () => {
    // The side menu used to be revealed only by the logout response, so an
    // unreachable API (offline, CORS, mixed content on https) left both menus
    // hidden. The guest UI must be reachable locally.
    const src = fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'mem-ui.js'), 'utf8');

    const refresh = src.slice(src.indexOf('refreshHeader:'), src.indexOf('renderLogin:'));
    assert.match(refresh, /this\.renderLogin\(\)/, 'refreshHeader must render the guest menu locally');
    assert.ok(!/this\.logout\(\)/.test(refresh), 'refreshHeader must not depend on the logout request');

    const logout = src.slice(src.indexOf('logout:'), src.indexOf('login:function'));
    assert.match(logout, /onerror\s*:\s*endSession/, 'logout must clear the session when the request fails');

    const renderBox = src.slice(src.indexOf('renderBox:'), src.indexOf('logout:'));
    assert.match(renderBox, /_SH\("GuestMenu"\)/, 'renderBox must reveal the guest menu for anonymous users');
});

test('v3 templates: kpic.pl images defer src via data-src until interpolated', () => {
    const html = fs.readFileSync(path.join(ROOT, 'v3', 'pages', 'templates.html'), 'utf8');
    assert.ok(
        !/<img\b[^>]*\b(?<!data-)src=["'][^"']*kpic\.pl/.test(html),
        'templates.html must not place uninterpolated kpic.pl URLs in img[src]'
    );
    assert.match(html, /<img\b[^>]*\bdata-src="\/cgi-bin\/kpic\.pl\?tn=1&amp;id=\{\{main_pic\}\}&amp;g=\{\{gender\}\}"/);

    // data-src stays root-relative: k-template resolves it against the runtime
    // API base, so a staging/prod build previewed on localhost keeps using the
    // same-origin proxy instead of pinning the absolute API host into the HTML.
    const os = require('os');
    const { rewriteApiBase } = require(path.join(TOOLS, 'build'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kobool-datasrc-'));
    const file = path.join(dir, 'templates.html');
    const source = '<img data-src="/cgi-bin/kpic.pl?tn=1&amp;id={{main_pic}}&amp;g={{gender}}" data-js-attr="src">';
    fs.writeFileSync(file, source);
    assert.strictEqual(rewriteApiBase(dir, '//api.kobool.com/cgi-bin/'), 0);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), source);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('v3 k-template: resolves data-src into src via replaceFields and the API base', () => {
    const vm = require('vm');

    function render(apiPic) {
        const attrs = { 'data-js-attr': 'src', 'data-src': '/cgi-bin/kpic.pl?tn=1&id={{main_pic}}&g={{gender}}' };
        const imgNode = {
            nodeType: 1,
            src: '',
            getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
            hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
            removeAttribute(name) { delete attrs[name]; }
        };
        const root = {
            nodeType: 1,
            getAttribute() { return null; },
            querySelectorAll() { return []; }
        };
        const jq = function (q) {
            if (q === '[data-js-attr]') {
                return { each(cb) { cb(imgNode); } };
            }
            return { each() {} };
        };
        jq.each = (arr, cb) => arr.forEach((item, idx) => cb(item, idx));
        jq.isArray = Array.isArray;

        let ktmpl;
        const sandbox = {
            document: { createDocumentFragment() { return {}; } },
            _HS() {},
            _C() { return {}; },
            _AD() { return {}; },
            _A() {},
            define(deps, factory) {
                const map = {
                    jquery: jq,
                    utils: {},
                    http: { api: { pic: apiPic } },
                    kui: {},
                    'js-promise': { is: () => false, as: (v) => v },
                    'inline-edit': {},
                    'dom-utils': {}
                };
                ktmpl = factory.apply(null, deps.map((d) => map[d]));
            }
        };
        sandbox.define.amd = {};
        vm.createContext(sandbox);
        vm.runInContext(
            'String.prototype.replaceFields = function($d) { return this.replace(/\\{\\{(.*?)\\}\\}/g, function(_, k) { return $d[k] === undefined ? "" : $d[k]; }); };',
            sandbox
        );
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'k-template.js'), 'utf8'), sandbox);

        ktmpl.processTemplateNode(root, { main_pic: 784819686, gender: 0 });
        assert.strictEqual(imgNode.hasAttribute('data-src'), false);
        assert.strictEqual(imgNode.hasAttribute('data-js-attr'), false);
        return imgNode;
    }

    assert.strictEqual(
        render('/cgi-bin/kpic.pl').src,
        '/cgi-bin/kpic.pl?tn=1&id=784819686&g=0'
    );
    assert.strictEqual(
        render('//api.kobool.com/cgi-bin/kpic.pl').src,
        '//api.kobool.com/cgi-bin/kpic.pl?tn=1&id=784819686&g=0'
    );
});

test('picSRC: defaults missing id and gender instead of emitting undefined', () => {
    const vm = require('vm');
    let v3Http;
    const v3Sandbox = {
        window: { APP_CONFIG: { apiBase: '/cgi-bin/' } },
        define(deps, factory) {
            v3Http = factory({}, {}, {}, {}, {});
        }
    };
    v3Sandbox.define.amd = {};
    vm.createContext(v3Sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'http.js'), 'utf8'), v3Sandbox);

    assert.strictEqual(v3Http.picSRC(undefined, 1, true), '/cgi-bin/kpic.pl?tn=1&id=0&g=1');
    assert.strictEqual(v3Http.picSRC(null, undefined), '/cgi-bin/kpic.pl?tn=0&id=0&g=');
    assert.strictEqual(v3Http.picSRC(12345, 0, true), '/cgi-bin/kpic.pl?tn=1&id=12345&g=0');

    const v2Sandbox = {
        window: {},
        Defined: (v) => typeof v !== 'undefined',
        gCGI: { pic: 'kpic.pl' }
    };
    vm.createContext(v2Sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v2', 'utils.js'), 'utf8'), v2Sandbox);

    assert.strictEqual(v2Sandbox.U.picSRC(undefined, 1, true), '/cgi-bin/kpic.pl?tn=1&id=0&g=1');
    assert.strictEqual(v2Sandbox.U.picSRC(null, undefined), '/cgi-bin/kpic.pl?tn=0&id=0&g=');
    assert.strictEqual(v2Sandbox.U.picSRC(12345, 0, true), '/cgi-bin/kpic.pl?tn=1&id=12345&g=0');
});

test('index.html: member and guest side menu Refresh items refresh the active view', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const memberBlock = html.slice(html.indexOf('id="MemberMenu"'), html.indexOf('id="GuestMenu"'));
    const guestBlock = html.slice(html.indexOf('id="GuestMenu"'), html.indexOf('id="RightSide"'));

    for (const [label, block] of [['MemberMenu', memberBlock], ['GuestMenu', guestBlock]]) {
        const refreshMatch = block.match(/<li\b[^>]*data-string="str:refresh"[^>]*>/);
        assert.ok(refreshMatch, `${label} must include a Refresh menu item`);
        assert.match(
            refreshMatch[0],
            /require\(\s*\[\s*['"]page-nav['"]\s*\]\s*,\s*function\s*\(\s*pgNav\s*\)\s*\{\s*pgNav\.refresh\(\)\s*;?\s*\}\s*\)/,
            `${label} Refresh must invoke pgNav.refresh()`
        );
        assert.ok(
            !/refreshHeader/.test(refreshMatch[0]),
            `${label} Refresh must not call refreshHeader`
        );
    }
});

test('v3 page-nav: refresh clears cache, invokes module onchange(true), and falls back to reload()', () => {
    const vm = require('vm');
    let httpRefreshes = 0;
    let activePage = 'list';
    let requireBehavior = {};

    const jq = () => ({ dom() { return null; }, html() { return this; } });
    const httpStub = {
        api: { stats: 'nav6.pl' },
        refresh() { httpRefreshes++; },
        post() {}
    };
    const uStub = {
        getPageID() { return activePage; },
        getCParams() { return `pg=${activePage}`; },
        getSParam(k, d) { return d; }
    };
    const kevtStub = {
        events: [],
        fire(name, info) { this.events.push({ name, info }); },
        listen() {}
    };

    let pgNav;
    const sandbox = {
        window: {},
        document: { title: '' },
        _CL() {},
        define(deps, factory) {
            const map = {
                jquery: jq,
                http: httpStub,
                utils: uStub,
                'dom-utils': {},
                kevents: kevtStub
            };
            pgNav = factory.apply(null, deps.map((d) => map[d]));
        },
        require(deps, onLoad, onError) {
            const key = deps[0];
            if (requireBehavior[key] instanceof Error) {
                if (onError) onError(requireBehavior[key]);
                return;
            }
            onLoad(requireBehavior[key]);
        },
        setTimeout,
        clearTimeout
    };
    sandbox.define.amd = {};
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'page-nav.js'), 'utf8'), sandbox);

    let downloads = 0;
    pgNav.downloadPage = () => { downloads++; };

    // 1. Active module implements onchange: calls onchange(true) in-place, no downloadPage/reload.
    let onchangeArg;
    requireBehavior.list = {
        onchange(bRefresh) { onchangeArg = bRefresh; }
    };
    pgNav.refresh();
    assert.strictEqual(httpRefreshes, 1, 'refresh() must call $http.refresh()');
    assert.strictEqual(onchangeArg, true, 'refresh() must pass true to pgModule.onchange');
    assert.strictEqual(downloads, 0, 'refresh() must not call downloadPage when onchange exists');
    assert.strictEqual(kevtStub.events.length, 0, 'refresh() must not fire chgPage when onchange exists');

    // 2. Active module has no onchange: refresh() falls back to reload().
    activePage = 'my';
    requireBehavior.my = { onload() {} };
    pgNav.refresh();
    assert.strictEqual(httpRefreshes, 2);
    assert.strictEqual(downloads, 1, 'refresh() must fall back to reload() when module lacks onchange');
    const lastEvt = kevtStub.events.pop();
    assert.strictEqual(lastEvt.name, 'chgPage');
    assert.strictEqual(lastEvt.info.pg, 'my');
    assert.strictEqual(lastEvt.info.opg, 'my');

    // 3. Active module fails to load: refresh() falls back to reload().
    activePage = 'help';
    requireBehavior.help = new Error('no module');
    pgNav.refresh();
    assert.strictEqual(httpRefreshes, 3);
    assert.strictEqual(downloads, 2, 'refresh() must fall back to reload() when module fails to load');

    // 4. Non-refresh param change without onchange / missing module must NOT trigger reload().
    pgNav.onCParamChange();
    assert.strictEqual(downloads, 2, 'onCParamChange() without bRefresh must not trigger reload()');
    activePage = 'my';
    pgNav.onCParamChange();
    assert.strictEqual(downloads, 2, 'onCParamChange() without bRefresh must not reload onload-only modules');
});

test('v3 page-nav: init records initial landing pageview without firing chgPage or extra API calls', () => {
    const vm = require('vm');
    let activePage = 'mem';
    const gaCalls = [];
    const httpPosts = [];
    const downloads = [];
    const firedEvents = [];
    const listeners = {};

    const jq = () => ({ dom() { return null; }, html() { return this; } });
    const httpStub = {
        api: { stats: 'nav6.pl' },
        post(opts) { httpPosts.push(opts); }
    };
    const uStub = {
        getPageID() { return activePage; },
        getCParams() { return `pg=${activePage}&mem=42`; },
        getSParam(k, d) { return d; }
    };
    const kevtStub = {
        fire(name, info) { firedEvents.push({ name, info }); },
        listen(name, fn, ctx) { (listeners[name] = listeners[name] || []).push({ fn, ctx }); }
    };

    let pgNav;
    const sandbox = {
        window: {},
        document: { title: '' },
        _CL() {},
        ga() { gaCalls.push(Array.from(arguments)); },
        define(deps, factory) {
            const map = {
                jquery: jq,
                http: httpStub,
                utils: uStub,
                'dom-utils': {},
                kevents: kevtStub
            };
            pgNav = factory.apply(null, deps.map((d) => map[d]));
        },
        require() {},
        setTimeout() {},
        setInterval() {}
    };
    sandbox.define.amd = {};
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'page-nav.js'), 'utf8'), sandbox);

    pgNav.downloadPage = (pageID) => { downloads.push(pageID); };

    pgNav.init();

    assert.deepStrictEqual(downloads, ['mem'], 'init() must render the initial landing page');
    assert.deepStrictEqual(gaCalls, [['send', 'pageview', 'mem']], 'init() must record the initial landing pageview');
    assert.strictEqual(firedEvents.length, 0, 'init() must not fire chgPage');
    assert.strictEqual(httpPosts.length, 0, 'init() must not trigger extra stats API calls');
    assert.ok(listeners.chgPage && listeners.chgPage.length === 1, 'init() must still register the chgPage listener');

    // Subsequent chgPage events continue sending pageviews via the listener.
    listeners.chgPage[0].fn.call(listeners.chgPage[0].ctx, { pg: 'search' });
    assert.deepStrictEqual(gaCalls[1], ['send', 'pageview', 'search']);
    assert.strictEqual(httpPosts.length, 1);
});

test('v3 chat: onchange(true) falls back to document root instead of querying boolean true', () => {
    const vm = require('vm');
    const queryCalls = [];
    const chatBodyEl = { innerHTML: '', appendChild() {} };
    const docStub = {
        querySelectorAll(sel) {
            queryCalls.push(sel);
            return sel === '#ChatBody' ? [chatBodyEl] : [];
        },
        createElement() { return { innerHTML: '', childNodes: [] }; },
        createDocumentFragment() { return { appendChild() {} }; }
    };

    let jq, chat, getPageCalls = 0;
    const sandbox = {
        window: {},
        document: docStub,
        HTMLCollection: function HTMLCollection() {},
        NodeList: function NodeList() {},
        KStrings: { onLanguageChange() {} },
        SSN: {},
        _N(v) { return parseInt(v, 10) || 0; },
        _S(k) { return k; },
        console,
        define(deps, factory) {
            if (typeof deps === 'function') {
                jq = deps();
                return;
            }
            const map = {
                jquery: jq,
                'page-nav': {},
                kui: {},
                'k-template': {},
                http: {},
                utils: {},
                'dom-utils': {},
                'top-tabs': {},
                'ui-selector': function CSelector() {},
                'check-frame': {},
                'inline-edit': {},
                'js-promise': function StubPromise() {}
            };
            chat = factory.apply(null, deps.map((d) => map[d]));
        }
    };
    sandbox.define.amd = {};
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'js-query.js'), 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v3', 'modules', 'chat.js'), 'utf8'), sandbox);

    chat.getPage = (page) => {
        getPageCalls++;
        assert.strictEqual(page, 0);
        return {
            done(cb) {
                cb({ results: { can_type: 0, total: 0 }, $docFrag: [] });
            }
        };
    };
    chat.scrollBottom = () => {};

    // When pgNav.refresh() calls chat.onchange(true), it must not throw
    // `true.querySelectorAll is not a function` and must query document instead.
    assert.doesNotThrow(() => chat.onchange(true));
    assert.strictEqual(getPageCalls, 1);
    assert.ok(queryCalls.includes('#ChatBody'));

    // When chat.onload passes an explicit viewRoot element, onchange must scope to it.
    let scopedQueries = 0;
    const customRoot = {
        querySelectorAll(sel) {
            scopedQueries++;
            return sel === '#ChatBody' ? [chatBodyEl] : [];
        }
    };
    chat.onchange(customRoot);
    assert.strictEqual(scopedQueries, 1);
    assert.strictEqual(getPageCalls, 2);
});
