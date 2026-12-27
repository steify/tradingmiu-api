/* Página de documentação: escolhe o idioma e abre o Scalar com tudo o que enviaria dados para fora desligado.
   Endereço com idioma fixo: /api/docs?lang=pt */
(function () {
  var NAMES = { en: 'English', pt: 'Português', es: 'Español', de: 'Deutsch', fr: 'Français', it: 'Italiano', nl: 'Nederlands', sv: 'Svenska', pl: 'Polski', uk: 'Українська', ru: 'Русский', tr: 'Türkçe', ar: 'العربية', he: 'עברית', fa: 'فارسی', ur: 'اردو', hi: 'हिन्दी', id: 'Bahasa Indonesia', ms: 'Bahasa Melayu', fil: 'Filipino', vi: 'Tiếng Việt', th: 'ไทย', ja: '日本語', ko: '한국어', 'zh-CN': '简体中文', 'zh-TW': '繁體中文' };
  var KEY = 'tm-docs-lang', ALIAS = { tl: 'fil', iw: 'he', 'in': 'id', zh: 'zh-CN', 'zh-hk': 'zh-TW', 'zh-mo': 'zh-TW', 'zh-hant': 'zh-TW' };
  function known(tag) {
    var t = String(tag || ''), low = t.toLowerCase();
    for (var k in NAMES) if (k.toLowerCase() === low) return k;
    for (var a in ALIAS) if (low === a || (a !== 'zh' && low.indexOf(a + '-') === 0)) return ALIAS[a];
    var i = t.indexOf('-'); return i > 0 ? known(t.slice(0, i)) : '';
  }
  var saved = ''; try { saved = localStorage.getItem(KEY) || ''; } catch (e) { /* sem armazenamento */ }
  var lang = known(new URLSearchParams(location.search).get('lang')) || known(saved);
  (navigator.languages || [navigator.language]).forEach(function (l) { lang = lang || known(l); });
  lang = lang || 'en';
  var rtl = /^(ar|he|fa|ur)$/.test(lang);
  document.documentElement.lang = lang; document.documentElement.dir = rtl ? 'rtl' : 'ltr';

  var sel = document.getElementById('lang');
  Object.keys(NAMES).forEach(function (k) { var o = document.createElement('option'); o.value = k; o.textContent = NAMES[k]; o.selected = k === lang; sel.appendChild(o); });
  sel.addEventListener('change', function () {
    try { localStorage.setItem(KEY, sel.value); } catch (e) { /* vale só nesta visita */ }
    location.href = location.pathname + '?lang=' + encodeURIComponent(sel.value) + location.hash;
  });

  Scalar.createApiReference('#app', {
    url: '/api/docs/openapi.' + lang + '.json',
    baseServerURL: location.origin,
    localization: { locale: lang, direction: rtl ? 'rtl' : 'ltr', translations: (window.DOCS_UI || {})[lang] || {} },
    proxyUrl: '',
    telemetry: false,
    agent: { disabled: true },
    mcp: { disabled: true },
    showDeveloperTools: 'never',
    hideClientButton: true,
    withDefaultFonts: false,
    persistAuth: false,
    theme: 'default',
    defaultHttpClient: { targetKey: 'shell', clientKey: 'curl' },
    customCss: ':root{--scalar-custom-header-height:44px;--scalar-font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--scalar-font-code:ui-monospace,SFMono-Regular,Consolas,monospace}.light-mode{--scalar-color-accent:#4a5be0}.dark-mode{--scalar-color-accent:#8fa3ff;--scalar-background-1:#0b1320;--scalar-background-2:#121c2c;--scalar-background-3:#1b2739;--scalar-border-color:#243247}[dir=rtl] .t-doc__sidebar .group\\/group-button>.absolute.right-1{right:auto;left:.25rem}',
  });
})();
