/**
 * Runtime configuration. Loaded before any app script.
 *
 * The build replaces apiBase and analyticsId in dist/ with environment-specific
 * values:
 *   - dev:     apiBase=/cgi-bin/ (same origin; tools/serve.js proxies), analyticsId=''
 *   - staging: apiBase=//api.kobool.com/cgi-bin/, analyticsId=''
 *   - prod:    apiBase=//api.kobool.com/cgi-bin/, analyticsId='UA-74527671-1'
 *
 * The base is scheme-relative (//api.kobool.com) so it inherits the page's
 * scheme: http today, https once TLS is terminated in front of the API host.
 */
window.APP_CONFIG = {
    apiBase: '/cgi-bin/',
    siteBase: '',
    defaultLang: 'ar',
    supportedLangs: ['ar', 'en'],
    analyticsId: '',
    blogUrl: ''
};

/**
 * Local previews (localhost / 127.0.0.1) use the same-origin /cgi-bin/ base so
 * every API call goes through tools/serve.js's proxy instead of crossing to the
 * API host, and clear analyticsId so local previews of a prod build do not send
 * hits to production GA. Served from any other host, the built values stand.
 */
(function (global) {
    'use strict';
    var host = global.location && global.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
        global.APP_CONFIG.apiBase = '/cgi-bin/';
        global.APP_CONFIG.analyticsId = '';
    }
})(window);

/**
 * Analytics shim.
 *
 * The legacy modules call ga() unconditionally. When no measurement ID is
 * configured the calls become no-ops instead of throwing ReferenceError.
 */
(function (global) {
    'use strict';
    var config = global.APP_CONFIG || {};
    if (typeof global.ga === 'function') return;

    if (config.analyticsId) {
        global.GoogleAnalyticsObject = 'ga';
        global.ga = function () {
            (global.ga.q = global.ga.q || []).push(arguments);
        };
        global.ga.l = Date.now();
        var doc = global.document || document;
        var script = doc.createElement('script');
        script.async = true;
        script.src = 'https://www.google-analytics.com/analytics.js';
        doc.head.appendChild(script);
        global.ga('create', config.analyticsId, 'auto');
    } else {
        global.ga = function () {};
    }
})(window);
