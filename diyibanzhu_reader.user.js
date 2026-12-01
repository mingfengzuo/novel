// ==UserScript==
// @name         第一版主阅读模式
// @namespace    local.novel.diyibanzhu-reader
// @version      1.1.0
// @description  第一版主网（diyibanzhu）手机版阅读模式：一章多页自动拼成一页、读到章末自动接下一章、字号行距背景可调、把网站的硬换行接回整段、屏蔽广告和复制限制、记住每本书读到哪
// @match        *://*.diyibanzhu.me/*
// @match        *://diyibanzhu.me/*
// @match        *://*.diyibanzhu.click/*
// @include      /^https?:\/\/([^\/]+\.)?\d*diyibanzhu\.[a-z]+\//
// @run-at       document-start
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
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
 */
(function () {
  'use strict';
  if (window.top !== window.self) return;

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

  const INDENT_RE = /^(?:[\u3000\u00a0]|\s{2,})/;               // 段首缩进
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
`;

  // 认网址：{ kind: 'chapter', scheme, id, page } / { kind: 'book', scheme, id } / {}
  // 章节号可能拿不到（「从头开始阅读」是 _start.html 或 id=0），这时 id 为 null
  function parseSiteUrl(url) {
    if (!url) return {};
    let u;
    try {
      u = new URL(url, location.href);
    } catch (e) {
      return {};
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

  function chapterUrl(scheme, id, page, base) {
    const path = scheme === 'wap'
      ? `/wap.php?action=article&id=${id}${page > 1 ? '&fenye=' + page : ''}`
      : `/view/${id}${page > 1 ? '_' + page : ''}.html`;
    return new URL(path, base || location.href).href;
  }

  const state = { active: false };
  const isChapterUrl = parseSiteUrl(location.href).kind === 'chapter';

  function early() {
    const style = document.createElement('style');
    style.id = 'dybz-page-style';
    style.textContent = PAGE_CSS;
    (document.head || document.documentElement).appendChild(style);
    if (settings.enabled && isChapterUrl) {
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
  const BLOCKED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'touchmove',
    'keydown', 'keyup', 'keypress', 'contextmenu', 'copy', 'cut', 'selectstart', 'dragstart', 'scroll'];
  const ownHandlers = {};
  for (const type of BLOCKED_EVENTS) {
    window.addEventListener(type, (e) => {
      if (!state.active) return;
      const fn = ownHandlers[type];
      if (fn) {
        try {
          fn(e);
        } catch (err) {
          console.error('[第一版主阅读模式]', err);
        }
      }
      e.stopImmediatePropagation();
    }, { capture: true, passive: type !== 'keydown' });
  }

  function main() {
    registerMenu();
    if (document.getElementById('nr1')) {
      if (settings.enabled) {
        try {
          startReader();
        } catch (e) {
          console.error('[第一版主阅读模式] 启动失败，显示原网页', e);
          showOriginal();
        }
      } else {
        showEnterButton();
      }
      return;
    }
    // 不是章节页（或者是 Cloudflare 验证页）：把原网页放出来
    document.documentElement.classList.remove('dybz-on');
    if (parseSiteUrl(location.href).kind === 'book' && document.querySelector('p.info')) enhanceBookPage();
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
        const text = await res.text();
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

  const parseHtml = (html) => new DOMParser().parseFromString(html, 'text/html');

  // 段落被打乱的页面：内联脚本里有一个 base64 串，解出来是逗号分隔的数字（段落顺序）
  function hasShuffle(scriptText) {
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

  // 在隐藏的 iframe 里打开页面，让网站自己的 JS 把段落排好，再取排好后的 HTML
  function loadViaIframe(url) {
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');   // 不许弹窗、不许跳转顶层页面
      frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:400px;height:800px;border:0;';
      const finish = (fn, v) => {
        clearTimeout(timer);
        frame.remove();
        fn(v);
      };
      const timer = setTimeout(() => finish(reject, new Error('页面加载超时')), 20000);
      frame.addEventListener('load', () => setTimeout(() => {
        try {
          finish(resolve, frame.contentDocument.documentElement.outerHTML);
        } catch (e) {
          finish(reject, e);
        }
      }, 800));
      frame.src = url;
      document.body.appendChild(frame);
    });
  }

  async function fetchPageDoc(url) {
    const html = await fetchText(url);
    const doc = parseHtml(html);
    if (hasShuffle(inlineScripts(doc))) return parseHtml(await loadViaIframe(url));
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

  // 两个地址是不是同一章（章节号相同；拿不到章节号就比整个地址）
  function sameChapter(info, url) {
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
    const root = nr1.cloneNode(true);
    root.querySelectorAll('script, style, iframe, ins, center, .chapterPages').forEach((n) => n.remove());
    const lines = [[]];
    (function walk(node) {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          const t = n.nodeValue.replace(/[\r\n\t]+/g, '');   // 源码排版用的换行；真正的换行是 <br>
          if (t) lines[lines.length - 1].push(t);
        } else if (n.nodeType === 1) {
          const tag = n.tagName.toLowerCase();
          if (tag === 'br') {
            lines.push([]);
          } else if (tag === 'img') {
            const src = absUrl(n.getAttribute('src') || '', pageUrl);
            if (src) lines[lines.length - 1].push({ img: src });
          } else {
            const block = /^(p|div|li|h[1-6]|section|blockquote)$/.test(tag);
            if (block) lines.push([]);
            walk(n);
            if (block) lines.push([]);
          }
        }
      }
    })(root);
    return lines.map(tidyLine).map((l) => (JUNK_LINE_RES.some((re) => re.test(lineText(l).trim())) ? [] : l));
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
        if (!settings.reflow || !paras.length) join = false;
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

  function startReader() {
    state.active = true;
    initialUrl = location.href;
    // 网址不是认得的格式时 early() 不会藏原网页，这里补上
    document.documentElement.classList.add('dybz-on');
    try {
      history.scrollRestoration = 'manual';
    } catch (e) { /* 老浏览器 */ }
    for (const a of ['oncopy', 'oncut', 'oncontextmenu', 'ondragstart', 'onselectstart']) document.body.removeAttribute(a);

    buildUI();
    applySettings();
    ownHandlers.click = onClick;
    ownHandlers.keydown = onKeydown;
    ownHandlers.scroll = onScroll;
    window.addEventListener('pagehide', saveProgress);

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
    ui.toc = h('a', { class: 'btn', href: '/' }, '‹ 目录');
    ui.title = h('div', { class: 'title' });
    ui.bar = h('div', { class: 'bar' }, ui.toc, ui.title, h('button', { class: 'btn', 'data-act': 'panel', title: '阅读设置' }, 'Aa'));
    ui.panel = buildPanel();
    ui.main = h('main');
    ui.status = h('div', { class: 'status' });
    ui.root = h('div', { class: 'root' }, ui.bar, ui.panel, ui.main, ui.status);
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
        h('button', { class: 'btn pill', 'data-act': 'original' }, '看原网页')));
  }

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
        ui.bar.classList.remove('hide');
        break;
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
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && activeSec) {
      const u = e.key === 'ArrowLeft' ? activeSec.info.prev : activeSec.info.next;
      if (u) location.href = u;
    }
  }

  function onScroll() {
    const y = window.scrollY;
    if (Math.abs(y - lastScrollY) > 6) {
      ui.bar.classList.toggle('hide', y > lastScrollY && y > 120 && ui.panel.hidden);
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

  function showOriginal() {
    saveProgress();
    state.active = false;
    if (host) host.remove();
    document.documentElement.classList.remove('dybz-on');
    document.documentElement.style.removeProperty('--dybz-bg');
    if (initialUrl && location.href !== initialUrl) history.replaceState(history.state, '', initialUrl);
    window.scrollTo(0, 0);
    showEnterButton();
  }

  function showEnterButton() {
    const b = document.createElement('button');
    b.textContent = '阅读模式';
    b.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:12px;bottom:16px;padding:9px 14px;border-radius:20px;'
      + 'background:#8b6d3f;color:#fff;font:14px/1.2 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.25);cursor:pointer;';
    b.addEventListener('click', () => {
      settings.enabled = true;
      saveSettings();
      location.reload();
    });
    document.body.appendChild(b);
  }

  // ------------------------------------------------------------ 章节

  function addSection(info) {
    const nav = (url, text) => (url ? h('a', { class: 'btn', href: url }, text) : h('span', { class: 'btn off' }, text));
    const parasEl = h('div', { class: 'paras' });
    const el = h('section', { class: 'chapter' },
      h('div', { class: 'book' }, info.bookTitle),
      h('h2', {}, info.title),
      parasEl,
      h('nav', { class: 'chap-nav' }, nav(info.prev, '上一章'), nav(info.bookUrl, '目录'), nav(info.next, '下一章')));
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
  async function loadChapter(sec) {
    const info = sec.info;
    for (let k = sec.pages.length + 1; k <= info.pager.total; k++) {
      let entry = sec.docCache.get(k);
      if (!entry) {
        const url = pageUrlFor(info, k);
        if (!url) throw new Error(`不知道「${info.title}」第 ${k} 页的地址`);
        setStatus(`正在加载「${info.title}」第 ${k}/${info.pager.total} 页…`);
        entry = { doc: await fetchPageDoc(url), url };
        mergePager(info, entry.doc, url);
      }
      const nr1 = entry.doc.querySelector('#nr1');
      if (!nr1) throw new Error(`「${info.title}」第 ${k} 页里没找到正文`);
      sec.pages.push(extractLines(nr1, entry.url));
      sec.docCache.delete(k);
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
    try {
      await task();
      setStatus('');
    } catch (e) {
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
        const doc = await fetchPageDoc(url);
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
    if (opts.original) box.append(h('button', { class: 'btn pill', 'data-act': 'original' }, '看原网页'));
  }

  function updateEndStatus() {
    const last = sections[sections.length - 1];
    if (!last || !last.done || retryFn) return;
    if (!last.info.next) setStatus('已经是最后一章了', { link: ['返回目录', last.info.bookUrl || '/'] });
    else if (!settings.autoNext) setStatus('');
  }

  function setActive(sec) {
    activeSec = sec;
    const { info } = sec;
    ui.title.textContent = info.bookTitle ? `${info.bookTitle} · ${info.title}` : info.title;
    ui.toc.href = info.bookUrl || '/';
    document.title = info.bookTitle ? `${info.title} - ${info.bookTitle}` : info.title;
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
    const pos = Math.min(1, Math.max(0, (BAR_H - r.top) / Math.max(1, r.height)));
    const all = load('progress', {});
    const u = new URL(s.info.url);
    all[s.info.bookId] = {
      book: s.info.bookTitle, chapter: s.info.title, cid: s.info.id, url: u.pathname + u.search,
      pos: Math.round(pos * 10000) / 10000, time: Date.now(),
    };
    const keys = Object.keys(all);
    if (keys.length > 300) {
      keys.sort((a, b) => all[a].time - all[b].time).slice(0, keys.length - 300).forEach((k) => delete all[k]);
    }
    save('progress', all);
  }

  // 进度记录里的章节地址（相对地址；1.0.0 存的字段叫 path）
  const recUrl = (rec) => rec.url || rec.path || '';

  // ------------------------------------------------------------ 书页：上次读到哪

  function enhanceBookPage() {
    const here = parseSiteUrl(location.href);
    const rec = load('progress', {})[here.id];
    if (!rec) return;
    const cid = rec.cid || parseSiteUrl(recUrl(rec)).id;
    // 按本页的网址格式拼「继续阅读」的地址，换了域名、网址格式也能接着读
    const resume = cid ? chapterUrl(here.scheme, cid, 1) : recUrl(rec);
    const pad = (n) => String(n).padStart(2, '0');
    const d = new Date(rec.time);
    const when = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const pct = rec.pos > 0.005 ? ` · ${Math.round(rec.pos * 100)}%` : '';
    const box = h('div', { class: 'dybz-resume' },
      h('span', {}, '上次读到：', h('b', {}, (rec.chapter || recUrl(rec)) + pct), h('small', {}, when)),
      h('a', { href: resume }, '继续阅读'));
    const detail = document.querySelector('.mod.detail');
    if (detail) detail.after(box);
    else document.body.prepend(box);
    for (const a of document.querySelectorAll('.chapter-list a[href]')) {
      const id = parseSiteUrl(a.href).id;
      if (cid ? id === cid : new URL(a.href).href === new URL(resume, location.href).href) a.classList.add('dybz-last');
    }
  }

  // 放在最后：脚本晚于页面加载时会立即执行 main，上面的 let/const 必须先初始化完
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main, { once: true });
  else main();
})();
