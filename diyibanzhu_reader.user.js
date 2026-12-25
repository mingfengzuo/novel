// ==UserScript==
// @name         第一版主阅读模式
// @namespace    local.novel.diyibanzhu-reader
// @version      1.4.0
// @description  小说网站阅读模式：一章多页自动拼成一页、读到章末自动接下一章、字号行距背景可调、把网站的硬换行接回整段、屏蔽广告和复制限制、记住每本书读到哪。第一版主（diyibanzhu）、搬山人（banshanren）专门适配过；别的小说站自动识别正文和上一章 / 下一章，在章节页点右下角「阅读模式」开启，认不准可以在油猴菜单里手动选正文区域。宝书友论坛（baoshuyou）帖子里的 txt / zip / rar / 7z 小说附件不用下载，点「在线阅读」直接在网页里看
// @match        *://*/*
// @require      https://cdn.jsdelivr.net/npm/7z-wasm@1.2.0/7zz.umd.js
// @run-at       document-start
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      self
// @connect      cdn.jsdelivr.net
// @connect      *
// ==/UserScript==

/*
 * 页面结构（2026-12 手机版）。同一套模板有两种网址，不同域名用的不一样：
 *   书页     /list/<书号>.html                    或 /wap.php?action=list&id=<书号>（目录翻页 &pageno=n）
 *   章节页   /view/<章节号>.html，第 n 页 _<n>.html  或 /wap.php?action=article&id=<章节号>，第 n 页 &fenye=n
 *            全部章节在书页的 .chapter-list ul.list；分类页是 /list/<分类号>.html 或 action=list&type=top&id=…
 *            h1.page-title「【书名】章名」；正文 #nr1，行与行之间是 <br>，段落之间空一行，
 *            原文按固定宽度硬换行，一段话会被切成好几行，翻页处也可能把一段切开；
 *            分页链接 center.chapterPages（在 #nr1 里面），上一章/下一章在 .page-control a.prev / a.next
 * 早年网站还有两种反抓取：个别字换成 /toimg/data/*.png 小图片；部分页面段落先打乱、再用 JS 排回去。
 * 这里都做了兼容：图片字原样显示、点一下可以标注成文字；检测到打乱的页面就放进隐藏 iframe，等网站 JS 排好再取。
 *
 * 搬山人小说网（banshanren.com，2026-12）：和第一版主一样按章节网址翻，代码共用，各站不同处在 SITE_CONF 和 parseBsrChapter。
 *   书页 /novel/<书名拼音>，章节页 /novel/<书名拼音>/<章节号>；繁体版前面多一段 /zh-hant，页面结构一样。
 *   一章一页，不分页。.chapter_head_box 里有书名链接和 a[title="上一章"] / a[title="下一章"]（第一章、最后一章那边只有灰图标，没有链接）；
 *   正文 .chapter_content_box：h2 是章名，每段一个 <p>，段尾 span.z / span.nz 是段评数（要去掉）。目录在书页 .catalog_box .chapter_list。
 *   页面里的 crypto-js、decrypt.worker.js 只用来解封面和头像图片，正文是明文。
 *
 * 宝书友论坛（Discuz! 论坛，帖子页 /thread-<帖子号>-1-1.html，有好几个域名）：小说是帖子附件，txt 或 zip / rar / 7z 压缩包。
 *   附件链接 a[href*="mod=attachment"]，id 是 aid<附件号>；aid 参数是 base64，解开第一段也是附件号。
 *   论坛装了附件美化插件，帖子边加载边改：链接挪进 p.buttons、文字改成「下载」，文件名在同一块的 span.attachname。
 *   没买的收费附件，链接是 mod=misc&action=attachpay。txt 开头有论坛加的「本文件由…上传」，上下各一行横线。
 *   做法：附件链接后面加「在线阅读」，用网页自己的登录状态取附件；压缩包用 7-Zip 的 wasm 版（7z-wasm）在浏览器里解开；
 *   txt 按「第 n 章」分章，用同一个阅读界面看。读的时候网址带 #read-<附件号>，刷新还在原处，后退回到帖子。
 *   取到的正文存在浏览器 IndexedDB（只留最近 5 本），再打开不用重新下载，不会往电脑里存文件。
 *   帖子页结构对照过用户存下的 novel/thread-927216-1-1.html（2026-12，电脑版模板，没有 viewport）。
 *
 * 其他网站（通用识别，SITE = 'auto'）：脚本在所有网站上都加载，但没开过的网站上什么也不改，
 *   只在页面像小说章节（有「上一章 / 下一章」链接、有一大块正文）时在右下角放一个「阅读模式」按钮，点了就记住这个网站。
 *   正文：数每个块里直接含的文字（一段一个 <p> 的算到外面那层，链接、标题、导航不算），字最多的块就是正文；
 *   上一章 / 下一章 / 目录：按链接文字认（文字是空的看 title、图片 alt），认不到再找笔趣阁一类模板 JS 里的 next_page 之类变量；
 *   一章分几页的：跟「下一页」链接或 2、3、4 页码链接往下取，取到的页标题和本章不一样就当成下一章。
 *   正文是网页 JS 后填进去的，就放进隐藏 iframe 等它填好再取。认不准时在油猴菜单「手动选正文区域」点一下正文，按域名记住。
 *   网站规则存在 sites[域名]；进度的书号是「目录链接（没有就用章节所在目录）的 域名+路径」。
 */
(function () {
  'use strict';
  if (window.top !== window.self) return;

  // bsy：宝书友论坛（books1.baoshuyou.net、baoshuyou2027.com 等）；bsr：搬山人；dybz：第一版主；auto：其他网站，通用识别
  // 专门适配的网站改版、认不出正文时，也会临时换成 auto
  const HOST = location.hostname;
  let SITE = /(^|\.)baoshuyou\d*\.[a-z]+$/i.test(HOST) ? 'bsy'
    : /(^|\.)banshanren\d*\.[a-z]+$/i.test(HOST) ? 'bsr'
      : /(^|\.)\d*diyibanzhu\.[a-z]+$/i.test(HOST) ? 'dybz' : 'auto';
  const READ_HASH_RE = /^#read-(\d+)$/;

  // 按章节网址翻页的站各自的页面结构：content 正文容器，strip 正文里要去掉的东西，
  // bookMark 有它才算书页，resumeAfter / resumeBefore「上次读到」放在它后面 / 前面，chapterLinks 书页目录里的章节链接，
  // chapterMark 章节页模板还在的标志（有它却没有正文，是要登录 / 购买的章节，不退回通用识别）
  const SITE_CONF = {
    dybz: {
      content: '#nr1', strip: 'center, .chapterPages', bookMark: 'p.info', resumeAfter: '.mod.detail', chapterLinks: '.chapter-list a[href]',
      chapterMark: 'h1.page-title, .page-control',
    },
    bsr: {
      content: '.chapter_content_box', strip: 'h2, span.z, span.nz, span[class*="count_"]',
      bookMark: '.catalog_box', resumeBefore: '.catalog_box', chapterLinks: '.catalog_box .chapter_list a[href]',
      chapterMark: '.chapter_head_box',
    },
  };
  const CONF = SITE_CONF[SITE] || SITE_CONF.dybz;

  // ------------------------------------------------------------ 存储（Tampermonkey 存储跨域名，换网址进度不丢）

  const LS_PREFIX = 'dybz-reader:';
  const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';

  function load(key, def) {
    try {
      if (hasGM) {
        const v = GM_getValue(key);
        return v === undefined ? def : v;
      }
      const raw = localStorage.getItem(LS_PREFIX + key);
      return raw == null ? def : JSON.parse(raw);
    } catch (e) {
      return def;
    }
  }

  function save(key, val) {
    try {
      if (hasGM) GM_setValue(key, val);
      else localStorage.setItem(LS_PREFIX + key, JSON.stringify(val));
    } catch (e) {
      console.warn('[第一版主阅读模式] 保存失败', e);
    }
  }

  const DEFAULTS = {
    enabled: true, fontSize: 20, lineHeight: 1.8, width: 720,
    theme: 'paper', font: 'sans', reflow: true, autoNext: true,
  };
  const settings = Object.assign({}, DEFAULTS, load('settings', {}));
  const saveSettings = () => save('settings', settings);
  const glyphs = load('glyphs', {});   // 图片字文件名 → 用户标注的文字

  // 通用识别的网站规则，按域名存：on 本站开了阅读模式；content 手动选的正文区域（CSS 选择器）；
  // pat 认出来的章节网址格式（数字换成 \d+），用来一开始就藏起原网页；noAsk 不再提示
  const rule = Object.assign({}, load('sites', {})[HOST]);

  function saveRule(patch) {
    const all = load('sites', {});
    const r = Object.assign({}, all[HOST]);
    for (const [k, v] of Object.entries(patch)) {
      if (v == null) delete r[k];
      else r[k] = v;
    }
    all[HOST] = r;
    save('sites', all);
    for (const k of Object.keys(rule)) delete rule[k];
    Object.assign(rule, r);
  }

  const THEMES = {
    white: { label: '白', bg: '#ffffff', fg: '#262626', sub: '#8c8c8c', line: '#e8e8e8', bar: 'rgba(255,255,255,.94)', btn: '#f0f0f0', accent: '#2f6fde' },
    paper: { label: '纸', bg: '#f6f0e3', fg: '#3b3226', sub: '#998d78', line: '#e2d7c0', bar: 'rgba(246,240,227,.94)', btn: '#ebe1cc', accent: '#9a6b35' },
    green: { label: '绿', bg: '#d5e9d5', fg: '#22331f', sub: '#6b8a6b', line: '#bdd6bd', bar: 'rgba(213,233,213,.94)', btn: '#c3dec3', accent: '#3d7a45' },
    night: { label: '夜', bg: '#17181a', fg: '#a9a9a9', sub: '#6b6b6b', line: '#2b2c2f', bar: 'rgba(23,24,26,.94)', btn: '#26272a', accent: '#8aa4c8', dark: true },
  };
  const FONTS = {
    sans: { label: '黑体', css: 'system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif' },
    serif: { label: '宋体', css: '"Songti SC", STSong, "Noto Serif CJK SC", "Source Han Serif SC", SimSun, serif' },
    kai: { label: '楷体', css: '"Kaiti SC", STKaiti, KaiTi, BiauKai, serif' },
  };
  const LIMITS = { fontSize: [14, 32, 1], lineHeight: [1.3, 2.6, 0.1], width: [480, 1200, 40] };

  const INDENT_RE = /^(?:[\u3000\u00a0\t]|\s{2,})/;             // 段首缩进
  const SENTENCE_END_RE = /[。！？!?…」』”"’）)】\]～~—.]$/;     // 一段话已经说完
  const JUNK_LINE_RES = [/^本章未完.*继续阅读/, /^\[\s*本章完\s*\]$/, /^最新章节请访问/];
  const BAR_H = 44;

  // ------------------------------------------------------------ 尽早处理：先藏原网页，免得广告闪一下；拦住网站自己的事件

  const PAGE_CSS = `
html.dybz-on, html.dybz-on body { background: var(--dybz-bg, #f6f0e3) !important; height: auto !important; min-height: 100% !important; overflow: visible !important; }
html.dybz-on body { margin: 0 !important; padding: 0 !important; width: auto !important; max-width: none !important; }
html.dybz-on body > :not(#dybz-root) { display: none !important; }
.dybz-resume { display: flex; align-items: center; gap: 8px; margin: 8px 10px; padding: 10px 12px; border: 1px solid #e6d3a8; border-radius: 8px; background: #fbf4e4; color: #5c4a2a; font-size: 14px; line-height: 1.5; }
.dybz-resume small { color: #a08d6a; margin-left: 4px; }
.dybz-resume a { margin-left: auto; flex: none; padding: 6px 14px; border-radius: 6px; background: #b39a6c; color: #fff !important; text-decoration: none; }
a.dybz-last { font-weight: bold; color: #c0392b !important; }
a.dybz-last::after { content: "  ← 上次读到"; font-weight: normal; font-size: 12px; }
a.dybz-read { display: inline-block; margin: 0 6px; padding: 0 10px; border-radius: 10px; background: #b39a6c; color: #fff !important; font: 12px/22px system-ui, sans-serif; text-decoration: none !important; vertical-align: middle; white-space: nowrap; }
a.dybz-read small { margin-left: 5px; font-size: 11px; opacity: .85; }
.dybz-read-note { margin: 0 6px; color: #999; font-size: 12px; }
`;

  // 认网址：{ kind: 'chapter', scheme, id, page } / { kind: 'book', scheme, id } / {}
  // 章节号可能拿不到（「从头开始阅读」是 _start.html 或 id=0），这时 id 为 null
  // 搬山人的章节还带 book（书名拼音）；书号就是书名拼音
  function parseSiteUrl(url) {
    if (!url) return {};
    let u;
    try {
      u = new URL(url, location.href);
    } catch (e) {
      return {};
    }
    if (SITE === 'bsr') {
      const b = u.pathname.match(/^(?:\/zh-hant)?\/novel\/([\w-]+)(?:\/(\d+))?\/?$/);
      if (!b) return {};
      return b[2] ? { kind: 'chapter', scheme: 'bsr', id: b[2], page: 1, book: b[1] } : { kind: 'book', scheme: 'bsr', id: b[1] };
    }
    let m = u.pathname.match(/\/view\/(\d+|\d+_start)(?:_(\d+))?\.html$/);
    if (m) return { kind: 'chapter', scheme: 'view', id: /_start$/.test(m[1]) ? null : m[1], page: Number(m[2] || 1) };
    m = u.pathname.match(/\/list\/(\d+)(?:_\d+_\d+)?\.html$/);
    if (m) return { kind: 'book', scheme: 'view', id: m[1] };
    if (/\/wap\.php$/.test(u.pathname)) {
      const q = u.searchParams;
      const id = q.get('id');
      if (q.get('action') === 'article') {
        return { kind: 'chapter', scheme: 'wap', id: id && /^[1-9]\d*$/.test(id) ? id : null, page: Number(q.get('fenye') || 1) };
      }
      if (q.get('action') === 'list' && !q.get('type') && id) return { kind: 'book', scheme: 'wap', id };
    }
    return {};
  }

  // book 只有搬山人用（书名拼音）；繁体页面的链接照样留在繁体
  function chapterUrl(scheme, id, page, base, book) {
    const at = new URL(base || location.href, location.href);
    let path;
    if (scheme === 'bsr') path = `${/^\/zh-hant\//.test(at.pathname) ? '/zh-hant' : ''}/novel/${book}/${id}`;
    else if (scheme === 'wap') path = `/wap.php?action=article&id=${id}${page > 1 ? '&fenye=' + page : ''}`;
    else path = `/view/${id}${page > 1 ? '_' + page : ''}.html`;
    return new URL(path, at).href;
  }

  // active：阅读界面开着；picking：正在手动选正文区域
  const state = { active: false, picking: false };
  const isChapterUrl = parseSiteUrl(location.href).kind === 'chapter';

  // 通用识别：本站认出过的章节网址格式（数字换成 \d+）
  function urlPattern(url) {
    const u = new URL(url, location.href);
    return (u.pathname + u.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d+/g, '\\d+');
  }

  function looksLikeLearnedChapter() {
    return (rule.pat || []).some((p) => {
      try {
        return new RegExp('^' + p + '$').test(location.pathname + location.search);
      } catch (e) {
        return false;
      }
    });
  }

  function early() {
    if (SITE === 'auto' && !rule.on) return;   // 没开过的网站什么都不动
    const style = document.createElement('style');
    style.id = 'dybz-page-style';
    style.textContent = PAGE_CSS;
    (document.head || document.documentElement).appendChild(style);
    const hide = SITE === 'bsy' ? READ_HASH_RE.test(location.hash)
      : SITE === 'auto' ? looksLikeLearnedChapter() : settings.enabled && isChapterUrl;
    if (hide) {
      document.documentElement.classList.add('dybz-on');
      document.documentElement.style.setProperty('--dybz-bg', (THEMES[settings.theme] || THEMES.paper).bg);
    }
  }
  // document-start 时 <html> 可能还没建出来
  if (document.documentElement) {
    early();
  } else {
    const mo = new MutationObserver(() => {
      if (!document.documentElement) return;
      mo.disconnect();
      early();
    });
    mo.observe(document, { childList: true });
  }

  // 阅读模式下，这些事件在 window 捕获阶段就截住，网站脚本（禁止复制、点击弹广告、翻页脚本）收不到；
  // 浏览器默认行为（选字、复制、点链接、滚动）不受影响。阅读界面自己的处理也从这里分发。
  // 手动选正文区域时同样截住，而且点链接不跳转。不在这两种状态时什么都不做。
  const BLOCKED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'touchmove',
    'keydown', 'keyup', 'keypress', 'contextmenu', 'copy', 'cut', 'selectstart', 'dragstart', 'scroll'];
  const ownHandlers = {};
  const pickHandlers = {};
  for (const type of BLOCKED_EVENTS) {
    window.addEventListener(type, (e) => {
      if (!state.active && !state.picking) return;
      const fn = (state.picking ? pickHandlers : ownHandlers)[type];
      if (fn) {
        try {
          fn(e);
        } catch (err) {
          console.error('[第一版主阅读模式]', err);
        }
      }
      e.stopImmediatePropagation();
    }, { capture: true, passive: type !== 'keydown' && type !== 'click' });   // 选正文区域时点链接不跳转，要能 preventDefault
  }

  function main() {
    if (SITE === 'bsy') {
      bsyMain();
      return;
    }
    if (SITE === 'auto') {
      autoMain();
      return;
    }
    registerMenu();
    if (document.querySelector(CONF.content)) {
      if (settings.enabled) startSafely();
      else showEnterButton();
      return;
    }
    // 网站改版、认不出正文了：页面像章节页的话，先用通用识别凑合着读
    if (settings.enabled && !document.querySelector(CONF.chapterMark) && autoChapter(document, 1000)) {
      SITE = 'auto';
      startSafely();
      return;
    }
    // 不是章节页（或者是 Cloudflare 验证页）：把原网页放出来
    document.documentElement.classList.remove('dybz-on');
    const here = parseSiteUrl(location.href);
    if (here.kind === 'book' && document.querySelector(CONF.bookMark)) enhanceBookPage(here.id);
  }

  function startSafely() {
    try {
      startReader();
    } catch (e) {
      console.error('[第一版主阅读模式] 启动失败，显示原网页', e);
      showOriginal();
    }
  }

  function registerMenu() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    GM_registerMenuCommand(settings.enabled ? '关闭阅读模式' : '开启阅读模式', () => {
      settings.enabled = !settings.enabled;
      saveSettings();
      location.reload();
    });
  }

  // ------------------------------------------------------------ 小工具

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat().filter((k) => k != null));
    return el;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const absUrl = (href, base) => {
    try {
      return new URL(href, base).href;
    } catch (e) {
      return null;
    }
  };
  const pathOf = (url) => new URL(url, location.href).pathname;
  const norm = (s) => s.replace(/[\s【】]/g, '');

  function linkHref(a, base) {
    const href = a && a.getAttribute('href');
    if (!href || href === '#' || /^javascript:/i.test(href)) return null;
    return absUrl(href, base);
  }

  function pageNoOf(url) {
    const p = parseSiteUrl(url);
    return p.kind === 'chapter' ? p.page : null;
  }

  function windowLoaded() {
    if (document.readyState === 'complete') return Promise.resolve();
    return new Promise((r) => {
      window.addEventListener('load', r, { once: true });
      setTimeout(r, 10000);
    });
  }

  // ------------------------------------------------------------ 取页面

  async function fetchText(url) {
    let err;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(url, { credentials: 'include' });
        const text = decodeHtml(new Uint8Array(await res.arrayBuffer()), res.headers.get('content-type'));
        if (res.headers.get('cf-mitigated') || /_cf_chl_opt/.test(text)) {
          throw Object.assign(new Error('网站要求重新做人机验证：刷新一下页面，过了验证再继续'), { fatal: true });
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return text;
      } catch (e) {
        err = e;
        if (e.fatal) break;
        await sleep(1000 * (i + 1));
      }
    }
    throw new Error(`加载 ${pathOf(url)} 失败：${err.message}`);
  }

  // 不少小说站是 GBK，而且只在 <meta> 里写编码、响应头里不写，fetch 的 res.text() 会按 UTF-8 解成乱码
  function decodeHtml(bytes, type) {
    let cs = ((type || '').match(/charset=["']?([\w-]+)/i) || [])[1];
    if (!cs) {
      const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 4096));
      cs = (head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i) || [])[1];
    }
    if (!cs) return decodeText(bytes);
    if (/^(gb2312|gbk|x-gbk|gb_2312-80)$/i.test(cs)) cs = 'gb18030';
    try {
      return new TextDecoder(cs).decode(bytes);
    } catch (e) {
      return decodeText(bytes);   // 不认得的编码名
    }
  }

  const parseHtml = (html) => new DOMParser().parseFromString(html, 'text/html');

  // 段落被打乱的页面（只有第一版主有）：内联脚本里有一个 base64 串，解出来是逗号分隔的数字（段落顺序）
  function hasShuffle(scriptText) {
    if (SITE !== 'dybz') return false;
    const re = /=\s*['"]([A-Za-z0-9+/]{8,}={0,2})['"]\s*;/g;
    let m;
    while ((m = re.exec(scriptText))) {
      try {
        if (/^\d+(,\d+){2,}$/.test(atob(m[1]))) return true;
      } catch (e) { /* 不是 base64 */ }
    }
    return false;
  }

  const inlineScripts = (doc) => [...doc.querySelectorAll('script:not([src])')].map((s) => s.textContent).join('\n');

  // 在隐藏的 iframe 里打开页面，让网站自己的 JS 把段落排好（或者把正文填进去），再取弄好后的 HTML。
  // 给了 ready 就每 0.3 秒看一次，它说好了（或者等满 6 秒）才取；没给就加载完等 0.8 秒
  function loadViaIframe(url, ready) {
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');   // 不许弹窗、不许跳转顶层页面
      frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:400px;height:800px;border:0;';
      let over = false;
      const finish = (fn, v) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        frame.remove();
        fn(v);
      };
      const timer = setTimeout(() => finish(reject, new Error('页面加载超时')), 20000);
      frame.addEventListener('load', () => {
        const t0 = Date.now();
        const check = () => {
          try {
            const doc = frame.contentDocument;
            if (!ready || ready(doc) || Date.now() - t0 > 6000) finish(resolve, doc.documentElement.outerHTML);
            else setTimeout(check, 300);
          } catch (e) {
            finish(reject, e);
          }
        };
        setTimeout(check, ready ? 300 : 800);
      });
      frame.src = url;
      document.body.appendChild(frame);
    });
  }

  async function fetchPageDoc(url) {
    const html = await fetchText(url);
    const doc = parseHtml(html);
    if (hasShuffle(inlineScripts(doc))) return parseHtml(await loadViaIframe(url));
    // 通用识别：取回来的页面里没有正文，可能是网页 JS 后填的，放进 iframe 让它填好
    if (SITE === 'auto' && !contentOf(doc)) {
      try {
        const d = parseHtml(await loadViaIframe(url, (fd) => {
          guessCache.delete(fd);
          return !!contentOf(fd);
        }));
        if (contentOf(d)) return d;
      } catch (e) {
        console.warn('[第一版主阅读模式] iframe 取页面失败', e);
      }
    }
    return doc;
  }

  // ------------------------------------------------------------ 解析章节页

  function parsePager(doc, pageUrl) {
    const urls = new Map();
    let current = null;
    const box = doc.querySelector('.chapterPages');
    if (box) {
      for (const el of box.querySelectorAll('a, span')) {
        const m = el.textContent.match(/\d+/);
        if (!m) continue;
        const n = Number(m[0]);
        if (el.tagName.toLowerCase() === 'a') {
          const u = linkHref(el, pageUrl);
          if (u) urls.set(n, u);
        } else {
          current = n;
        }
      }
    }
    return { urls, current, total: Math.max(1, current || 0, ...urls.keys()) };
  }

  function parseChapterInfo(doc, pageUrl) {
    if (SITE === 'bsr') return parseBsrChapter(doc, pageUrl);
    if (SITE === 'auto') return parseAutoChapter(doc, pageUrl);
    const h1 = doc.querySelector('h1.page-title') || doc.querySelector('h1');
    const fullTitle = (h1 ? h1.textContent : doc.title).trim();
    const m = fullTitle.match(/^【(.+?)】\s*(.*)$/);
    // 面包屑里指向书页的那个链接（文字是「xx章节目录」；分类链接要排除）
    const bookLinks = [...doc.querySelectorAll('.breadcrumb a, .mod-back a')]
      .filter((a) => parseSiteUrl(linkHref(a, pageUrl) || '').kind === 'book');
    const crumb = bookLinks.find((a) => /章节目录|最新章节/.test(a.textContent)) || bookLinks[0] || null;
    const bookUrl = crumb ? linkHref(crumb, pageUrl) : null;
    const bookTitle = m ? m[1] : (crumb ? crumb.textContent.replace(/(章节目录|最新章节)$/, '').trim() : '');

    let prev = null;
    let next = null;
    const ctrl = doc.querySelector('.page-control');
    if (ctrl) {
      prev = linkHref(ctrl.querySelector('a.prev'), pageUrl);
      next = linkHref(ctrl.querySelector('a.next'), pageUrl);
    } else {
      for (const a of doc.querySelectorAll('a')) {
        if (!prev && /上一章/.test(a.textContent)) prev = linkHref(a, pageUrl);
        if (!next && /下一章/.test(a.textContent)) next = linkHref(a, pageUrl);
      }
    }
    // 最后一章的「下一章」会指回书页，当作没有下一章
    const onlyChapter = (u) => (u && parseSiteUrl(u).kind === 'chapter' ? u : null);

    const pager = parsePager(doc, pageUrl);
    const here = parseSiteUrl(pageUrl);
    let id = here.id;
    if (!id) {
      for (const u of pager.urls.values()) {
        id = parseSiteUrl(u).id;
        if (id) break;
      }
    }
    const scheme = here.scheme || parseSiteUrl(next || prev || '').scheme || 'view';
    return {
      title: (m && m[2].trim()) || fullTitle,
      fullTitle,
      bookTitle,
      bookUrl,
      bookId: bookUrl ? parseSiteUrl(bookUrl).id : null,
      prev: onlyChapter(prev),
      next: onlyChapter(next),
      id: id || null,
      scheme,
      url: id ? chapterUrl(scheme, id, 1, pageUrl) : pageUrl,
      pager,
    };
  }

  // 搬山人：一章就一页；第一章没有「上一章」链接、最后一章没有「下一章」链接
  function parseBsrChapter(doc, pageUrl) {
    const here = parseSiteUrl(pageUrl);
    const head = doc.querySelector('.chapter_head_box');
    const bookA = head && [...head.querySelectorAll('a[href]')]
      .find((a) => a.textContent.trim() && parseSiteUrl(linkHref(a, pageUrl) || '').kind === 'book');
    const bookUrl = bookA ? linkHref(bookA, pageUrl) : null;
    const h2 = doc.querySelector('.chapter_content_box h2');
    const title = (h2 ? h2.textContent : doc.title.split(' - ')[0]).trim();
    const nav = (t) => {
      const u = head && linkHref(head.querySelector(`a[title="${t}"]`), pageUrl);
      return u && parseSiteUrl(u).kind === 'chapter' ? u : null;
    };
    return {
      title,
      fullTitle: title,
      bookTitle: bookA ? bookA.textContent.trim() : '',
      bookUrl,
      bookId: here.book || (bookUrl ? parseSiteUrl(bookUrl).id : null),
      prev: nav('上一章'),
      next: nav('下一章'),
      id: here.id || null,
      scheme: 'bsr',
      url: here.id ? chapterUrl('bsr', here.id, 1, pageUrl, here.book) : pageUrl,
      pager: parsePager(doc, pageUrl),
    };
  }

  // 两个地址是不是同一章（章节号相同；拿不到章节号就比整个地址；通用识别比这一章取过的每一页）
  function sameChapter(info, url) {
    if (info.seen) return info.seen.has(stripHash(url));
    const id = parseSiteUrl(url).id;
    return info.id && id ? info.id === id : new URL(info.url).href === new URL(url, location.href).href;
  }

  function mergePager(info, doc, url) {
    const p = parsePager(doc, url);
    for (const [k, u] of p.urls) if (!info.pager.urls.has(k)) info.pager.urls.set(k, u);
    info.pager.total = Math.max(info.pager.total, p.total);
  }

  function pageUrlFor(info, k) {
    return info.pager.urls.get(k) || (info.id ? chapterUrl(info.scheme, info.id, k, info.url) : null);
  }

  // 一行 = 片段数组，片段是字符串或 {img: 图片地址}（图片字）
  const lineText = (line) => line.map((s) => (typeof s === 'string' ? s : '\uFFFC')).join('');
  const isBlank = (line) => !lineText(line).trim();

  function tidyLine(line) {
    const out = [];
    for (const s of line) {
      if (typeof s === 'string' && typeof out[out.length - 1] === 'string') out[out.length - 1] += s;
      else out.push(s);
    }
    const last = out.length - 1;
    if (typeof out[last] === 'string') {
      out[last] = out[last].replace(/\s+$/, '');
      if (!out[last]) out.pop();
    }
    return out;
  }

  function stripLead(line) {
    const out = line.slice();
    while (typeof out[0] === 'string') {
      out[0] = out[0].replace(/^\s+/, '');
      if (out[0]) break;
      out.shift();
    }
    return out;
  }

  function extractLines(nr1, pageUrl) {
    const auto = SITE === 'auto';
    const root = nr1.cloneNode(true);
    root.querySelectorAll(`script, style, iframe, ins, ${auto ? AUTO_STRIP : CONF.strip}`).forEach((n) => n.remove());
    if (auto) cleanAuto(root);
    const lines = [[]];
    const counts = [{ link: 0, text: 0 }];   // 每行链接里、链接外各有多少字（通用识别用来去掉「上一章 目录 下一章」这种导航行）
    const newLine = () => {
      lines.push([]);
      counts.push({ link: 0, text: 0 });
    };
    (function walk(node, inLink) {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          const t = n.nodeValue.replace(/[\r\n\t]+/g, '');   // 源码排版用的换行；真正的换行是 <br>
          if (t) {
            lines[lines.length - 1].push(t);
            if (auto) counts[counts.length - 1][inLink ? 'link' : 'text'] += (t.match(/[\p{L}\p{N}]/gu) || []).length;
          }
        } else if (n.nodeType === 1) {
          const tag = n.tagName.toLowerCase();
          if (tag === 'br') {
            newLine();
          } else if (tag === 'img') {
            const src = absUrl(n.getAttribute('src') || '', pageUrl);
            if (src) lines[lines.length - 1].push({ img: src });
          } else {
            const block = /^(p|div|li|h[1-6]|section|blockquote)$/.test(tag);
            if (block) newLine();
            walk(n, inLink || tag === 'a');
            if (block) newLine();
          }
        }
      }
    })(root, false);
    return lines.map((l, i) => {
      const line = tidyLine(l);
      const t = lineText(line).trim();
      if (JUNK_LINE_RES.some((re) => re.test(t))) return [];
      if (auto && ((counts[i].link && counts[i].text <= 2) || (t.length <= 60 && AUTO_JUNK_RE.test(t)))) return [];
      return line;
    });
  }

  function trimBlank(lines) {
    let a = 0;
    let b = lines.length;
    while (a < b && isBlank(lines[a])) a++;
    while (b > a && isBlank(lines[b - 1])) b--;
    return lines.slice(a, b);
  }

  // 显示宽度：汉字、全角符号、图片字算 2，ASCII 算 1（网站按这个宽度折行）
  function lineWidth(line) {
    let w = 0;
    for (const s of line) {
      if (typeof s !== 'string') w += 2;
      else for (const c of s) w += c.codePointAt(0) > 0xff ? 2 : 1;
    }
    return w;
  }

  // 把各页的行拼成段落。网站原文按固定宽度硬换行：段落之间空一行、段首有缩进，
  // 上一行写满了、这一行又没空行没缩进，说明是折下来的，接回去。翻页处没缩进的第一行同样接到上一页最后一段。
  function buildParagraphs(pages, info) {
    const paras = [];
    const pageStarts = [];
    pages.forEach((rawLines, pi) => {
      const lines = trimBlank(rawLines);
      const sepByBlank = lines.some(isBlank);
      const usesIndent = lines.some((l) => INDENT_RE.test(lineText(l)));
      // 本页的整行宽度取第 90 百分位；上一行不到它的 3/4 就算没写满（如开头的「作者：…」「字数：…」）
      const widths = lines.filter((l) => !isBlank(l)).map(lineWidth).sort((a, b) => a - b);
      const fullWidth = widths.length ? widths[Math.floor((widths.length - 1) * 0.9)] : 0;
      // txt 附件大多一行就是一整段，行宽参差不齐；只有不少行都写到同一宽度（按固定宽度硬换行）时才接行
      const hardWrapped = !info.txt
        || (fullWidth <= 200 && widths.filter((w) => w >= fullWidth * 0.93).length >= widths.length * 0.25);
      pageStarts.push(paras.length);
      let prevBlank = true;
      let prevWidth = 0;
      let first = true;
      for (const line of lines) {
        if (isBlank(line)) {
          prevBlank = true;
          continue;
        }
        const indented = INDENT_RE.test(lineText(line));
        let join;
        if (!settings.reflow || !paras.length || !hardWrapped) join = false;
        else if (first) join = pi > 0 && !indented && (usesIndent || !SENTENCE_END_RE.test(lineText(paras[paras.length - 1])));
        else if (!sepByBlank && !usesIndent) join = false;   // 既不空行也不缩进，没法判断，一行算一段
        else join = !prevBlank && !indented && prevWidth >= fullWidth * 0.75;
        if (join) {
          paras[paras.length - 1] = paras[paras.length - 1].concat(stripLead(line));
          if (first) pageStarts[pi] = paras.length - 1;
        } else {
          paras.push(stripLead(line));
        }
        prevBlank = false;
        prevWidth = lineWidth(line);
        first = false;
      }
    });
    // 正文开头常重复一遍章名
    if (paras.length && [norm(info.title), norm(info.fullTitle)].includes(norm(lineText(paras[0])))) {
      paras.shift();
      for (let i = 0; i < pageStarts.length; i++) pageStarts[i] = Math.max(0, pageStarts[i] - 1);
    }
    return { paras, pageStarts };
  }

  // ------------------------------------------------------------ 阅读界面

  const SHADOW_CSS = `
:host { all: initial; display: block; }
.root { min-height: 100vh; background: var(--bg); color: var(--fg); font-family: var(--font); -webkit-text-size-adjust: 100%; text-size-adjust: 100%; user-select: text; -webkit-user-select: text; }
.bar { position: fixed; z-index: 10; top: 0; left: 0; right: 0; height: ${BAR_H}px; box-sizing: border-box; display: flex; align-items: center; gap: 4px; padding: 0 6px; background: var(--bar); border-bottom: 1px solid var(--line); transition: transform .2s ease; -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); user-select: none; -webkit-user-select: none; }
.bar.hide { transform: translateY(-101%); }
.bar .title { flex: 1; min-width: 0; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--sub); font-size: 14px; }
.btn { appearance: none; -webkit-appearance: none; font: inherit; font-size: 15px; line-height: 1.2; color: var(--fg); background: transparent; border: 0; border-radius: 8px; padding: 8px 10px; cursor: pointer; text-decoration: none; white-space: nowrap; -webkit-tap-highlight-color: transparent; }
.btn:hover { background: var(--btn); }
.btn.pill { background: var(--btn); }
.btn.off { opacity: .35; pointer-events: none; }
main { box-sizing: border-box; max-width: var(--width); margin: 0 auto; padding: ${BAR_H + 22}px 24px 8px; }
@media (max-width: 600px) { main { padding: ${BAR_H + 14}px 16px 8px; } .wide-only { display: none !important; } }
section.chapter + section.chapter { margin-top: 40px; padding-top: 28px; border-top: 1px dashed var(--line); }
.book { color: var(--sub); font-size: 13px; margin-bottom: 6px; }
h2 { margin: 0 0 1.3em; font-size: calc(var(--fs) * 1.3); line-height: 1.4; font-weight: 600; }
.paras p { margin: 0 0 calc(var(--fs) * .7); text-indent: 2em; font-size: var(--fs); line-height: var(--lh); text-align: justify; overflow-wrap: anywhere; }
img.glyph { height: 1em; width: auto; vertical-align: -0.12em; cursor: help; }
.dark img.glyph { filter: invert(.85); }
.chap-nav { display: flex; gap: 10px; margin: 28px 0 0; user-select: none; -webkit-user-select: none; }
.chap-nav .btn { flex: 1; text-align: center; background: var(--btn); padding: 12px 0; }
.status { min-height: 20px; padding: 22px 16px 72px; text-align: center; color: var(--sub); font-size: 14px; line-height: 2.2; }
.status .btn { margin-left: 8px; font-size: 14px; }
.panel { position: fixed; z-index: 11; top: ${BAR_H + 6}px; right: 8px; width: min(340px, calc(100vw - 16px)); box-sizing: border-box; padding: 14px 14px 10px; background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.2); font-size: 14px; user-select: none; -webkit-user-select: none; }
.panel[hidden] { display: none; }
.row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.row .label { width: 3em; flex: none; color: var(--sub); }
.row .val { min-width: 3.5em; text-align: center; font-variant-numeric: tabular-nums; }
.row .btn.pill { padding: 6px 14px; }
.seg { display: flex; flex: 1; gap: 6px; }
.seg .btn { flex: 1; padding: 7px 0; text-align: center; font-size: 14px; background: var(--btn); border: 2px solid transparent; }
.seg .btn.on { border-color: var(--accent); }
.check { display: flex; align-items: center; gap: 8px; margin: 8px 0; cursor: pointer; line-height: 1.4; }
.check input { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--accent); }
.foot { display: flex; align-items: center; justify-content: space-between; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--line); }
.hint { color: var(--sub); font-size: 12px; }
.panel.toc { left: 8px; right: 8px; width: auto; max-width: 520px; margin: 0 auto; max-height: calc(100vh - ${BAR_H + 20}px); overflow-y: auto; overscroll-behavior: contain; padding: 6px; }
.toc .head { padding: 6px 10px 8px; color: var(--sub); font-size: 12px; }
.toc .item { display: block; width: 100%; box-sizing: border-box; text-align: left; padding: 9px 10px; font-size: 14px; overflow: hidden; text-overflow: ellipsis; }
.toc .item.cur { color: var(--accent); font-weight: 600; background: var(--btn); }
`;

  let host = null;
  let shadow = null;
  const ui = {};
  const sections = [];
  let activeSec = null;
  let busy = false;
  let retryFn = null;
  let lastScrollY = 0;
  let ticking = false;
  let userScrolled = false;
  let saveTimer = 0;
  let initialUrl = '';
  let pageTitle = '';
  let pagehideBound = false;
  let addedViewport = null;
  // 正在读的宝书友附件：{ key: 附件号, name, att, chapters: [{ title, lines }]（取到之前是 null）, nextAtt }；读第一版主时是 null
  let book = null;
  let gen = 0;   // 每关一次阅读界面加 1，还没跑完的加载据此作废
  let prefetched = null;   // 通用识别：顺着「下一页」取到的其实是下一章，留着给 loadNext 用，{ url, doc }

  function mountReader() {
    state.active = true;
    pageTitle = document.title;
    userScrolled = false;
    lastScrollY = window.scrollY;
    // 网址不是认得的格式时 early() 不会藏原网页，这里补上
    document.documentElement.classList.add('dybz-on');
    for (const a of ['oncopy', 'oncut', 'oncontextmenu', 'ondragstart', 'onselectstart']) document.body.removeAttribute(a);
    // 电脑版论坛页面没有 viewport，手机上会按 980 像素宽缩小显示，阅读时补一个，退出时拿掉
    if (!document.querySelector('meta[name="viewport"]')) {
      addedViewport = h('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' });
      (document.head || document.documentElement).appendChild(addedViewport);
    }

    buildUI();
    applySettings();
    ownHandlers.click = onClick;
    ownHandlers.keydown = onKeydown;
    ownHandlers.scroll = onScroll;
    if (!pagehideBound) {
      window.addEventListener('pagehide', saveProgress);
      pagehideBound = true;
    }
  }

  function startReader() {
    initialUrl = location.href;
    try {
      history.scrollRestoration = 'manual';
    } catch (e) { /* 老浏览器 */ }
    mountReader();

    if (SITE === 'auto' && !rule.content) {
      const c = guessContent(document);
      autoSel = c && shapeSelector(c.el, document);
    }
    const info = parseChapterInfo(document, initialUrl);
    const landed = pageNoOf(initialUrl) || info.pager.current || 1;
    const sec = addSection(info);
    setActive(sec);
    runLoad(async () => {
      if (!sec.docCache.size && !sec.pages.length) {
        if (hasShuffle(inlineScripts(document))) {
          setStatus('等网页把段落顺序排好…');
          await windowLoaded();
          await sleep(500);
        }
        cacheDoc(sec, landed, document, initialUrl);   // setActive 已把地址栏改成章节第 1 页，这里要用原地址
      }
      await loadChapter(sec);
      if (!sec.rendered) {
        throw Object.assign(new Error('这一页没解析出正文，可能网站改版了'), { fatal: true });
      }
      restorePosition(sec, landed);
      saveProgress();
    });
  }

  function buildUI() {
    host = h('div', { id: 'dybz-root' });
    shadow = host.attachShadow({ mode: 'open' });
    ui.toc = book ? h('button', { class: 'btn', 'data-act': 'original' }, '‹ 帖子') : h('a', { class: 'btn', href: '/' }, '‹ 目录');
    ui.title = h('div', { class: 'title' });
    ui.bar = h('div', { class: 'bar' }, ui.toc, ui.title,
      book ? h('button', { class: 'btn', 'data-act': 'toc', title: '章节目录' }, '目录') : null,
      h('button', { class: 'btn', 'data-act': 'panel', title: '阅读设置' }, 'Aa'));
    ui.panel = buildPanel();
    ui.tocPanel = h('div', { class: 'panel toc', hidden: true });
    ui.main = h('main');
    ui.status = h('div', { class: 'status' });
    ui.root = h('div', { class: 'root' }, ui.bar, ui.panel, ui.tocPanel, ui.main, ui.status);
    shadow.append(h('style', {}, SHADOW_CSS), ui.root);
    document.body.appendChild(host);
  }

  function buildPanel() {
    const stepRow = (key, label, cls) => h('div', { class: cls ? 'row ' + cls : 'row' },
      h('span', { class: 'label' }, label),
      h('button', { class: 'btn pill', 'data-act': 'step', 'data-key': key, 'data-dir': '-1' }, '－'),
      h('span', { class: 'val', 'data-val': key }),
      h('button', { class: 'btn pill', 'data-act': 'step', 'data-key': key, 'data-dir': '1' }, '＋'));
    const segRow = (key, label, options, styleOf) => h('div', { class: 'row' },
      h('span', { class: 'label' }, label),
      h('div', { class: 'seg' }, Object.entries(options).map(([v, o]) =>
        h('button', { class: 'btn', 'data-act': 'set', 'data-key': key, 'data-v': v, style: styleOf(o) }, o.label))));
    const check = (key, text) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', 'data-key': key }), h('span', {}, text));
    return h('div', { class: 'panel', hidden: true },
      stepRow('fontSize', '字号'),
      stepRow('lineHeight', '行距'),
      stepRow('width', '宽度', 'wide-only'),
      segRow('theme', '背景', THEMES, (o) => `background:${o.bg};color:${o.fg}`),
      segRow('font', '字体', FONTS, (o) => `font-family:${o.css.replace(/"/g, "'")}`),
      check('reflow', '把网站硬换行断开的句子接回整段'),
      check('autoNext', '读到章末自动接上下一章'),
      h('div', { class: 'foot' },
        h('span', { class: 'hint' }, '键盘 ← → 切换章节'),
        h('button', { class: 'btn pill', 'data-act': 'original' }, originalLabel())));
  }

  const originalLabel = () => (book ? '返回帖子' : '看原网页');

  function applySettings() {
    const t = THEMES[settings.theme] || THEMES.paper;
    const f = FONTS[settings.font] || FONTS.sans;
    document.documentElement.style.setProperty('--dybz-bg', t.bg);
    const vars = {
      '--bg': t.bg, '--fg': t.fg, '--sub': t.sub, '--line': t.line, '--bar': t.bar, '--btn': t.btn, '--accent': t.accent,
      '--font': f.css, '--fs': settings.fontSize + 'px', '--lh': String(settings.lineHeight), '--width': settings.width + 'px',
    };
    for (const [k, v] of Object.entries(vars)) host.style.setProperty(k, v);
    ui.root.classList.toggle('dark', !!t.dark);
    for (const el of ui.panel.querySelectorAll('[data-val]')) el.textContent = String(settings[el.dataset.val]);
    for (const el of ui.panel.querySelectorAll('[data-act="set"]')) el.classList.toggle('on', settings[el.dataset.key] === el.dataset.v);
    for (const el of ui.panel.querySelectorAll('input[data-key]')) el.checked = !!settings[el.dataset.key];
  }

  // 改字号、行距、断行设置时保持读到的位置
  function keepPosition(fn) {
    const s = activeSec;
    const before = s ? s.el.getBoundingClientRect() : null;
    const ratio = before ? (BAR_H - before.top) / Math.max(1, before.height) : 0;
    fn();
    if (s) {
      const r = s.el.getBoundingClientRect();
      window.scrollTo(0, window.scrollY + r.top + ratio * r.height - BAR_H);
    }
  }

  function settingChanged(key) {
    saveSettings();
    keepPosition(() => {
      applySettings();
      if (key === 'reflow') sections.forEach((s) => renderSection(s, true));
    });
    if (key === 'autoNext') {
      updateEndStatus();
      maybeLoadNext();
    }
  }

  function onClick(e) {
    const t = e.composedPath()[0];
    if (!t || !t.closest) return;
    if (!ui.panel.hidden && !t.closest('.panel') && !t.closest('[data-act="panel"]')) ui.panel.hidden = true;
    if (!ui.tocPanel.hidden && !t.closest('.panel') && !t.closest('[data-act="toc"]')) ui.tocPanel.hidden = true;
    if (t.matches('img.glyph')) {
      labelGlyph(t);
      return;
    }
    if (t.matches('input[type="checkbox"][data-key]')) {
      settings[t.dataset.key] = t.checked;
      settingChanged(t.dataset.key);
      return;
    }
    const btn = t.closest('[data-act]');
    if (!btn) return;
    const key = btn.dataset.key;
    switch (btn.dataset.act) {
      case 'panel':
        ui.panel.hidden = !ui.panel.hidden;
        ui.tocPanel.hidden = true;
        ui.bar.classList.remove('hide');
        break;
      case 'toc':
        toggleToc();
        break;
      case 'goto':
        ui.tocPanel.hidden = true;
        goChapter({ ch: Number(btn.dataset.ch) });
        break;
      case 'nextatt': {
        const nx = book && book.nextAtt;
        if (nx) {
          history.replaceState(history.state, '', readHref(nx.aid));
          openBook(nx, pushedHash);
        }
        break;
      }
      case 'step': {
        const [min, max, step] = LIMITS[key];
        const v = Math.min(max, Math.max(min, settings[key] + Number(btn.dataset.dir) * step));
        settings[key] = Math.round(v * 10) / 10;
        settingChanged(key);
        break;
      }
      case 'set':
        settings[key] = btn.dataset.v;
        settingChanged(key);
        break;
      case 'retry': {
        const fn = retryFn;
        retryFn = null;
        if (fn) fn();
        break;
      }
      case 'original':
        showOriginal();
        break;
      default:
    }
  }

  function onKeydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const t = e.composedPath()[0];
    if (t && /^(input|textarea|select)$/i.test(t.tagName || '')) return;
    if (e.key === 'Escape') {
      ui.panel.hidden = true;
      ui.tocPanel.hidden = true;
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && activeSec) {
      goChapter(e.key === 'ArrowLeft' ? activeSec.info.prev : activeSec.info.next);
    }
  }

  // 第一版主：ref 是章节网址，直接跳过去；宝书友附件：ref 是 { ch: 章序号 }，已经接在页面上的就滚过去，没有就从那一章重新开始
  function goChapter(ref) {
    if (!ref) return;
    if (!book) {
      location.href = ref;
      return;
    }
    const sec = sections.find((s) => s.info.index === ref.ch);
    if (sec) window.scrollTo(0, window.scrollY + sec.el.getBoundingClientRect().top - BAR_H - 8);
    else openChapter(ref.ch, 0);
  }

  function onScroll() {
    const y = window.scrollY;
    if (Math.abs(y - lastScrollY) > 6) {
      ui.bar.classList.toggle('hide', y > lastScrollY && y > 120 && ui.panel.hidden && ui.tocPanel.hidden);
      lastScrollY = y;
    }
    if (y < 60) ui.bar.classList.remove('hide');
    userScrolled = true;
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        updateActive();
        maybeLoadNext();
      });
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveProgress, 800);
  }

  function labelGlyph(img) {
    const key = img.dataset.key;
    const ch = (window.prompt('这是网站用图片显示的字，它是哪个字？\n填一次，以后同一张图片都直接显示成文字。', '') || '').trim();
    if (!ch) return;
    glyphs[key] = ch.slice(0, 4);
    save('glyphs', glyphs);
    for (const el of shadow.querySelectorAll('img.glyph')) if (el.dataset.key === key) el.replaceWith(glyphs[key]);
  }

  // opts（只对宝书友附件有用）：fromHistory 是按了后退、网址已经变回去了；keepUrl 是要换一个附件接着读
  function showOriginal(opts = {}) {
    saveProgress();
    state.active = false;
    gen++;
    busy = false;
    retryFn = null;
    if (host) host.remove();
    host = null;
    if (addedViewport) addedViewport.remove();
    addedViewport = null;
    document.documentElement.classList.remove('dybz-on');
    document.documentElement.style.removeProperty('--dybz-bg');
    if (book) {
      closeBook(opts);
      return;
    }
    if (initialUrl && location.href !== initialUrl) history.replaceState(history.state, '', initialUrl);
    window.scrollTo(0, 0);
    showEnterButton();
  }

  function showEnterButton() {
    const b = document.createElement('button');
    b.id = 'dybz-enter';
    b.textContent = '阅读模式';
    b.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:12px;bottom:16px;padding:9px 14px;border-radius:20px;'
      + 'background:#8b6d3f;color:#fff;font:14px/1.2 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.25);cursor:pointer;';
    b.addEventListener('click', () => {
      if (SITE === 'auto') {
        saveRule({ on: true });
      } else {
        settings.enabled = true;
        saveSettings();
      }
      location.reload();
    });
    document.body.appendChild(b);
  }

  // ------------------------------------------------------------ 章节

  function addSection(info) {
    const nav = (ref, text) => {
      if (!ref) return h('span', { class: 'btn off' }, text);
      if (book) return h('button', { class: 'btn', 'data-act': 'goto', 'data-ch': ref.ch }, text);
      return h('a', { class: 'btn', href: ref }, text);
    };
    const parasEl = h('div', { class: 'paras' });
    const el = h('section', { class: 'chapter' },
      h('div', { class: 'book' }, info.bookTitle),
      h('h2', {}, info.title),
      parasEl,
      h('nav', { class: 'chap-nav' }, nav(info.prev, '上一章'),
        book ? h('button', { class: 'btn', 'data-act': 'toc' }, '目录') : nav(info.bookUrl, '目录'),
        nav(info.next, '下一章')));
    ui.main.appendChild(el);
    const sec = { info, el, parasEl, pages: [], docCache: new Map(), rendered: 0, pageStarts: [], done: false };
    sections.push(sec);
    return sec;
  }

  function cacheDoc(sec, no, doc, url) {
    sec.docCache.set(no, { doc, url });
    sec.info.pager.urls.set(no, url);
    mergePager(sec.info, doc, url);
  }

  // 按顺序取齐这一章的每一页；中途失败可以重试，已取到的页不会重取
  // 通用识别时一章有几页事先不知道：取完一页再看有没有下一页（autoNextPage），total 跟着往上加
  async function loadChapter(sec) {
    const info = sec.info;
    for (let k = sec.pages.length + 1; k <= info.pager.total; k++) {
      let entry = sec.docCache.get(k);
      if (!entry) {
        const url = pageUrlFor(info, k);
        if (!url) throw new Error(`不知道「${info.title}」第 ${k} 页的地址`);
        setStatus(info.auto ? `正在加载「${info.title}」第 ${k} 页…` : `正在加载「${info.title}」第 ${k}/${info.pager.total} 页…`);
        entry = { doc: await fetchPageDoc(url), url };
        if (info.auto && !samePageTitle(info, entry.doc)) {   // 「下一页」其实翻到了下一章
          info.pager.total = k - 1;
          info.next = url;
          prefetched = entry;
          break;
        }
        if (info.seen) info.seen.add(stripHash(url));
        mergePager(info, entry.doc, url);
      }
      const nr1 = contentOf(entry.doc);
      if (!nr1) {
        throw new Error(SITE === 'auto' ? `「${info.title}」没认出正文：可能要登录或购买，也可能是这个网站自动识别不准，可以在油猴菜单里点「手动选正文区域」`
          : SITE === 'bsr' ? `「${info.title}」里没找到正文，可能要登录或购买，点「看原网页」看看`
            : `「${info.title}」第 ${k} 页里没找到正文`);
      }
      sec.pages.push(extractLines(nr1, entry.url));
      sec.docCache.delete(k);
      if (info.auto) {
        const more = autoNextPage(info, entry.doc, entry.url);
        if (more) {
          info.pager.urls.set(k + 1, more);
          info.pager.total = Math.max(info.pager.total, k + 1);
        }
      }
      renderSection(sec);
    }
    sec.done = true;
  }

  function renderPara(segs) {
    const p = document.createElement('p');
    for (const s of segs) {
      if (typeof s === 'string') {
        p.append(s);
        continue;
      }
      const key = pathOf(s.img).split('/').pop();
      if (glyphs[key]) {
        p.append(glyphs[key]);
      } else {
        p.append(h('img', { class: 'glyph', src: s.img, 'data-key': key, alt: '□', title: '图片字：点一下标注它是哪个字' }));
      }
    }
    return p;
  }

  // 新到一页时只重画上一页的最后一段（它可能被接上了），再追加新段落，不打扰正在读的位置
  function renderSection(sec, full) {
    const { paras, pageStarts } = buildParagraphs(sec.pages, sec.info);
    const box = sec.parasEl;
    const from = full ? 0 : Math.max(0, Math.min(sec.rendered, box.children.length) - 1);
    while (box.children.length > from) box.lastElementChild.remove();
    for (let i = from; i < paras.length; i++) box.appendChild(renderPara(paras[i]));
    sec.rendered = paras.length;
    sec.pageStarts = pageStarts;
  }

  async function runLoad(task) {
    if (busy) return;
    busy = true;
    retryFn = null;
    const g = gen;
    try {
      await task();
      if (g !== gen) return;   // 等的时候阅读界面已经关了
      setStatus('');
    } catch (e) {
      if (g !== gen) return;
      console.error('[第一版主阅读模式]', e);
      setStatus(e.message, e.fatal ? { reload: true, original: true } : { retry: () => runLoad(task), original: true });
      busy = false;
      return;
    }
    busy = false;
    updateEndStatus();
    maybeLoadNext();
  }

  function maybeLoadNext() {
    if (!state.active || busy || retryFn || !settings.autoNext) return;
    const last = sections[sections.length - 1];
    if (!last || !last.done || !last.info.next) return;
    const remain = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
    if (remain < window.innerHeight * 2) loadNext(last);
  }

  function loadNext(last) {
    if (book) {
      runLoad(async () => fillBookSection(addSection(bookInfo(last.info.next.ch))));
      return;
    }
    const url = last.info.next;
    if (sections.some((s) => sameChapter(s.info, url))) {   // 链接绕回已读过的章节
      last.info.next = null;
      updateEndStatus();
      return;
    }
    let sec = null;
    runLoad(async () => {
      if (!sec) {
        setStatus('正在加载下一章…');
        const doc = prefetched && prefetched.url === url ? prefetched.doc : await fetchPageDoc(url);
        prefetched = null;
        sec = addSection(parseChapterInfo(doc, url));
        cacheDoc(sec, pageNoOf(url) || 1, doc, url);
      }
      await loadChapter(sec);
    });
  }

  function setStatus(text, opts = {}) {
    const box = ui.status;
    box.textContent = '';
    if (text) box.append(h('span', {}, text));
    if (opts.retry) {
      retryFn = opts.retry;
      box.append(h('button', { class: 'btn pill', 'data-act': 'retry' }, '重试'));
    }
    if (opts.reload) box.append(h('a', { class: 'btn pill', href: location.href }, '刷新'));
    if (opts.link) box.append(h('a', { class: 'btn pill', href: opts.link[1] }, opts.link[0]));
    if (opts.nextAtt) {
      const t = opts.nextAtt.title;
      box.append(h('button', { class: 'btn pill', 'data-act': 'nextatt' }, `接着读「${t.length > 14 ? t.slice(0, 13) + '…' : t}」`));
    }
    if (opts.original) box.append(h('button', { class: 'btn pill', 'data-act': 'original' }, originalLabel()));
  }

  function updateEndStatus() {
    const last = sections[sections.length - 1];
    if (!last || !last.done || retryFn) return;
    if (!last.info.next) {
      if (book) setStatus('全文完', { nextAtt: book.nextAtt, original: true });
      else setStatus('已经是最后一章了', { link: ['返回目录', last.info.bookUrl || '/'] });
    } else if (!settings.autoNext) {
      setStatus('');
    }
  }

  function setActive(sec) {
    activeSec = sec;
    const { info } = sec;
    ui.title.textContent = info.bookTitle ? `${info.bookTitle} · ${info.title}` : info.title;
    document.title = info.bookTitle ? `${info.title} - ${info.bookTitle}` : info.title;
    if (book) return;   // 宝书友附件：网址一直是 帖子#read-附件号
    ui.toc.href = info.bookUrl || '/';
    if (location.href !== info.url) history.replaceState(history.state, '', info.url);
  }

  function updateActive() {
    // 平时以屏幕顶部为准；已经滚到底时，屏幕里最后出现的那章算当前章（章节很短时顶部够不着）
    const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    const line = atBottom ? window.innerHeight - 1 : BAR_H + 10;
    let cur = sections[0];
    for (const s of sections) {
      if (s.el.getBoundingClientRect().top <= line) cur = s;
      else break;
    }
    if (cur && cur !== activeSec) setActive(cur);
  }

  function restorePosition(sec, landed) {
    if (userScrolled && window.scrollY > 40) return;   // 加载期间用户已经开始往下读了
    let top = null;
    if (landed > 1) {
      const p = sec.parasEl.children[sec.pageStarts[landed - 1]];
      if (p) top = p.getBoundingClientRect().top - BAR_H - 12;
    } else {
      const rec = sec.info.bookId && load('progress', {})[sec.info.bookId];
      if (rec && sameChapter(sec.info, recUrl(rec)) && rec.pos > 0.005) {
        const r = sec.el.getBoundingClientRect();
        top = r.top + rec.pos * r.height - BAR_H;
      }
    }
    if (top != null) window.scrollTo(0, window.scrollY + top);
  }

  function saveProgress() {
    const s = activeSec;
    if (!state.active || !s || !s.done || !s.info.bookId) return;
    const r = s.el.getBoundingClientRect();
    const pos = Math.round(Math.min(1, Math.max(0, (BAR_H - r.top) / Math.max(1, r.height))) * 10000) / 10000;
    if (book) {
      saveRecord('bsyProgress', book.key, {
        book: book.name, chapter: s.info.title, ch: s.info.index, chapters: book.chapters.length, pos, time: Date.now(),
      });
      return;
    }
    const u = new URL(s.info.url);
    saveRecord('progress', s.info.bookId, {
      book: s.info.bookTitle, chapter: s.info.title, cid: s.info.id, url: u.pathname + u.search, pos, time: Date.now(),
    });
  }

  // 进度按书存，每个网站最多留 300 本
  function saveRecord(storeKey, key, rec) {
    const all = load(storeKey, {});
    all[key] = rec;
    const keys = Object.keys(all);
    if (keys.length > 300) {
      keys.sort((a, b) => all[a].time - all[b].time).slice(0, keys.length - 300).forEach((k) => delete all[k]);
    }
    save(storeKey, all);
  }

  // 进度记录里的章节地址（相对地址；1.0.0 存的字段叫 path）
  const recUrl = (rec) => rec.url || rec.path || '';

  // ------------------------------------------------------------ 书页：上次读到哪

  // key：进度记录的书号（专门适配的网站是网址里的书号，通用识别是 bookKeyOf）
  function enhanceBookPage(key) {
    const here = parseSiteUrl(location.href);
    const rec = load('progress', {})[key];
    if (!rec) return;
    const cid = rec.cid || parseSiteUrl(recUrl(rec)).id;
    // 按本页的网址格式拼「继续阅读」的地址，换了域名、网址格式也能接着读
    const resume = cid && here.scheme ? chapterUrl(here.scheme, cid, 1, location.href, here.id) : recUrl(rec);
    const pad = (n) => String(n).padStart(2, '0');
    const d = new Date(rec.time);
    const when = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const pct = rec.pos > 0.005 ? ` · ${Math.round(rec.pos * 100)}%` : '';
    const box = h('div', { class: 'dybz-resume' },
      h('span', {}, '上次读到：', h('b', {}, (rec.chapter || recUrl(rec)) + pct), h('small', {}, when)),
      h('a', { href: resume }, '继续阅读'));
    let mark = null;
    for (const a of document.querySelectorAll(SITE === 'auto' ? 'a[href]' : CONF.chapterLinks)) {
      const id = parseSiteUrl(a.href).id;
      if (cid ? id === cid : stripHash(a.href) === stripHash(resume)) {
        a.classList.add('dybz-last');
        mark = mark || a;
      }
    }
    const auto = SITE === 'auto';
    const after = !auto && CONF.resumeAfter && document.querySelector(CONF.resumeAfter);
    const before = !auto && CONF.resumeBefore && document.querySelector(CONF.resumeBefore);
    const list = auto && chapterListOf(mark);
    if (after) after.after(box);
    else if (before) before.before(box);
    else if (list) list.before(box);
    else document.body.prepend(box);
  }

  // ------------------------------------------------------------ 通用识别：没专门适配过的网站

  const INLINE_TAGS = new Set(('a abbr b bdi bdo big br cite code del dfn em font i img ins kbd label mark q s samp small span '
    + 'strike strong sub sup time tt u var wbr').split(' '));
  // 这些里面的字不算正文
  const NOT_TEXT_SEL = 'a, script, style, noscript, template, textarea, select, option, button, nav, header, footer, aside, h1, h2, h3, h4, h5, h6, [hidden]';
  const CHAPTER_NO_RE = /第\s*[0-9０-９零〇一二两三四五六七八九十百千万]+\s*[章节回卷话集篇]|^\s*(?:chapter|ch\.?)\s*\d+|^\s*\d+\s*[、.．:：\s]/i;
  // 链接文字（去掉空格、箭头、括号后）→ 哪种导航；「下一章」后面可以跟章名
  const NAV_KINDS = [
    ['next', /^(?:下一?|后一)(?:章节?|节|回|话|篇)(?:$|第|\d)|^next ?chapter$/i],
    ['prev', /^(?:上一?|前一)(?:章节?|节|回|话|篇)(?:$|第|\d)|^prev(?:ious)? ?chapter$/i],
    ['nextPage', /^(?:下一?|后一)页$|^next(?: ?page)?$/i],
    ['prevPage', /^(?:上一?|前一)页$|^prev(?:ious)?(?: ?page)?$/i],
  ];
  const TOC_RE = /目录$|^(?:返回|回到)?(?:书页|本书|章节列表|全部章节)$/;
  // 正文里要去掉的：表单、导航、标题（章名另外显示）、藏起来的元素
  const AUTO_STRIP = 'noscript, template, button, select, textarea, input, svg, canvas, video, audio, form, nav, header, footer, aside, h1, h2, [hidden], [aria-hidden="true"]';
  const NOISE_RE = /(^|[\s_-])(ads?|advert\w*|adsbygoogle|banner|share|comments?|recommend\w*|related|copyright|toolbar)($|[\s_-])/i;
  const HIDDEN_STYLE_RE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px|pt|em|rem)?\s*(?:;|!|$)/i;
  // 小说站常往正文里塞的推广行（只认 60 字以内的短行）
  const AUTO_JUNK_RE = /一秒记住|首发域名|最新网址|手机版阅读网址|请记住本站|本站域名|最快更新|无弹窗|章节错误|点此举报|加入书签|投推荐票|本章未完|点击下一页继续|收藏本站|百度搜索|浏览器阅读模式|(?:https?:\/\/|www\.)[\w-]+(?:\.[\w-]+)+/i;
  const guessCache = new WeakMap();
  const navCache = new WeakMap();
  let autoSel = null;   // 落地页认出的正文块的 #id 或 标签.类名，后面取的页先按它找，前后一致

  const wordLen = (s) => s.replace(/\s+/g, '').length;
  const okName = (c) => /^[A-Za-z_][\w-]*$/.test(c) && !/\d{3,}/.test(c) && !/^dybz-/.test(c);   // 带一长串数字的多半每页都变

  function stripHash(u) {
    const x = new URL(u, location.href);
    x.hash = '';
    return x.href;
  }

  // 找正文：每段文字记到它所在的块上（一段一个 <p> 或很短的小块的，记到外面那层），字最多的块就是正文
  function guessContent(doc) {
    if (guessCache.has(doc)) return guessCache.get(doc);
    let best = null;
    const body = doc.body;
    if (body) {
      const score = new Map();
      const small = new Map();   // 块 → 是不是「一小段」（同一块里有很多段文字时只算一次）
      const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const len = wordLen(n.nodeValue);
        let el = n.parentElement;
        if (!len || !el || el.closest(NOT_TEXT_SEL)) continue;
        while (el !== body && INLINE_TAGS.has(el.localName)) el = el.parentElement;
        if (el !== body) {
          if (!small.has(el)) small.set(el, el.localName === 'p' || (!el.querySelector('br, p, div') && wordLen(el.textContent) < 400));
          if (small.get(el)) el = el.parentElement;
        }
        score.set(el, (score.get(el) || 0) + len);
      }
      for (const [el, len] of score) if (!best || len > best.len) best = { el, len };
      // 正文被广告隔成几块一样的 div 时，用外面那层
      const p = best && best.el !== body && best.el.parentElement;
      if (p) {
        const { el } = best;
        const twins = [...p.children].filter((c) => c !== el && c.localName === el.localName
          && c.className === el.className && (score.get(c) || 0) >= 100);
        if (twins.length) best = { el: p, len: twins.reduce((a, c) => a + score.get(c), best.len) };
      }
    }
    guessCache.set(doc, best);
    return best;
  }

  // 手动选过的正文区域优先，其次是落地页认出的那块，这一页上都找不到再自动认
  function autoContent(doc) {
    for (const sel of [rule.content, autoSel]) {
      if (!sel) continue;
      let el = null;
      try {
        el = doc.querySelector(sel);
      } catch (e) { /* 选择器坏了 */ }
      if (el) return { el, len: wordLen(el.textContent), picked: true };
    }
    return guessContent(doc);
  }

  function contentOf(doc) {
    if (SITE !== 'auto') return doc.querySelector(CONF.content);
    const c = autoContent(doc);
    return c && c.len >= (c.picked ? 20 : 200) ? c.el : null;
  }

  // 正文块的 #id 或 标签.类名，要在这一页上只选中它一个
  function shapeSelector(el, doc) {
    if (!el || el === doc.body) return null;
    const cands = [];
    if (el.id && okName(el.id)) cands.push('#' + el.id);
    const cls = [...el.classList].filter(okName);
    if (cls.length) cands.push(el.localName + cls.map((c) => '.' + c).join(''));
    return cands.find((s) => doc.querySelectorAll(s).length === 1) || null;
  }

  // 像不像章节页：正文够多，还有上一章 / 下一章；手动选过正文区域的，找到那块就算
  function autoChapter(doc, minLen = 300) {
    const c = autoContent(doc);
    if (!c) return false;
    if (c.picked) return c.len >= 20;
    if (c.len < minLen) return false;
    const nav = findNav(doc, location.href);
    return !!(nav.next || nav.prev || (nav.nextPage && c.len >= 1000));
  }

  function navText(a) {
    let t = a.textContent.trim();
    if (!t) {
      const img = a.querySelector('img[alt]');
      t = a.getAttribute('title') || a.getAttribute('aria-label') || (img && img.getAttribute('alt')) || '';
    }
    return t.replace(/[\s←→«»‹›<>＜＞[\]【】()（）《》:：|·•_—-]+|快捷键/g, '');
  }

  // 只要同一个网站的、不是本页的、不是首页的地址
  function navUrl(href, base, here) {
    if (!href || /^\s*(?:javascript:|#|mailto:)/i.test(href)) return null;
    const u = absUrl(href.trim(), base);
    if (!u) return null;
    const x = new URL(u);
    x.hash = '';
    if (x.origin !== location.origin || x.href === here || (x.pathname === '/' && !x.search)) return null;
    return x.href;
  }

  function docBase(doc, url) {
    const b = doc.querySelector('base[href]');
    return (b && absUrl(b.getAttribute('href'), url)) || url;
  }

  // 上一章、下一章、上一页、下一页、目录的地址
  function findNav(doc, pageUrl) {
    if (navCache.has(doc)) return navCache.get(doc);
    const here = stripHash(pageUrl);
    const base = docBase(doc, here);
    const out = { prev: null, next: null, prevPage: null, nextPage: null, toc: null, tocText: '' };
    for (const a of doc.querySelectorAll('a[href]')) {
      const t = navText(a);
      if (!t || t.length > 40) continue;
      const hit = NAV_KINDS.find(([, re]) => re.test(t));
      const kind = hit ? hit[0] : (t.length <= 30 && TOC_RE.test(t) ? 'toc' : null);
      if (!kind || out[kind]) continue;
      const u = navUrl(a.getAttribute('href'), base, here);
      if (!u) continue;
      out[kind] = u;
      if (kind === 'toc') out.tocText = t;
    }
    // 笔趣阁一类模板把地址写在 JS 里：var next_page = "…"; var index_page = "…";
    if (!out.next || !out.prev || !out.toc) {
      const js = inlineScripts(doc);
      const fromJs = (re) => {
        const m = js.match(re);
        return m ? navUrl(m[1], base, here) : null;
      };
      out.next = out.next || fromJs(/\b(?:next_?page|next_?url|next_?chapter(?:_?url)?)\s*[=:]\s*["']([^"']+)["']/i);
      out.prev = out.prev || fromJs(/\b(?:prev(?:iew)?_?page|pre_?page|prev_?url|prev(?:ious)?_?chapter(?:_?url)?)\s*[=:]\s*["']([^"']+)["']/i);
      out.toc = out.toc || fromJs(/\b(?:index_?page|book_?url|chapter_?list(?:_?url)?|catalog_?url)\s*[=:]\s*["']([^"']+)["']/i);
    }
    const rel = (r) => {
      const l = doc.querySelector(`link[rel="${r}"][href], a[rel="${r}"][href]`);
      return l ? navUrl(l.getAttribute('href'), base, here) : null;
    };
    if (!out.next && !out.nextPage) out.nextPage = rel('next');
    if (!out.prev && !out.prevPage) out.prevPage = rel('prev');
    // 最后一章的「下一章」常指回目录
    for (const k of ['next', 'nextPage', 'prev', 'prevPage']) if (out[k] && out[k] === out.toc) out[k] = null;
    navCache.set(doc, out);
    return out;
  }

  // 章名：正文里或正文前面最近的标题，优先像「第 n 章」的；没有就用网页标题的第一段
  function chapterHeading(doc, el) {
    const hs = [...doc.querySelectorAll('h1, h2, h3')]
      .map((x) => ({ x, t: x.textContent.replace(/\s+/g, ' ').trim() }))
      .filter((o) => o.t && o.t.length <= 60);
    const inside = el ? hs.filter((o) => el.contains(o.x)) : [];
    const before = el ? hs.filter((o) => !el.contains(o.x) && (o.x.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) : hs;
    const order = [...inside, ...before.reverse()];
    const pick = order.find((o) => CHAPTER_NO_RE.test(o.t)) || order[0] || hs.find((o) => CHAPTER_NO_RE.test(o.t));
    return pick ? pick.t : '';
  }

  const splitDocTitle = (t) => (t || '').split(/\s*[_|｜]\s*|\s+[-–—]\s+/).map((s) => s.trim()).filter(Boolean);

  // 「第3章 xx (2/3)」「第3章 xx 第2页」→「第3章 xx」
  const stripPageMark = (t) => t
    .replace(/\s*[（(［[【]\s*(?:第\s*)?\d+\s*(?:[/／]\s*\d+\s*)?页?\s*[）)］\]】]\s*$/, '')
    .replace(/\s*(?:第\s*\d+\s*页|\d+\s*[/／]\s*\d+)\s*$/, '').trim();

  function autoTitle(doc) {
    const c = autoContent(doc);
    const raw = chapterHeading(doc, c && c.el) || splitDocTitle(doc.title)[0] || '';
    const m = raw.match(/^【(.+?)】\s*(.+)$/);   // 「【书名】章名」
    return { title: stripPageMark(m ? m[2] : raw), fullTitle: raw, book: m ? m[1] : '' };
  }

  // 网页标题一般是「章名_书名_网站名」或「书名 - 章名 - 网站名」：去掉章名那段和最后一段网站名
  function bookFromDocTitle(docTitle, chapter) {
    const ct = norm(chapter);
    let rest = splitDocTitle(docTitle).filter((s) => {
      const n = norm(s);
      return n && !(ct && (n === ct || n.includes(ct) || ct.includes(n)));
    });
    if (rest.length > 1) rest = rest.slice(0, -1);
    return (rest[0] || '').replace(/(?:最新章节|全文阅读|免费阅读|在线阅读|无弹窗|章节目录|txt下载|小说)+$/i, '').trim();
  }

  function metaContent(doc, name) {
    const m = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
    return m ? (m.getAttribute('content') || '').trim() : '';
  }

  // 进度按书存，书号 = 目录页的 域名+路径（没有目录链接就用章节所在的目录）
  function bookKeyOf(url) {
    const u = new URL(url, location.href);
    return u.host + u.pathname.replace(/\/(?:index\.\w+)?$/i, '') + u.search;
  }

  function parseAutoChapter(doc, pageUrl) {
    const url = stripHash(pageUrl);
    const nav = findNav(doc, url);
    const t = autoTitle(doc);
    const fromToc = nav.tocText.replace(/(?:章节)?目录$|最新章节$/, '');
    let bookTitle = metaContent(doc, 'og:novel:book_name') || t.book
      || (fromToc.length >= 2 && !/^(?:返回|回到|查看|进入|全部|本书|作品)$/.test(fromToc) ? fromToc : '')
      || bookFromDocTitle(doc.title, t.title);
    bookTitle = bookTitle.replace(/^《(.+)》$/, '$1').trim();
    let bookUrl = nav.toc;
    if (!bookUrl && bookTitle) {   // 没有「目录」链接，找文字就是书名的链接（面包屑、封面）
      const a = [...doc.querySelectorAll('a[href]')].find((x) => norm(navText(x)) === norm(bookTitle));
      bookUrl = a ? navUrl(a.getAttribute('href'), docBase(doc, url), url) : null;
    }
    return {
      auto: true,
      title: t.title || bookTitle || '正文',
      fullTitle: t.fullTitle,
      bookTitle,
      bookUrl,
      bookId: bookKeyOf(bookUrl || new URL('.', url).href),
      prev: nav.prev || nav.prevPage,
      next: nav.next,
      id: null,
      scheme: 'auto',
      url,
      pager: { urls: new Map(), current: null, total: 1 },
      seen: new Set([url]),   // 这一章取过的每一页
      pageNo: 1,
    };
  }

  // 同一章的下一页（页码链接 2、3、4，或「下一页」链接）；顺便用这一页的「下一章」更新 info.next
  function autoNextPage(info, doc, url) {
    const here = stripHash(url);
    const nav = findNav(doc, here);
    if (nav.next) info.next = nav.next;
    if (info.pager.total >= 60) {   // 一章不会这么多页，多半是每章标题都一样、分不出来：后面的另起一节
      if (!info.next && nav.nextPage) info.next = nav.nextPage;
      return null;
    }
    const base = docBase(doc, here);
    const stem = pageStem(info.url);
    let best = null;
    for (const a of doc.querySelectorAll('a[href]')) {
      const m = a.textContent.replace(/[\s[\]【】()（）第页]/g, '').match(/^\d{1,2}$/);
      const n = m ? Number(m[0]) : 0;
      if (n <= info.pageNo || (best && n >= best.n)) continue;
      const u = navUrl(a.getAttribute('href'), base, here);
      if (u && !info.seen.has(u) && pageStem(u) === stem) best = { n, u };
    }
    if (best) {
      info.pageNo = best.n;
      return best.u;
    }
    const np = nav.nextPage;
    if (np && np !== info.next && !info.seen.has(np)) {
      info.pageNo++;
      return np;
    }
    return null;
  }

  // 去掉页码后的地址：/view/123_2.html → /view/123，?id=5&page=2 → ?id=5（1～2 位数字才当页码）
  function pageStem(u) {
    const x = new URL(u);
    const path = x.pathname.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]\d{1,2}$/, '');
    const q = [...x.searchParams].filter(([, v]) => !/^\d{1,2}$/.test(v)).map(([k, v]) => `${k}=${v}`).sort().join('&');
    return `${x.origin}${path}?${q}`;
  }

  function samePageTitle(info, doc) {
    const t = autoTitle(doc).title;
    return !t || !info.title || norm(t) === norm(info.title);
  }

  function isTrailingNumber(el) {
    if (!/^\s*\d{1,5}\s*$/.test(el.textContent) || el.nextElementSibling) return false;
    for (let n = el.nextSibling; n; n = n.nextSibling) if (n.nodeValue && n.nodeValue.trim()) return false;
    return !!el.parentElement && wordLen(el.parentElement.textContent) > wordLen(el.textContent);   // 这一段除了数字还有别的字
  }

  function cleanAuto(root) {
    const gone = (el) => !root.contains(el);
    for (const el of root.querySelectorAll('[style]')) if (HIDDEN_STYLE_RE.test(el.getAttribute('style'))) el.remove();
    for (const el of root.querySelectorAll('[id], [class]')) {
      if (NOISE_RE.test(`${el.id} ${el.getAttribute('class') || ''}`)) el.remove();
    }
    // 链接为主的小块：导航条、推荐列表、页码
    for (const el of root.querySelectorAll('div, p, ul, ol, dl, table, center, section, li, span')) {
      if (gone(el)) continue;
      const all = wordLen(el.textContent);
      if (!all || all > 300) continue;
      let link = 0;
      for (const a of el.querySelectorAll('a')) link += wordLen(a.textContent);
      if (link >= all * 0.5) el.remove();
    }
    // 每段后面跟一个小数字的（段评数），三处以上才算
    const nums = [...root.querySelectorAll('span, sup, sub, i, em, small, b, a')].filter(isTrailingNumber);
    if (nums.length >= 3) nums.forEach((n) => n.remove());
  }

  // 书页上放「上次读到」的位置：章节列表前面
  function chapterListOf(a) {
    const start = a || [...document.querySelectorAll('a[href]')].find((x) => CHAPTER_NO_RE.test(x.textContent.trim()));
    for (let el = start && start.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.querySelectorAll('a[href]').length >= 8) return el;
    }
    return null;
  }

  function autoMain() {
    registerAutoMenu();
    if (!rule.on) {
      suggestReader();
      return;
    }
    if (tryAutoStart()) return;
    const key = bookKeyOf(location.href);
    if (load('progress', {})[key]) enhanceBookPage(key);
    const nav = findNav(document, location.href);
    if (!document.documentElement.classList.contains('dybz-on') && !nav.next && !nav.prev) return;
    // 有章节导航却没认出正文：可能是网页 JS 后填进去的，等页面加载完再认一次
    windowLoaded().then(() => sleep(800)).then(() => {
      guessCache.delete(document);
      navCache.delete(document);
      if (!state.active && !state.picking && !tryAutoStart()) document.documentElement.classList.remove('dybz-on');
    });
  }

  function tryAutoStart() {
    if (!autoChapter(document)) return false;
    // 记下章节网址的格式，以后打开同样格式的网址先藏原网页，免得广告闪一下
    const p = urlPattern(location.href);
    if (!rule.pat || rule.pat[0] !== p) saveRule({ pat: [p, ...(rule.pat || []).filter((x) => x !== p)].slice(0, 6) });
    startSafely();
    return true;
  }

  function registerAutoMenu() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    GM_registerMenuCommand(rule.on ? '在本站关闭阅读模式' : '在本站开启阅读模式', () => {
      saveRule(rule.on ? { on: null } : { on: true, noAsk: null });
      location.reload();
    });
    GM_registerMenuCommand('手动选正文区域', startPicker);
    if (rule.content) {
      GM_registerMenuCommand('恢复自动识别正文', () => {
        saveRule({ content: null });
        location.reload();
      });
    }
  }

  // 没开过的网站：页面像章节页就在右下角提示一下。所有网站都会走到这里，先做便宜的检查：有没有「上一章 / 下一章」链接
  function suggestReader() {
    if (rule.noAsk || !document.body) return;
    const chapterNav = NAV_KINDS.filter(([k]) => k === 'next' || k === 'prev').map(([, re]) => re);
    if (![...document.querySelectorAll('a[href]')].some((a) => {
      const t = navText(a);
      return t.length <= 40 && chapterNav.some((re) => re.test(t));
    })) return;
    const nav = findNav(document, location.href);
    if ((!nav.next && !nav.prev) || !autoChapter(document, 500)) return;
    const wrap = h('div', { id: 'dybz-suggest' });
    const sh = wrap.attachShadow({ mode: 'open' });
    const go = h('button', { title: '这个网站以后打开章节就进阅读模式' }, '阅读模式');
    const no = h('button', { class: 'x', title: '这个网站不再提示' }, '×');
    sh.append(h('style', {}, `.w { position: fixed; z-index: 2147483647; right: 12px; bottom: 16px; display: flex; align-items: center;
      border-radius: 20px; background: #8b6d3f; color: #fff; font: 14px/1.2 system-ui, sans-serif; box-shadow: 0 2px 10px rgba(0,0,0,.25); }
      button { all: unset; cursor: pointer; padding: 9px 6px 9px 14px; } button.x { padding: 9px 12px 9px 8px; opacity: .75; }`),
    h('div', { class: 'w' }, go, no));
    go.addEventListener('click', () => {
      saveRule({ on: true, noAsk: null });
      location.reload();
    });
    no.addEventListener('click', () => {
      saveRule({ noAsk: true });
      wrap.remove();
    });
    document.body.appendChild(wrap);
  }

  // ---------- 手动选正文区域

  const PICKER_CSS = `
:host { all: initial; }
.frame { position: fixed; z-index: 2147483646; pointer-events: none; box-sizing: border-box; border: 3px solid #e67e22; border-radius: 4px; background: rgba(230,126,34,.12); }
.frame[hidden] { display: none; }
.bar { position: fixed; z-index: 2147483647; left: 8px; right: 8px; bottom: 12px; max-width: 560px; margin: 0 auto; box-sizing: border-box; padding: 12px; border-radius: 12px; background: #2b2b2b; color: #fff; font: 14px/1.6 system-ui, -apple-system, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.35); }
.btns { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
button { all: unset; cursor: pointer; padding: 7px 12px; border-radius: 8px; background: #4a4a4a; color: #fff; font-size: 14px; }
button.main { background: #e67e22; }
`;

  function startPicker() {
    if (state.picking || !document.body) return;
    if (state.active) showOriginal();
    document.documentElement.classList.remove('dybz-on');
    for (const id of ['dybz-enter', 'dybz-suggest']) {
      const el = document.getElementById(id);
      if (el) el.remove();
    }
    state.picking = true;
    const frame = h('div', { class: 'frame', hidden: true });
    const msg = h('div', {});
    const wrap = h('div', { id: 'dybz-picker' });
    wrap.attachShadow({ mode: 'open' }).append(h('style', {}, PICKER_CSS), frame,
      h('div', { class: 'bar' }, msg, h('div', { class: 'btns' },
        h('button', { 'data-pk': 'up' }, '扩大一层'),
        h('button', { 'data-pk': 'ok', class: 'main' }, '就用这块'),
        rule.content ? h('button', { 'data-pk': 'auto' }, '恢复自动识别') : null,
        h('button', { 'data-pk': 'cancel' }, '取消'))));
    document.body.appendChild(wrap);
    let cur = null;
    const place = () => {
      frame.hidden = !cur;
      if (!cur) return;
      const r = cur.getBoundingClientRect();
      Object.assign(frame.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    const select = (el, guessed) => {
      cur = el && el !== document.documentElement ? el : null;
      msg.textContent = !cur ? '点一下正文里的任意一段话。'
        : `${guessed ? '自动识别的正文是框住的这块' : '框住了这块'}（约 ${wordLen(cur.textContent)} 字）。`
          + '不对就点一下正文里的一段话；只框住一段的话点「扩大一层」。';
      place();
    };
    const done = (patch) => {
      state.picking = false;
      wrap.remove();
      window.removeEventListener('resize', place);
      if (patch) {
        saveRule(patch);
        location.reload();
      }
    };
    pickHandlers.click = (e) => {
      e.preventDefault();
      const path = e.composedPath();
      if (path.includes(wrap)) {
        const b = path.find((n) => n.dataset && n.dataset.pk);
        const act = b && b.dataset.pk;
        if (act === 'up' && cur && cur !== document.body && cur.parentElement) select(cur.parentElement);
        else if (act === 'ok' && cur) done({ content: uniqueSelector(cur), on: true, noAsk: null });
        else if (act === 'auto') done({ content: null, on: true });
        else if (act === 'cancel') done();
        return;
      }
      select(pickBlock(path[0]));
    };
    pickHandlers.scroll = place;
    pickHandlers.keydown = (e) => {
      if (e.key === 'Escape') done();
    };
    window.addEventListener('resize', place);
    const g = guessContent(document);
    select(g && g.el, true);
  }

  // 点到的地方往外找到块（点在一段 <p> 上就取外面装着所有段落的那层）
  function pickBlock(t) {
    let el = t && t.nodeType === 1 ? t : t && t.parentElement;
    while (el && el !== document.body && (INLINE_TAGS.has(el.localName) || el.localName === 'p')) el = el.parentElement;
    return el;
  }

  // 能在这一页只选中 el 的 CSS 选择器，越短越好（同一网站别的章节页结构一样，照样能用）
  function uniqueSelector(el) {
    const parts = [];
    const nth = [];
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      if (e === document.body) {
        parts.unshift('body');
        nth.unshift('body');
        break;
      }
      if (e.id && okName(e.id)) {
        parts.unshift('#' + e.id);
        nth.unshift('#' + e.id);
        break;
      }
      const part = e.localName + [...e.classList].filter(okName).slice(0, 3).map((c) => '.' + c).join('');
      const same = e.parentElement ? [...e.parentElement.children].filter((c) => c.localName === e.localName) : [e];
      parts.unshift(part);
      nth.unshift(same.length > 1 ? `${part}:nth-of-type(${same.indexOf(e) + 1})` : part);
    }
    for (const list of [parts, nth]) {
      for (let i = list.length - 1; i >= 0; i--) {
        const sel = list.slice(i).join(' > ');
        try {
          if (document.querySelectorAll(sel).length === 1 && document.querySelector(sel) === el) return sel;
        } catch (e) { /* 不合法就试下一个 */ }
      }
    }
    return nth.join(' > ');
  }

  // ------------------------------------------------------------ 宝书友：帖子附件在线阅读

  const BOOK_EXT_RE = /\.(txt|zip|rar|7z)$/i;
  const SEVENZIP_WASM = 'https://cdn.jsdelivr.net/npm/7z-wasm@1.2.0/7zz.wasm';   // 版本和头部 @require 的 7zz.umd.js 一致
  const MAX_CHAPTER_CHARS = 20000;   // 一章太长（或整本没认出章节标题）就按这么多字切开
  let atts = [];
  let threadScrollY = 0;
  let pushedHash = false;   // 是点「在线阅读」进来的（返回帖子时用后退，免得历史里多一条）

  function bsyMain() {
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('清除在线阅读缓存的书', clearBookCache);
    atts = findAttachments(document);
    for (const att of atts) {
      if (att.needBuy) {
        att.link.after(h('span', { class: 'dybz-read-note' }, '（购买后可在线阅读）'));
        continue;
      }
      att.btn = h('a', { class: 'dybz-read', href: readHref(att.aid) });
      updateReadButton(att);
      att.link.after(att.btn);
    }
    window.addEventListener('hashchange', () => {
      const m = location.hash.match(READ_HASH_RE);
      if (m) {
        if (!book || book.key !== m[1]) openFromHash(true);
      } else if (book) {
        showOriginal({ fromHistory: true });
      }
    });
    if (READ_HASH_RE.test(location.hash)) openFromHash(false);
  }

  // 帖子里的小说附件（按页面顺序，同一个附件只算一次）
  function findAttachments(root) {
    const list = [];
    const seen = new Set();
    for (const a of root.querySelectorAll('a[href*="mod=attachment"], a[href*="action=attachpay"]')) {
      const name = attName(a);
      const aid = name && attAid(a);
      if (!aid || seen.has(aid)) continue;
      seen.add(aid);
      list.push({
        aid, name, link: a, url: a.href, needBuy: /action=attachpay/.test(a.href),
        title: name.replace(BOOK_EXT_RE, '').replace(/^[\w.-]+\.(?:com|net|org|cn)@/i, '').replace(/\s*\[[^\]]*\]$/, '').trim() || name,
      });
    }
    return list;
  }

  // 文件名：Discuz 原样是链接文字。宝书友装了附件美化插件（nayuan_attach_beautify），帖子一边加载一边改：
  // 链接挪进 p.buttons、文字改成「下载」，文件名放到同一块的 p.attnm > span.attachname，所以要到整个附件块里找
  function attName(a) {
    for (const s of [a.textContent, a.title]) {
      const t = (s || '').trim();
      if (BOOK_EXT_RE.test(t)) return t;
    }
    const box = a.closest('ignore_js_op, dl, li, tr') || a.parentElement;
    if (!box) return null;
    const named = box.querySelector('.attachname, .attnm');
    const t = named && named.textContent.trim();
    if (t && BOOK_EXT_RE.test(t)) return t;
    const m = box.textContent.match(/[^\s/\\:*?"<>|]+\.(?:txt|zip|rar|7z)(?![a-z0-9])/i);
    return m ? m[0] : null;
  }

  function attAid(a) {
    let m = (a.id || '').match(/^aid(\d+)$/);
    if (m) return m[1];
    const p = new URL(a.href).searchParams.get('aid');
    if (!p) return null;
    if (/^\d+$/.test(p)) return p;
    try {
      m = atob(p.replace(/-/g, '+').replace(/_/g, '/')).match(/^(\d+)\|/);
      return m ? m[1] : null;
    } catch (e) {
      return null;
    }
  }

  function readHref(aid) {
    const u = new URL(location.href);
    u.hash = 'read-' + aid;
    return u.href;   // 写全地址：Discuz 页面有 <base>，只写 #read-… 会跳到首页
  }

  function updateReadButton(att) {
    if (!att.btn) return;
    const rec = load('bsyProgress', {})[att.aid];
    att.btn.textContent = rec ? '继续阅读' : '在线阅读';
    if (rec) {
      const ch = rec.chapter.length > 12 ? rec.chapter.slice(0, 11) + '…' : rec.chapter;
      att.btn.append(h('small', {}, ch + (rec.pos > 0.005 ? ` ${Math.round(rec.pos * 100)}%` : '')));
    }
  }

  async function openFromHash(viaLink) {
    const m = location.hash.match(READ_HASH_RE);
    if (!m) return;
    let att = atts.find((a) => a.aid === m[1] && !a.needBuy);
    if (!att) {   // 这一页上没有这个附件（比如在帖子的别的页），缓存里有也能读
      const c = await cacheGet(m[1]);
      if (c) att = { aid: m[1], name: c.name, title: c.name, url: null, text: c.text };
    }
    if (!att) {
      document.documentElement.classList.remove('dybz-on');
      history.replaceState(history.state, '', location.pathname + location.search);
      return;
    }
    openBook(att, viaLink);
  }

  function openBook(att, viaLink) {
    if (state.active) showOriginal({ keepUrl: true });
    else threadScrollY = window.scrollY;
    pushedHash = viaLink;
    const i = atts.indexOf(att);
    book = {
      key: att.aid, name: att.title, att, chapters: null,
      nextAtt: i < 0 ? null : atts.slice(i + 1).find((a) => !a.needBuy) || null,
    };
    mountReader();
    window.scrollTo(0, 0);
    ui.title.textContent = book.name;
    document.title = book.name;
    runLoad(async () => {
      const g = gen;
      const text = await getBookText(att, g);
      if (g !== gen) return;
      book.chapters = textToChapters(text);
      if (!book.chapters.length) throw Object.assign(new Error('附件里没有读出文字'), { fatal: true });
      const rec = load('bsyProgress', {})[book.key];
      const ch = rec && rec.ch < book.chapters.length ? rec.ch : 0;
      openChapter(ch, rec && rec.ch === ch ? rec.pos : 0);
    });
  }

  function closeBook(opts) {
    book = null;
    sections.length = 0;
    activeSec = null;
    document.title = pageTitle;
    window.scrollTo(0, threadScrollY);
    atts.forEach(updateReadButton);
    if (opts.keepUrl || opts.fromHistory || !READ_HASH_RE.test(location.hash)) return;
    if (pushedHash) history.back();
    else history.replaceState(history.state, '', location.pathname + location.search);
  }

  function bookInfo(i) {
    const n = book.chapters.length;
    return {
      title: book.chapters[i].title, fullTitle: book.chapters[i].title, bookTitle: book.name, bookId: book.key,
      index: i, prev: i > 0 ? { ch: i - 1 } : null, next: i < n - 1 ? { ch: i + 1 } : null, txt: true,
    };
  }

  function fillBookSection(sec) {
    sec.pages = [book.chapters[sec.info.index].lines.map((l) => tidyLine([l]))];
    renderSection(sec, true);
    sec.done = true;
    return sec;
  }

  // 从第 i 章重新开始（pos 是在这一章里读到的比例）
  function openChapter(i, pos) {
    for (const s of sections) s.el.remove();
    sections.length = 0;
    const sec = fillBookSection(addSection(bookInfo(i)));
    setActive(sec);
    const r = sec.el.getBoundingClientRect();
    window.scrollTo(0, pos > 0.005 ? window.scrollY + r.top + pos * r.height - BAR_H : 0);
    lastScrollY = window.scrollY;
    ui.bar.classList.remove('hide');
    if (!busy) {
      retryFn = null;
      setStatus('');
      updateEndStatus();
      maybeLoadNext();
    }
    saveProgress();
  }

  function toggleToc() {
    const p = ui.tocPanel;
    if (!p.hidden || !book || !book.chapters) {
      p.hidden = true;
      return;
    }
    ui.panel.hidden = true;
    const cur = activeSec ? activeSec.info.index : -1;
    p.textContent = '';
    p.append(h('div', { class: 'head' }, `${book.name} · 共 ${book.chapters.length} 章`));
    book.chapters.forEach((c, i) => p.append(
      h('button', { class: i === cur ? 'btn item cur' : 'btn item', 'data-act': 'goto', 'data-ch': i }, c.title)));
    p.hidden = false;
    ui.bar.classList.remove('hide');
    const el = p.querySelector('.cur');
    if (el) p.scrollTop = el.offsetTop - p.clientHeight / 2;
  }

  // ---------- 取附件、解压、认编码

  async function getBookText(att, g) {
    if (att.text) return att.text;
    const cached = await cacheGet(att.aid);
    if (cached && cached.text) return cached.text;
    if (!att.url) throw new Error('找不到这个附件的下载地址');
    const status = (t) => g === gen && setStatus(t);
    status('正在取附件…');
    const { bytes, type } = await downloadBytes(att.url,
      (got, total) => status(`正在取附件 ${fmtSize(got)}${total >= got ? ' / ' + fmtSize(total) : ''}…`));
    if (!bytes.length) throw new Error('网站给的附件是空的');
    const kind = sniffBytes(bytes, type);
    if (kind === 'html') throw new Error(htmlMessage(bytes));
    let text;
    if (kind === 'text') {
      text = decodeText(bytes);
    } else {
      status(`正在解压（${fmtSize(bytes.length)}）…`);
      text = pickTexts(await extractArchive(bytes, g)).map((f) => decodeText(f.data)).join('\n\n');
    }
    cachePut({ key: att.aid, name: att.title, text, time: Date.now() });
    return text;
  }

  const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

  async function downloadBytes(url, onProgress) {
    let res;
    try {
      res = await fetch(url, { credentials: 'include' });
    } catch (e) {
      // 附件放在别的域名时，跳过去会被跨域拦下，换成油猴的请求（照样带登录 cookie）
      if (typeof GM_xmlhttpRequest !== 'function') throw new Error('附件下载失败：' + e.message);
      return gmGet(url, onProgress);
    }
    if (!res.ok) throw new Error(`附件下载失败：HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body || !res.body.getReader) return { bytes: new Uint8Array(await res.arrayBuffer()), type };
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      onProgress(got, total);
    }
    const bytes = new Uint8Array(got);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.length;
    }
    return { bytes, type };
  }

  function gmGet(url, onProgress) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, responseType: 'arraybuffer', timeout: 120000,
        onprogress: (e) => onProgress && onProgress(e.loaded, e.lengthComputable ? e.total : 0),
        onload: (r) => {
          if (r.status < 200 || r.status >= 300) {
            reject(new Error(`下载失败：HTTP ${r.status}`));
            return;
          }
          const m = (r.responseHeaders || '').match(/^content-type:\s*(.*)$/im);
          resolve({ bytes: new Uint8Array(r.response), type: m ? m[1].trim() : '' });
        },
        onerror: () => reject(new Error('下载失败：网络错误')),
        ontimeout: () => reject(new Error('下载失败：超时')),
      });
    });
  }

  // 'archive' / 'html'（网站没给文件，给了个提示页）/ 'text'
  function sniffBytes(b, type) {
    const sig = (...xs) => xs.every((x, i) => b[i] === x);
    if (sig(0x50, 0x4b, 0x03, 0x04) || sig(0x52, 0x61, 0x72, 0x21) || sig(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)
      || sig(0x1f, 0x8b) || sig(0x42, 0x5a, 0x68)) return 'archive';   // zip、rar、7z、gz、bz2
    let i = sig(0xef, 0xbb, 0xbf) ? 3 : 0;
    while (i < b.length && i < 512 && b[i] <= 0x20) i++;
    const head = String.fromCharCode(...b.subarray(i, i + 16)).toLowerCase();
    if (/^<(!doctype|html|head|body|\?xml)/.test(head) || (b[i] === 0x3c && /html|xml/i.test(type))) return 'html';
    return 'text';
  }

  function htmlMessage(bytes) {
    const html = decodeText(bytes);
    if (/_cf_chl_opt|challenge-platform/.test(html)) return '网站要求做人机验证：刷新一下页面，过了验证再点在线阅读';
    const doc = parseHtml(html.replace(/<!\[CDATA\[|\]\]>/g, ''));
    doc.querySelectorAll('script, style').forEach((n) => n.remove());
    const el = doc.querySelector('#messagetext p, .alert_error p, .alert_info p, .jump_c p, #messagetext, .alert_error, .alert_info, .jump_c');
    const msg = (el || doc.body || doc.documentElement).textContent.replace(/\s+/g, ' ').trim().slice(0, 80);
    return '网站没有给出附件' + (msg ? '：' + msg : '，可能要先登录或购买');
  }

  // UTF-8 和 GBK 的 txt 都有；论坛加的头和正文编码偶尔不一样，所以按「坏字多不多」判断，不要求整篇严格是 UTF-8
  function decodeText(b) {
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
    const u = new TextDecoder('utf-8').decode(b);
    const limit = Math.max(4, u.length / 1000);
    let bad = 0;
    for (let i = u.indexOf('�'); i !== -1 && bad <= limit; i = u.indexOf('�', i + 1)) bad++;
    return bad <= limit ? u : new TextDecoder('gb18030').decode(b);
  }

  let wasmPromise = null;
  function loadWasm() {
    if (!wasmPromise) {
      wasmPromise = fetch(SEVENZIP_WASM)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .catch((e) => {
          if (typeof GM_xmlhttpRequest !== 'function') throw e;
          return gmGet(SEVENZIP_WASM).then((r) => r.bytes.buffer);
        })
        .catch((e) => {
          wasmPromise = null;
          throw new Error('解压组件（7z-wasm，约 1.6 MB）下载失败：' + e.message);
        });
    }
    return wasmPromise;
  }

  // 用 7-Zip 解开 zip / rar / 7z，返回 [{ path, data }]；有密码就问
  async function extractArchive(bytes, g) {
    if (typeof SevenZip !== 'function') throw new Error('解压组件没加载上（脚本头部的 @require），现在只能读 txt 附件');
    const wasmBinary = await loadWasm();
    let password = 'none';   // 随便给一个：没加密时用不上；不给的话 7-Zip 会弹输入框问
    for (let attempt = 0; ; attempt++) {
      if (g !== gen) throw new Error('已取消');
      const log = [];
      const sz = await SevenZip({ wasmBinary, print: (s) => log.push(s), printErr: (s) => log.push(s), stdin: () => null });
      sz.FS.writeFile('/archive', bytes);
      sz.FS.mkdir('/out');
      let code;
      try {
        code = sz.callMain(['x', '/archive', '-o/out', '-y', '-bd', '-p' + password]);
      } catch (e) {
        throw new Error('解压失败：' + (e && e.message || e));
      }
      const text = log.join('\n');
      const files = readTree(sz.FS, '/out');
      const wrongPass = /wrong password|can ?not open encrypted/i.test(text);
      if (files.length && (code === 0 || !wrongPass)) return files;
      if (!wrongPass) throw new Error('解压失败：' + (text.split('\n').filter((l) => l.trim()).slice(-2).join(' ') || `退出码 ${code}`));
      const p = window.prompt(attempt ? '密码不对，再输一次（帖子里一般写着）：' : '这个压缩包有密码，请输入（帖子里一般写着）：', '');
      if (!p) throw new Error('压缩包有密码，没有解开');
      password = p;
    }
  }

  function readTree(FS, dir) {
    const out = [];
    for (const name of FS.readdir(dir)) {
      if (name === '.' || name === '..') continue;
      const p = `${dir}/${name}`;
      if (FS.isDir(FS.stat(p).mode)) out.push(...readTree(FS, p));
      else out.push({ path: p.slice('/out/'.length), data: FS.readFile(p) });
    }
    return out;
  }

  // 压缩包里的 txt，按文件名排；有正经大文件时丢掉论坛塞进去的小说明文件
  function pickTexts(files) {
    let txt = files.filter((f) => /\.txt$/i.test(f.path));
    if (!txt.length) {
      const names = files.map((f) => f.path.split('/').pop()).join('、');
      throw new Error(`压缩包里没有 txt 文件${names ? '，只有：' + names.slice(0, 100) : ''}`);
    }
    const biggest = Math.max(...txt.map((f) => f.data.length));
    if (biggest >= 8000) txt = txt.filter((f) => f.data.length >= Math.min(4000, biggest / 4));
    return txt.sort((a, b) => a.path.localeCompare(b.path, 'zh-Hans-CN', { numeric: true }));
  }

  // ---------- 分章

  const CN_NUM = '[0-9０-９零〇一二两三四五六七八九十百千万]+';
  const HEADING_RES = [
    // 第12章 标题、第一卷、第1-5章；「章」「卷」后面可以直接接标题
    new RegExp(`^[【\\[]?(?:正文\\s*)?第\\s*${CN_NUM}(?:\\s*[-－—~～至到]\\s*${CN_NUM})?\\s*[章卷]`),
    // 第三回、第2节……这些字常出现在正文里（第二回合、第一部分），后面必须是空格、标点或行尾
    new RegExp(`^[【\\[]?(?:正文\\s*)?第\\s*${CN_NUM}\\s*[回节集部篇幕话](?:$|[\\s:：、.．·—\\-】\\]])`),
    /^(?:序章|序言|楔子|引子|前言|尾声|后记|番外篇?|终章|大?结局|完本感言)(?:$|[\s:：、.．·—\-(（【])/,
  ];

  function headingOf(line) {
    const t = line.replace(/^[\s　﻿]+|[\s　]+$/g, '');
    if (!t || t.length > 40 || /。|[，；]$/.test(t)) return null;   // 带句号的是正文
    return HEADING_RES.some((re) => re.test(t)) ? t.replace(/\s+/g, ' ') : null;
  }

  // 论坛给文件加的头：上下两行横线，中间是「本文件由…上传」「论坛地址」之类
  function stripBanner(lines) {
    let i = 0;
    while (i < lines.length && !lines[i].trim()) i++;
    const rule = (l) => /^[-—=*_~]{8,}$/.test((l || '').replace(/^﻿/, '').trim());
    if (!rule(lines[i])) return lines;
    for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) {
      if (!rule(lines[j])) continue;
      return /上传|论坛|书苑|书屋|地址|本文件|来自|发布/.test(lines.slice(i + 1, j).join('')) ? lines.slice(j + 1) : lines;
    }
    return lines;
  }

  function splitLines(lines, max) {
    const parts = [];
    let cur = [];
    let n = 0;
    for (const l of lines) {
      cur.push(l);
      n += l.length;
      const t = l.trim();
      if (n >= max && (!t || SENTENCE_END_RE.test(t) || n >= max * 1.5)) {
        parts.push(cur);
        cur = [];
        n = 0;
      }
    }
    if (cur.some((l) => l.trim()) || !parts.length) parts.push(cur);
    return parts;
  }

  function textToChapters(text) {
    const lines = stripBanner(text.replace(/\r\n?/g, '\n').split('\n'));
    const found = [];
    let cur = { title: '开头', lines: [] };
    const flush = () => {
      if (cur.lines.some((l) => l.trim())) found.push(cur);   // 只有标题没有正文的（如连着两行「第1章」「第1章 xxx」）丢掉
    };
    for (const line of lines) {
      const head = headingOf(line);
      if (head) {
        flush();
        cur = { title: head, lines: [] };
      } else {
        cur.lines.push(line);
      }
    }
    flush();
    const noHeads = found.length < 2;
    const out = [];
    for (const c of found) {
      const parts = splitLines(c.lines, MAX_CHAPTER_CHARS);
      parts.forEach((p, k) => {
        let title = c.title;
        if (parts.length > 1) title = noHeads ? `第 ${out.length + 1} 部分` : `${c.title}（${k + 1}）`;
        else if (noHeads && title === '开头') title = '正文';
        out.push({ title, lines: p });
      });
    }
    return out;
  }

  // ---------- 缓存（IndexedDB，只在这个浏览器里，最近 5 本）

  const DB_NAME = 'dybz-reader-books';
  const CACHE_KEEP = 5;

  function idbOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('books', { keyPath: 'key' }).createIndex('time', 'time');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbRun(mode, fn) {
    const db = await idbOpen();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('books', mode);
        const req = fn(tx.objectStore('books'));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  const cacheGet = (key) => idbRun('readonly', (s) => s.get(key)).catch(() => null);

  async function cachePut(rec) {
    try {
      await idbRun('readwrite', (s) => s.put(rec));
      await idbRun('readwrite', (s) => {
        let n = 0;
        const cur = s.index('time').openKeyCursor(null, 'prev');
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return;
          if (++n > CACHE_KEEP) s.delete(c.primaryKey);
          c.continue();
        };
      });
    } catch (e) {
      console.warn('[第一版主阅读模式] 缓存失败', e);
    }
  }

  function clearBookCache() {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => window.alert('已清除在线阅读缓存的书（阅读进度还在）');
    req.onerror = () => window.alert('清除失败：' + req.error);
  }

  // 放在最后：脚本晚于页面加载时会立即执行 main，上面的 let/const 必须先初始化完
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main, { once: true });
  else main();
})();
