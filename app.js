(() => {
  const lessons = (window.JP_LESSONS || []).slice().sort((a, b) => a.num - b.num);
  const units = window.JP_UNITS || [];
  const kosoado = window.JP_KOSOADO;
  const categories = window.JP_CATEGORIES;
  const audioMap = window.JP_AUDIO_MAP || {};

  const savedView = localStorage.getItem('jp_last_view');
  const validViews = new Set([...lessons.map(l => l.id), ...units.map(u => u.id), 'categories', 'kosoado', 'favorites']);
  const state = {
    view: validViews.has(savedView) ? savedView : (lessons[0]?.id || 'l1'),
    tab: 'grammar',               // 'grammar' | 'inClass' | 'vocab' | 'texts'
    catSection: 'all',            // 'all' | 'family' | 'time' | 'position' | 'verbs' | 'transitivity' | 'nouns' | 'adjectives' | 'adverbs' | 'conjunctions'
    hideCn: false,
    hideKana: false,
    rate: parseFloat(localStorage.getItem('jp_rate') || '1.0'),
    favorites: JSON.parse(localStorage.getItem('jp_favs') || '[]'),
    playingEl: null,
    queue: [],
    queueIdx: -1,
    queueTimer: null
  };

  // Instant Web Audio API Engine + Background Preloader (eliminates iOS Safari <audio> buffering lag)
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let audioCtx = null;
  let activeSource = null;
  let playToken = 0;
  const bufferCache = new Map(); // url -> Promise<AudioBuffer>
  const audioEl = new Audio();
  audioEl.preload = 'auto';

  function ensureAudioCtx() {
    if (!AudioCtx) return null;
    if (!audioCtx) {
      audioCtx = new AudioCtx();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  // Unlock iOS Safari AudioContext immediately on first touch
  function unlockIosAudio() {
    const ctx = ensureAudioCtx();
    if (ctx) {
      try {
        const silent = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = silent;
        src.connect(ctx.destination);
        src.start(0);
      } catch (_) {}
    }
    document.removeEventListener('touchstart', unlockIosAudio);
    document.removeEventListener('pointerdown', unlockIosAudio);
  }
  document.addEventListener('touchstart', unlockIosAudio, { passive: true });
  document.addEventListener('pointerdown', unlockIosAudio, { passive: true });

  function loadAudioBuffer(url) {
    if (bufferCache.has(url)) return bufferCache.get(url);
    const ctx = ensureAudioCtx();
    if (!ctx) return Promise.reject(new Error('No AudioContext'));
    const p = fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then(arr => new Promise((resolve, reject) => {
        ctx.decodeAudioData(arr, resolve, reject);
      }))
      .catch(err => {
        bufferCache.delete(url);
        throw err;
      });
    bufferCache.set(url, p);
    return p;
  }

  function preloadVisibleAudio() {
    if (!AudioCtx) return;
    const urls = [];
    const seen = new Set();
    $main.querySelectorAll('[data-tts]').forEach(el => {
      const url = audioMap[el.dataset.tts];
      if (url && !seen.has(url) && !bufferCache.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    });
    if (!urls.length) return;
    let idx = 0;
    const concurrency = 4;
    function pump() {
      if (idx >= urls.length) return;
      const u = urls[idx++];
      loadAudioBuffer(u).catch(() => {}).finally(pump);
    }
    for (let i = 0; i < Math.min(concurrency, urls.length); i++) pump();
  }

  const $nav = document.getElementById('lessonNav');
  const $main = document.getElementById('mainContent');
  const $bottomTabs = document.getElementById('bottomTabs');
  const $speedBtn = document.getElementById('speedBtn');
  const $playerBar = document.getElementById('playerBar');
  const $playerNowText = document.getElementById('playerNowText');
  const $playerProgress = document.getElementById('playerProgress');
  const $playerStopBtn = document.getElementById('playerStopBtn');
  const $audioStatusText = document.getElementById('audioStatusText');
  const $searchModal = document.getElementById('searchModal');
  const $searchInput = document.getElementById('searchInput');
  const $searchResults = document.getElementById('searchResults');

  const PLAY_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>';

  // Helper: escape HTML
  function esc(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBold(str = '') {
    return esc(str).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  }

  function saveFavs() {
    localStorage.setItem('jp_favs', JSON.stringify(state.favorites));
  }

  function favKey(item) {
    return `${item.jp}||${item.kana || ''}`;
  }

  function isFav(item) {
    const key = favKey(item);
    return state.favorites.some(f => favKey(f) === key);
  }

  function toggleFav(item) {
    const key = favKey(item);
    const idx = state.favorites.findIndex(f => favKey(f) === key);
    if (idx >= 0) {
      state.favorites.splice(idx, 1);
    } else {
      state.favorites.unshift({
        jp: item.jp,
        kana: item.kana || '',
        tone: item.tone || '',
        pos: item.pos || '',
        tag: item.tag || '',
        cn: item.cn || '',
        tts: item.tts || item.kana || item.jp,
        lessonTitle: item.lessonTitle || ''
      });
    }
    saveFavs();
    renderNav();
  }

  // Audio playback with pre-generated MP3/M4A + iOS SpeechSynthesis fallback
  function clearPlayingHighlight() {
    if (state.playingEl) {
      state.playingEl.classList.remove('playing');
      state.playingEl = null;
    }
  }

  function stopPlayback() {
    playToken += 1;
    clearTimeout(state.queueTimer);
    state.queue = [];
    state.queueIdx = -1;
    if (activeSource) {
      try {
        activeSource.onended = null;
        activeSource.stop();
      } catch (_) {}
      activeSource = null;
    }
    audioEl.pause();
    audioEl.currentTime = 0;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    clearPlayingHighlight();
    $playerBar.classList.add('hidden');
  }

  function speakSingle(ttsText, el, onDone) {
    const token = ++playToken;
    if (activeSource) {
      try {
        activeSource.onended = null;
        activeSource.stop();
      } catch (_) {}
      activeSource = null;
    }
    audioEl.pause();
    clearPlayingHighlight();
    if (el) {
      el.classList.add('playing');
      state.playingEl = el;
    }

    const mappedSrc = audioMap[ttsText];
    if (mappedSrc) {
      const ctx = ensureAudioCtx();
      if (ctx) {
        loadAudioBuffer(mappedSrc)
          .then(buffer => {
            if (token !== playToken) return;
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.playbackRate.value = state.rate;
            source.connect(ctx.destination);
            activeSource = source;
            source.onended = () => {
              if (activeSource === source) activeSource = null;
              if (token !== playToken) return;
              if (state.playingEl === el) clearPlayingHighlight();
              if (onDone) onDone();
            };
            source.start(0);
          })
          .catch(() => {
            if (token !== playToken) return;
            playViaHtmlAudio(mappedSrc, ttsText, el, token, onDone);
          });
        return;
      }
      playViaHtmlAudio(mappedSrc, ttsText, el, token, onDone);
      return;
    }

    fallbackSpeech(ttsText, el, onDone);
  }

  function playViaHtmlAudio(mappedSrc, ttsText, el, token, onDone) {
    audioEl.onended = () => {
      if (token !== playToken) return;
      if (state.playingEl === el) clearPlayingHighlight();
      if (onDone) onDone();
    };
    audioEl.onerror = () => {
      if (token !== playToken) return;
      fallbackSpeech(ttsText, el, onDone);
    };
    audioEl.src = mappedSrc;
    audioEl.playbackRate = state.rate;
    const playPromise = audioEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        if (token === playToken) fallbackSpeech(ttsText, el, onDone);
      });
    }
  }

  function fallbackSpeech(ttsText, el, onDone) {
    if (!('speechSynthesis' in window)) {
      if (state.playingEl === el) clearPlayingHighlight();
      if (onDone) onDone();
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(ttsText);
    utter.lang = 'ja-JP';
    utter.rate = state.rate;
    const voices = window.speechSynthesis.getVoices();
    const jpVoice = voices.find(v => v.lang && v.lang.toLowerCase().startsWith('ja'));
    if (jpVoice) utter.voice = jpVoice;
    utter.onend = () => {
      if (state.playingEl === el) clearPlayingHighlight();
      if (onDone) onDone();
    };
    utter.onerror = () => {
      if (state.playingEl === el) clearPlayingHighlight();
      if (onDone) onDone();
    };
    window.speechSynthesis.speak(utter);
  }

  function playQueue(items) {
    stopPlayback();
    if (!items || !items.length) return;
    state.queue = items;
    state.queueIdx = 0;
    const isLessonView = state.view.startsWith('l');
    $playerBar.classList.toggle('no-tabs', !isLessonView);
    $playerBar.classList.remove('hidden');
    playNextInQueue();
  }

  function playNextInQueue() {
    if (state.queueIdx < 0 || state.queueIdx >= state.queue.length) {
      stopPlayback();
      return;
    }
    const current = state.queue[state.queueIdx];
    $playerNowText.textContent = current.label || current.tts;
    $playerProgress.textContent = `${state.queueIdx + 1}/${state.queue.length}`;
    if (current.el) {
      current.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    speakSingle(current.tts, current.el, () => {
      if (state.queueIdx < 0) return;
      state.queueIdx += 1;
      state.queueTimer = setTimeout(playNextInQueue, 450);
    });
  }

  // Render Top Lesson Switcher (interleaving every 4-lesson Unit Summary!)
  function renderNav() {
    const unitByAfter = new Map(units.map(u => [u.afterLesson, u]));
    const chips = lessons.map(l => {
      let html = `
        <button class="lesson-chip ${state.view === l.id ? 'active' : ''}" data-view="${l.id}">
          ${esc(l.title)}
        </button>
      `;
      const u = unitByAfter.get(l.num);
      if (u) {
        html += `
          <button class="lesson-chip unit ${state.view === u.id ? 'active' : ''}" data-view="${u.id}">
            📖 ${esc(u.chipLabel)}
          </button>
        `;
      }
      return html;
    }).join('');

    const favCount = state.favorites.length;
    $nav.innerHTML = `
      <button class="lesson-chip special ${state.view === 'categories' ? 'active' : ''}" data-view="categories">📚 分类词汇</button>
      ${chips}
      <button class="lesson-chip special ${state.view === 'kosoado' ? 'active' : ''}" data-view="kosoado">こそあど</button>
      <button class="lesson-chip fav ${state.view === 'favorites' ? 'active' : ''}" data-view="favorites">★ 生词本${favCount ? ` (${favCount})` : ''}</button>
    `;

    $nav.querySelectorAll('.lesson-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        stopPlayback();
        state.view = btn.dataset.view;
        localStorage.setItem('jp_last_view', state.view);
        renderAll();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
    });

    const activeChip = $nav.querySelector('.lesson-chip.active');
    if (activeChip) {
      activeChip.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }

  function renderTabs() {
    const isLesson = state.view.startsWith('l');
    $bottomTabs.classList.toggle('hidden', !isLesson);
    $bottomTabs.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === state.tab);
    });
  }

  function renderHero(lesson) {
    return `
      <section class="lesson-hero">
        <div class="hero-top">
          <div>
            <span class="hero-badge">${esc(lesson.title)} · 标日初级上</span>
            <h2 class="hero-jp">${esc(lesson.jpTitle)}</h2>
            <p class="hero-cn">${esc(lesson.cnTitle)}</p>
          </div>
          <button class="play-btn" data-tts="${esc(lesson.texts.basic[0]?.tts || lesson.jpTitle)}" aria-label="朗读标题">${PLAY_SVG}</button>
        </div>
        <p class="hero-summary">${esc(lesson.summary)}</p>
      </section>
    `;
  }

  function renderMaskToolbar(playAllLabel) {
    return `
      <div class="toolbar">
        <div class="toolbar-group">
          <button class="tool-btn ${state.hideCn ? 'active' : ''}" data-action="toggleCn">${state.hideCn ? '显示中文' : '隐藏中文'}</button>
          <button class="tool-btn ${state.hideKana ? 'active' : ''}" data-action="toggleKana">${state.hideKana ? '显示假名' : '隐藏假名'}</button>
        </div>
        <button class="tool-btn primary" data-action="playAll">${PLAY_SVG} ${esc(playAllLabel)}</button>
      </div>
    `;
  }

  function renderWordCard(item, lessonTitle) {
    const starred = isFav(item);
    const sameKana = item.jp === item.kana;
    const tts = item.tts || item.kana || item.jp;
    let posCls = 'word-pos';
    if (item.pos) {
      if (item.pos.startsWith('自')) posCls = 'word-pos pos-vi';
      else if (item.pos.startsWith('他')) posCls = 'word-pos pos-vt';
      else if (item.pos === '形1') posCls = 'word-pos pos-adj1';
      else if (item.pos === '形2') posCls = 'word-pos pos-adj2';
      else if (item.pos === '副') posCls = 'word-pos pos-adv';
      else if (item.pos === '连') posCls = 'word-pos pos-conj';
    }
    return `
      <div class="word-card" data-tts="${esc(tts)}" data-label="${esc(item.jp)}">
        <div class="word-main">
          <div class="word-top">
            <span class="word-jp">${esc(item.jp)}</span>
            ${item.tone && item.tone !== '—' ? `<span class="word-tone">${esc(item.tone)}</span>` : ''}
            ${item.pos ? `<span class="${posCls}">${esc(item.pos)}</span>` : ''}
            ${item.tag ? `<span class="word-tag">${esc(item.tag)}</span>` : ''}
          </div>
          ${!sameKana && item.kana ? `<div class="word-kana ${state.hideKana ? 'masked' : ''}">${esc(item.kana)}</div>` : ''}
          <div class="word-cn ${state.hideCn ? 'masked' : ''}">${esc(item.cn)}</div>
        </div>
        <div class="word-actions">
          <button class="star-btn ${starred ? 'starred' : ''}" data-star="1" data-item='${esc(JSON.stringify({ jp: item.jp, kana: item.kana || '', tone: item.tone || '', pos: item.pos || '', tag: item.tag || '', cn: item.cn || '', tts, lessonTitle }))}' aria-label="收藏">★</button>
          <span class="play-btn" aria-hidden="true">${PLAY_SVG}</span>
        </div>
      </div>
    `;
  }

  function renderCategoryItems(items, lessonTitle) {
    const hasPairs = items.some(it => it.pair != null);
    if (!hasPairs) {
      return items.map(it => renderWordCard(it, lessonTitle)).join('');
    }
    const grouped = [];
    const byPair = new Map();
    items.forEach(it => {
      if (it.pair == null) {
        grouped.push({ pair: null, list: [it] });
        return;
      }
      if (!byPair.has(it.pair)) {
        const entry = { pair: it.pair, list: [] };
        byPair.set(it.pair, entry);
        grouped.push(entry);
      }
      byPair.get(it.pair).list.push(it);
    });
    return grouped.map(entry => {
      if (entry.pair == null) return renderWordCard(entry.list[0], lessonTitle);
      const num = String(entry.pair).padStart(2, '0');
      return `
        <div class="verb-pair">
          <div class="verb-pair-head">第 ${num} 组 · 自他对比</div>
          <div class="verb-pair-body">
            ${entry.list.map(it => renderWordCard(it, lessonTitle)).join('')}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderSentenceItem(s) {
    const tts = s.tts || s.kana || s.jp;
    return `
      <div class="sentence-item" data-tts="${esc(tts)}" data-label="${esc(s.jp)}">
        <div class="sentence-body">
          ${s.speaker ? `<div class="speaker-row"><span class="speaker-badge">${esc(s.speaker)}</span></div>` : ''}
          <div class="sentence-jp">${esc(s.jp)}</div>
          ${s.kana && s.kana !== s.jp ? `<div class="sentence-kana ${state.hideKana ? 'masked' : ''}">${esc(s.kana)}</div>` : ''}
          <div class="sentence-cn ${state.hideCn ? 'masked' : ''}">${esc(s.cn)}</div>
        </div>
        <span class="play-btn" aria-hidden="true">${PLAY_SVG}</span>
      </div>
    `;
  }

  function renderLessonGrammar(lesson) {
    const cards = lesson.grammar.map(g => `
      <section class="section-card">
        <h3 class="section-title">${esc(g.title)}</h3>
        <div class="grammar-pattern-row" data-tts="${esc(g.patternTts || g.examples[0]?.tts || '')}" data-label="${esc(g.pattern)}">
          <span class="grammar-pattern">${esc(g.pattern)}</span>
          <span class="play-btn" aria-hidden="true">${PLAY_SVG}</span>
        </div>
        <p class="grammar-desc">${formatBold(g.desc)}</p>
        <div class="example-list">
          ${g.examples.map(renderSentenceItem).join('')}
        </div>
      </section>
    `).join('');

    return renderHero(lesson) + renderMaskToolbar('连读本课例句') + cards;
  }

  function renderLessonInClass(lesson) {
    const groupsHtml = lesson.inClassGroups.map((g, idx) => `
      <section class="section-card">
        <div class="section-head">
          <h3 class="section-title">${esc(g.group)}</h3>
          <button class="tool-btn" data-play-group="inclass-${idx}">${PLAY_SVG} 连读</button>
        </div>
        ${g.note ? `<p class="section-note">${esc(g.note)}</p>` : ''}
        <div class="word-list" data-group-id="inclass-${idx}">
          ${g.items.map(it => renderWordCard(it, lesson.title)).join('')}
        </div>
      </section>
    `).join('');

    return renderHero(lesson) + renderMaskToolbar('连读全部课中词') + groupsHtml;
  }

  function renderLessonVocab(lesson) {
    return `
      ${renderHero(lesson)}
      ${renderMaskToolbar(`连读课后单词 (${lesson.vocab.length})`)}
      <div class="word-list">
        ${lesson.vocab.map(it => renderWordCard(it, lesson.title)).join('')}
      </div>
    `;
  }

  function renderLessonTexts(lesson) {
    const basicHtml = `
      <section class="section-card">
        <div class="section-head">
          <h3 class="section-title">基本课文（4大核心句型）</h3>
          <button class="tool-btn" data-play-group="basic">${PLAY_SVG} 连读</button>
        </div>
        <div class="example-list" data-group-id="basic">
          ${lesson.texts.basic.map(renderSentenceItem).join('')}
        </div>
      </section>
    `;

    const dialogsHtml = lesson.texts.dialogs.map((d, idx) => `
      <section class="section-card">
        <div class="section-head">
          <h3 class="section-title">${esc(d.label)}</h3>
          <button class="tool-btn" data-play-group="dialog-${idx}">${PLAY_SVG} 连读</button>
        </div>
        <div class="example-list" data-group-id="dialog-${idx}">
          ${d.lines.map(renderSentenceItem).join('')}
        </div>
      </section>
    `).join('');

    const appliedHtml = `
      <section class="section-card">
        <div class="section-head">
          <h3 class="section-title">${esc(lesson.texts.appliedTitle)}</h3>
          <button class="tool-btn primary" data-play-group="applied">${PLAY_SVG} 连读整篇</button>
        </div>
        <div class="example-list" data-group-id="applied">
          ${lesson.texts.applied.map(renderSentenceItem).join('')}
        </div>
      </section>
    `;

    return renderHero(lesson) + renderMaskToolbar('连读整课课文') + basicHtml + dialogsHtml + appliedHtml;
  }

  function renderCategories() {
    if (!categories || !categories.sections) return '';
    const sections = categories.sections;
    const totalWords = sections.reduce((sum, s) => sum + s.groups.reduce((gs, g) => gs + g.items.length, 0), 0);
    const activeSections = state.catSection === 'all' ? sections : sections.filter(s => s.id === state.catSection);
    const visibleCount = activeSections.reduce((sum, s) => sum + s.groups.reduce((gs, g) => gs + g.items.length, 0), 0);

    const pillsHtml = `
      <div class="cat-pills">
        <button class="cat-pill ${state.catSection === 'all' ? 'active' : ''}" data-cat-sec="all">全部 (${totalWords})</button>
        ${sections.map(s => {
          const cnt = s.groups.reduce((a, g) => a + g.items.length, 0);
          return `<button class="cat-pill ${state.catSection === s.id ? 'active' : ''}" data-cat-sec="${esc(s.id)}">${esc(s.label)} (${cnt})</button>`;
        }).join('')}
      </div>
    `;

    let gIdx = 0;
    const groupsHtml = activeSections.map(sec =>
      sec.groups.map(g => {
        const gid = `catgrp-${gIdx++}`;
        return `
          <section class="section-card">
            <div class="section-head">
              <h3 class="section-title">${esc(g.group)} (${g.items.length})</h3>
              <button class="tool-btn" data-play-group="${gid}">${PLAY_SVG} 连读</button>
            </div>
            ${g.note ? `<p class="section-note">${esc(g.note)}</p>` : ''}
            <div class="word-list" data-group-id="${gid}">
              ${renderCategoryItems(g.items, `分类·${sec.label}`)}
            </div>
          </section>
        `;
      }).join('')
    ).join('');

    return `
      <section class="lesson-hero">
        <span class="hero-badge">高频归类专题 · 共${totalWords}词</span>
        <h2 class="hero-jp">${esc(categories.title)}</h2>
        <p class="hero-cn">${esc(categories.subtitle)}</p>
      </section>
      ${pillsHtml}
      ${renderMaskToolbar(`连读当前词汇 (${visibleCount})`)}
      ${groupsHtml}
    `;
  }

  function renderKosoado() {
    const seriesHtml = kosoado.series.map(s => `
      <div class="series-card">
        <div class="series-head">
          <span class="series-prefix">${esc(s.prefix)}</span>
          <span class="series-tag">${esc(s.tag)}</span>
        </div>
        <div class="series-desc">${esc(s.desc)}</div>
      </div>
    `).join('');

    const rowsHtml = kosoado.rows.map(r => `
      <section class="koso-group">
        <h3 class="koso-group-title">${esc(r.category)}</h3>
        <p class="koso-group-tip">${esc(r.tip)}</p>
        <div class="koso-cells">
          ${r.cells.map(c => {
            if (!c.tts) {
              return `<div class="koso-cell empty"><span>—</span></div>`;
            }
            return `
              <div class="koso-cell" data-tts="${esc(c.tts)}" data-label="${esc(c.jp)}">
                <div>
                  <div class="koso-jp">${esc(c.jp)} ${c.tone ? `<span class="word-tone">${esc(c.tone)}</span>` : ''}</div>
                  ${c.kana ? `<div class="koso-kana">${esc(c.kana)}</div>` : ''}
                  <div class="koso-cn">${esc(c.cn)}</div>
                </div>
                <span class="play-btn" aria-hidden="true">${PLAY_SVG}</span>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    `).join('');

    const notesHtml = kosoado.notes.map(n => `
      <section class="section-card">
        <h3 class="section-title">${esc(n.title)}</h3>
        <p class="grammar-desc">${esc(n.desc)}</p>
        ${renderSentenceItem(n.example)}
      </section>
    `).join('');

    return `
      <section class="lesson-hero">
        <span class="hero-badge">高频专题速查</span>
        <h2 class="hero-jp">${esc(kosoado.title)}</h2>
        <p class="hero-cn">${esc(kosoado.subtitle)}</p>
      </section>
      <div class="series-grid">${seriesHtml}</div>
      ${rowsHtml}
      ${notesHtml}
    `;
  }

  function renderFavorites() {
    if (!state.favorites.length) {
      return `
        <div class="empty-state">
          <p><strong>生词本还是空的</strong></p>
          <p>在任意课中词汇或课后单词里点击右侧「★」，就可以把不熟的词和数字音变收进来反复听写复习。</p>
        </div>
      `;
    }
    return `
      <section class="lesson-hero">
        <span class="hero-badge">专属复习本</span>
        <h2 class="hero-jp">我的生词本（${state.favorites.length}词）</h2>
        <p class="hero-cn">点击词条听读音，开启「隐藏中文/假名」自测记忆</p>
      </section>
      ${renderMaskToolbar('连读全部生词')}
      <div class="word-list">
        ${state.favorites.map(it => renderWordCard(it, it.lessonTitle || '')).join('')}
      </div>
    `;
  }

  function bindMainEvents() {
    // Toolbar toggles
    $main.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.action;
        if (act === 'toggleCn') {
          state.hideCn = !state.hideCn;
          renderMain();
        } else if (act === 'toggleKana') {
          state.hideKana = !state.hideKana;
          renderMain();
        } else if (act === 'playAll') {
          const nodes = Array.from($main.querySelectorAll('.word-card[data-tts], .sentence-item[data-tts]'));
          playQueue(nodes.map(el => ({ tts: el.dataset.tts, label: el.dataset.label, el })));
        }
      });
    });

    // Category topic filter pills
    $main.querySelectorAll('[data-cat-sec]').forEach(btn => {
      btn.addEventListener('click', () => {
        stopPlayback();
        state.catSection = btn.dataset.catSec;
        renderMain();
      });
    });

    // Section play-group buttons
    $main.querySelectorAll('[data-play-group]').forEach(btn => {
      btn.addEventListener('click', () => {
        const gid = btn.dataset.playGroup;
        const container = $main.querySelector(`[data-group-id="${gid}"]`);
        if (!container) return;
        const nodes = Array.from(container.querySelectorAll('[data-tts]'));
        playQueue(nodes.map(el => ({ tts: el.dataset.tts, label: el.dataset.label, el })));
      });
    });

    // Individual audio taps
    $main.querySelectorAll('[data-tts]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('[data-star]')) return;
        stopPlayback();
        if (state.hideCn || state.hideKana) {
          el.classList.toggle('revealed');
        }
        speakSingle(el.dataset.tts, el);
      });
    });

    // Star / bookmark
    $main.querySelectorAll('[data-star]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const item = JSON.parse(btn.dataset.item);
        toggleFav(item);
        if (state.view === 'favorites') {
          renderMain();
        } else {
          btn.classList.toggle('starred', isFav(item));
        }
      });
    });
  }

  function renderUnitSummary(unit) {
    const articleHtml = `
      <section class="section-card">
        <div class="section-head">
          <h3 class="section-title">${esc(unit.articleTitle)}</h3>
          <button class="tool-btn primary" data-play-group="unit-article">${PLAY_SVG} 整篇连读</button>
        </div>
        <div class="unit-article" data-group-id="unit-article">
          ${unit.article.map(renderSentenceItem).join('')}
        </div>
      </section>
    `;

    const grammarHtml = `
      <section class="section-card">
        <div class="section-head">
          <h3 class="section-title">本单元核心语法总复盘</h3>
          <button class="tool-btn" data-play-group="unit-grammar">${PLAY_SVG} 连读例句</button>
        </div>
        <div class="example-list" data-group-id="unit-grammar">
          ${unit.grammarSummary.map(g => `
            <div style="margin-bottom: 10px;">
              <div style="font-size:13.5px;font-weight:700;color:var(--ink);margin-bottom:4px;">${esc(g.lesson)}</div>
              <div class="grammar-pattern" style="font-size:13px;margin-bottom:4px;">${esc(g.pattern)}</div>
              <div class="grammar-desc" style="margin:0 0 6px;">${formatBold(g.desc)}</div>
              ${renderSentenceItem(g.example)}
            </div>
          `).join('')}
        </div>
      </section>
    `;

    const pitfallsHtml = `
      <section class="section-card">
        <h3 class="section-title" style="margin-bottom:10px;">本单元高频易错与音变清单</h3>
        ${unit.pitfalls.map(p => `
          <div class="pitfall-card" data-tts="${esc(p.tts)}" data-label="${esc(p.title)}">
            <div>
              <div class="pitfall-title">${esc(p.title)}</div>
              <div class="pitfall-desc">${esc(p.desc)}</div>
            </div>
            <span class="play-btn" aria-hidden="true">${PLAY_SVG}</span>
          </div>
        `).join('')}
      </section>
    `;

    const sceneHtml = unit.sceneDialog && unit.sceneDialog.lines && unit.sceneDialog.lines.length ? `
      <section class="section-card">
        <div class="section-head">
          <h3 class="section-title">${esc(unit.sceneDialog.title || '实用场景对话')}</h3>
          <button class="tool-btn" data-play-group="unit-scene">${PLAY_SVG} 连读对话</button>
        </div>
        <div class="unit-article" data-group-id="unit-scene">
          ${unit.sceneDialog.lines.map(renderSentenceItem).join('')}
        </div>
      </section>
    ` : '';

    const wordSpringHtml = unit.wordSpring && unit.wordSpring.items && unit.wordSpring.items.length ? `
      <section class="section-card">
        <div class="section-head">
          <h3 class="section-title">${esc(unit.wordSpring.title || '词语之泉')} (${unit.wordSpring.items.length}词)</h3>
          <button class="tool-btn" data-play-group="unit-spring">${PLAY_SVG} 连读词表</button>
        </div>
        <div class="word-list" data-group-id="unit-spring">
          ${unit.wordSpring.items.map(it => renderWordCard(it, `${unit.chipLabel}·词语之泉`)).join('')}
        </div>
      </section>
    ` : '';

    return `
      <section class="lesson-hero">
        <span class="hero-badge">${esc(unit.badge)}</span>
        <h2 class="hero-jp">${esc(unit.title)}</h2>
        <p class="hero-cn">${esc(unit.subtitle)}</p>
      </section>
      ${renderMaskToolbar('连读全部短文与例句')}
      ${articleHtml}
      ${sceneHtml}
      ${wordSpringHtml}
      ${grammarHtml}
      ${pitfallsHtml}
    `;
  }

  function renderMain() {
    if (state.view === 'categories') {
      $main.innerHTML = renderCategories();
    } else if (state.view === 'kosoado') {
      $main.innerHTML = renderKosoado();
    } else if (state.view === 'favorites') {
      $main.innerHTML = renderFavorites();
    } else if (state.view.startsWith('u')) {
      const unit = units.find(u => u.id === state.view) || units[0];
      $main.innerHTML = renderUnitSummary(unit);
    } else {
      const lesson = lessons.find(l => l.id === state.view) || lessons[0];
      if (state.tab === 'grammar') $main.innerHTML = renderLessonGrammar(lesson);
      else if (state.tab === 'inClass') $main.innerHTML = renderLessonInClass(lesson);
      else if (state.tab === 'vocab') $main.innerHTML = renderLessonVocab(lesson);
      else $main.innerHTML = renderLessonTexts(lesson);
    }
    bindMainEvents();
    preloadVisibleAudio();
  }

  function renderAll() {
    renderNav();
    renderTabs();
    renderMain();
  }

  // Bottom tabs click
  $bottomTabs.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      stopPlayback();
      state.tab = btn.dataset.tab;
      renderTabs();
      renderMain();
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
  });

  // Playback speed toggle
  function updateSpeedUI() {
    $speedBtn.textContent = state.rate < 1 ? '0.75x 慢' : '1.0x';
    $speedBtn.classList.toggle('slow', state.rate < 1);
  }
  updateSpeedUI();
  $speedBtn.addEventListener('click', () => {
    state.rate = state.rate < 1 ? 1.0 : 0.75;
    localStorage.setItem('jp_rate', String(state.rate));
    audioEl.playbackRate = state.rate;
    updateSpeedUI();
  });

  $playerStopBtn.addEventListener('click', stopPlayback);

  // Global Search
  function buildSearchIndex() {
    const list = [];
    lessons.forEach(l => {
      l.inClassGroups.forEach(g => {
        g.items.forEach(it => list.push({ type: `${l.title}·课中词`, jp: it.jp, kana: it.kana || '', cn: it.cn, tts: it.tts || it.kana || it.jp }));
      });
      l.vocab.forEach(it => list.push({ type: `${l.title}·课后词`, jp: it.jp, kana: it.kana || '', cn: it.cn, tts: it.tts || it.kana || it.jp }));
      l.grammar.forEach(g => {
        g.examples.forEach(ex => list.push({ type: `${l.title}·语法例句`, jp: ex.jp, kana: ex.kana || '', cn: ex.cn, tts: ex.tts || ex.kana || ex.jp }));
      });
      l.texts.applied.forEach(line => list.push({ type: `${l.title}·应用课文`, jp: line.jp, kana: line.kana || '', cn: line.cn, tts: line.tts || line.kana || line.jp }));
    });
    units.forEach(u => {
      u.article.forEach(line => list.push({ type: `${u.chipLabel}·阅读文`, jp: line.jp, kana: line.kana || '', cn: line.cn, tts: line.tts || line.kana || line.jp }));
      if (u.sceneDialog && u.sceneDialog.lines) {
        u.sceneDialog.lines.forEach(line => list.push({ type: `${u.chipLabel}·场景对话`, jp: line.jp, kana: line.kana || '', cn: line.cn, tts: line.tts || line.kana || line.jp }));
      }
      if (u.wordSpring && u.wordSpring.items) {
        u.wordSpring.items.forEach(it => list.push({ type: `${u.chipLabel}·词语之泉`, jp: it.jp, kana: it.kana || '', cn: it.cn, tts: it.tts || it.kana || it.jp }));
      }
    });
    if (categories && categories.sections) {
      categories.sections.forEach(sec => {
        sec.groups.forEach(g => {
          g.items.forEach(it => list.push({ type: `分类·${sec.label}`, jp: it.jp, kana: it.kana || '', cn: it.cn, tts: it.tts || it.kana || it.jp }));
        });
      });
    }
    return list;
  }

  const searchIndex = buildSearchIndex();

  function renderSearch(q) {
    const query = q.trim().toLowerCase();
    if (!query) {
      $searchResults.innerHTML = '<div class="empty-state">输入汉字、假名或中文关键词<br>例如：3階、よじ、いっぷん、いくら、起床</div>';
      return;
    }
    const matches = searchIndex.filter(it =>
      it.jp.toLowerCase().includes(query) ||
      it.kana.toLowerCase().includes(query) ||
      it.cn.toLowerCase().includes(query) ||
      it.type.toLowerCase().includes(query)
    ).slice(0, 40);

    if (!matches.length) {
      $searchResults.innerHTML = '<div class="empty-state">没有找到相关词条</div>';
      return;
    }

    $searchResults.innerHTML = `<div class="example-list">${matches.map(m => `
      <div class="sentence-item" data-tts="${esc(m.tts)}">
        <div class="sentence-body">
          <div class="speaker-row"><span class="speaker-badge">${esc(m.type)}</span></div>
          <div class="sentence-jp">${esc(m.jp)}</div>
          ${m.kana && m.kana !== m.jp ? `<div class="sentence-kana">${esc(m.kana)}</div>` : ''}
          <div class="sentence-cn">${esc(m.cn)}</div>
        </div>
        <span class="play-btn" aria-hidden="true">${PLAY_SVG}</span>
      </div>
    `).join('')}</div>`;

    $searchResults.querySelectorAll('[data-tts]').forEach(el => {
      el.addEventListener('click', () => {
        stopPlayback();
        speakSingle(el.dataset.tts, el);
      });
    });
  }

  document.getElementById('searchOpenBtn').addEventListener('click', () => {
    $searchModal.classList.remove('hidden');
    renderSearch($searchInput.value);
    setTimeout(() => $searchInput.focus(), 60);
  });

  document.getElementById('searchCloseBtn').addEventListener('click', () => {
    $searchModal.classList.add('hidden');
  });

  $searchInput.addEventListener('input', () => renderSearch($searchInput.value));

  // Full 24-lesson Catalog Modal
  const $catalogModal = document.getElementById('catalogModal');
  const $catalogBody = document.getElementById('catalogBody');

  function renderCatalog() {
    const unitByAfter = new Map(units.map(u => [u.afterLesson, u]));
    let html = '';
    for (let uIdx = 0; uIdx < lessons.length; uIdx += 4) {
      const slice = lessons.slice(uIdx, uIdx + 4);
      const unitNum = Math.floor(uIdx / 4) + 1;
      const lastLessonNum = slice[slice.length - 1].num;
      const unitObj = unitByAfter.get(lastLessonNum);
      html += `
        <div class="cat-unit-block">
          <div class="cat-unit-head">第 ${unitNum} 单元（第${slice[0].num}～${lastLessonNum}课）</div>
          <div class="cat-grid">
            ${slice.map(l => `
              <button class="cat-item ${state.view === l.id ? 'active' : ''}" data-jump="${l.id}">
                <div class="cat-num">${esc(l.title)}</div>
                <div class="cat-title">${esc(l.cnTitle)}</div>
              </button>
            `).join('')}
          </div>
          ${unitObj ? `
            <button class="cat-unit-btn ${state.view === unitObj.id ? 'active' : ''}" data-jump="${unitObj.id}">
              📖 ${esc(unitObj.title)}
            </button>
          ` : ''}
        </div>
      `;
    }
    html += `
      <div class="cat-unit-block">
        <div class="cat-unit-head">专题与收藏</div>
        <div class="cat-grid">
          <button class="cat-item ${state.view === 'categories' ? 'active' : ''}" data-jump="categories">
            <div class="cat-num">📚 归类速记</div>
            <div class="cat-title">名・形・动・副・连・自他等</div>
          </button>
          <button class="cat-item ${state.view === 'kosoado' ? 'active' : ''}" data-jump="kosoado">
            <div class="cat-num">专题速查</div>
            <div class="cat-title">こそあど指示词全解</div>
          </button>
          <button class="cat-item ${state.view === 'favorites' ? 'active' : ''}" data-jump="favorites">
            <div class="cat-num">★ 复习本</div>
            <div class="cat-title">我的生词本 (${state.favorites.length})</div>
          </button>
        </div>
      </div>
    `;
    $catalogBody.innerHTML = html;
    $catalogBody.querySelectorAll('[data-jump]').forEach(btn => {
      btn.addEventListener('click', () => {
        stopPlayback();
        state.view = btn.dataset.jump;
        localStorage.setItem('jp_last_view', state.view);
        $catalogModal.classList.add('hidden');
        renderAll();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
    });
  }

  document.getElementById('catalogOpenBtn').addEventListener('click', () => {
    renderCatalog();
    $catalogModal.classList.remove('hidden');
  });

  document.getElementById('catalogCloseBtn').addEventListener('click', () => {
    $catalogModal.classList.add('hidden');
  });

  $catalogModal.addEventListener('click', e => {
    if (e.target === $catalogModal) $catalogModal.classList.add('hidden');
  });

  // Audio count status indicator
  const audioCount = Object.keys(audioMap).length;
  if (audioCount > 0) {
    $audioStatusText.textContent = `1～${lessons.length}课 · ${audioCount}条语音 (VOICEVOX:No.7)`;
  }

  // Register Service Worker for offline iPhone PWA support + auto-reload on new deployment
  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) {
        reloaded = true;
        window.location.reload();
      }
    });
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(reg => reg.update().catch(() => {}))
      .catch(() => {});
  }

  renderAll();
})();
