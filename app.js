(() => {
  'use strict';

  const STORAGE_KEYS = {
    customLessons: 'sh_custom_lessons_v1',
    userVocab: 'sh_user_vocab_v1',
    lessonNotes: 'sh_lesson_notes_v1',
    theme: 'sh_theme_v1',
    accent: 'sh_accent_v1',
    lastLessonId: 'sh_last_lesson_v1'
  };

  const STOPWORDS = new Set([
    'a','an','the','and','or','but','if','then','else','when','while','where','which','that','this','these','those',
    'is','am','are','was','were','be','been','being','have','has','had','do','does','did','will','would','shall','should',
    'can','could','may','might','must','to','of','in','on','at','for','with','from','by','about','into','through','over',
    'after','before','between','under','again','further','once','here','there','all','any','both','each','few','more',
    'most','other','some','such','no','nor','not','only','own','same','so','than','too','very','just','now','also','very',
    'it','its','he','him','his','she','her','they','them','their','we','us','our','you','your','i','me','my','as','up','out'
  ]);

  let customLessons = loadJSON(STORAGE_KEYS.customLessons, []);
  let userVocab = loadJSON(STORAGE_KEYS.userVocab, {});
  let lessonNotes = loadJSON(STORAGE_KEYS.lessonNotes, {});
  let currentAccent = localStorage.getItem(STORAGE_KEYS.accent) || 'en-GB';
  let currentLessonId = localStorage.getItem(STORAGE_KEYS.lastLessonId) || 'vietnam-boom-5-years';
  let currentLevel = 0;
  let editingLessonId = null;

  // YouTube Player State
  let ytApiReady = false;
  let ytPlayer = null;
  let ytPendingVideoId = null;
  let ytSyncTimer = null;
  let activeLineIdx = -1;
  let loopLineIdx = -1;
  let lastTooltipData = { term: '', meaning: '' };

  const synth = window.speechSynthesis;
  const audioEl = document.getElementById('main-audio');

  // --- Helpers ---
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, val) {
    localStorage.setItem(key, JSON.stringify(val));
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getAllLessons() {
    return [...customLessons, ...(window.DEFAULT_LESSONS || [])];
  }

  function getLessonById(id) {
    return getAllLessons().find(l => l.id === id) || (window.DEFAULT_LESSONS || [])[0];
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('opacity-0', 'translate-y-3', 'pointer-events-none');
    el.classList.add('opacity-100', 'translate-y-0');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('opacity-0', 'translate-y-3', 'pointer-events-none');
      el.classList.remove('opacity-100', 'translate-y-0');
    }, 2600);
  }

  function formatTime(sec) {
    if (sec === null || sec === undefined || Number.isNaN(sec)) return '';
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function parseTimeStr(str) {
    const cleaned = str.trim().replace(',', '.');
    const parts = cleaned.split(':').map(Number);
    if (parts.some(Number.isNaN)) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return null;
  }

  function extractYouTubeId(input) {
    const s = (input || '').trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
    const patterns = [
      /[?&]v=([a-zA-Z0-9_-]{11})/,
      /youtu\.be\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/live\/([a-zA-Z0-9_-]{11})/
    ];
    for (const p of patterns) {
      const m = s.match(p);
      if (m) return m[1];
    }
    return null;
  }

  // --- Transcript Parser (SRT / VTT / YouTube Show Transcript / Plain Text) ---
  function parseTranscript(raw) {
    const text = (raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!text) return [];

    // 1. Detect SRT or WebVTT timestamp ranges
    if (/-->/.test(text)) {
      const cleaned = text.replace(/^WEBVTT.*$/im, '');
      const blocks = cleaned.split(/\n\s*\n/);
      const items = [];
      for (const block of blocks) {
        const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
        const tsIdx = lines.findIndex(l => l.includes('-->'));
        if (tsIdx === -1) continue;
        const startStr = lines[tsIdx].split('-->')[0].trim().split(' ')[0];
        const sec = parseTimeStr(startStr);
        const content = lines
          .slice(tsIdx + 1)
          .join(' ')
          .replace(/<[^>]+>/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (content && (items.length === 0 || items[items.length - 1].text !== content)) {
          items.push({ time: sec, text: content });
        }
      }
      if (items.length > 0) return items;
    }

    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

    // 2. Detect YouTube alternating lines: "0:12" followed by "Hello world"
    const tsOnlyRe = /^\[?\(?\d{1,2}:\d{2}(?::\d{2})?\)?\]?$/;
    const inlineTsRe = /^\[?\(?(\d{1,2}:\d{2}(?::\d{2})?)\)?\]?\s+(.+)$/;

    let tsCount = 0;
    for (const l of lines) {
      if (tsOnlyRe.test(l) || inlineTsRe.test(l)) tsCount++;
    }

    if (tsCount >= 1) {
      const items = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (tsOnlyRe.test(line)) {
          const sec = parseTimeStr(line.replace(/[\[\]()]/g, ''));
          const buf = [];
          while (i + 1 < lines.length && !tsOnlyRe.test(lines[i + 1]) && !inlineTsRe.test(lines[i + 1])) {
            buf.push(lines[++i]);
          }
          if (buf.length > 0) items.push({ time: sec, text: buf.join(' ') });
        } else {
          const m = line.match(inlineTsRe);
          if (m) {
            items.push({ time: parseTimeStr(m[1]), text: m[2].trim() });
          } else if (items.length > 0) {
            items[items.length - 1].text += ' ' + line;
          } else {
            items.push({ time: null, text: line });
          }
        }
      }
      if (items.length > 0) return items;
    }

    // 3. Plain text fallback (paragraphs / sentences)
    return text
      .split(/\n+/)
      .map(p => p.trim())
      .filter(Boolean)
      .map(p => ({ time: null, text: p }));
  }

  // Deterministic hash so blur levels stay consistent for every word
  function hashWord(seed) {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % 100;
  }

  function renderMaskedLine(text, lineIdx) {
    const tokens = text.split(/(\s+)/);
    let wordPos = 0;
    return tokens.map(tok => {
      if (/^\s+$/.test(tok)) return tok;
      const core = tok.replace(/^[^a-zA-Z0-9']+|[^a-zA-Z0-9']+$/g, '');
      if (!core) return escapeHtml(tok);

      const lower = core.toLowerCase();
      const isStop = STOPWORDS.has(lower);
      const bucket = hashWord(`${lineIdx}:${wordPos}:${lower}`);
      wordPos++;

      let cls = '';
      if (!isStop && (core.length >= 6 || (core.length >= 5 && bucket < 55))) {
        cls = 'blank-1 vocab';
      } else if ((!isStop && bucket < 65) || (isStop && bucket < 25)) {
        cls = 'blank-2';
      } else if (bucket < 80) {
        cls = 'blank-3';
      }

      if (!cls) return escapeHtml(tok);
      return `<span class="${cls}">${escapeHtml(tok)}</span>`;
    }).join('');
  }

  // --- Theme & Accent ---
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = saved ? saved === 'dark' : prefersDark;
    document.documentElement.classList.toggle('dark', isDark);
    document.getElementById('theme-btn').textContent = isDark ? '☀️' : '🌙';
    document.getElementById('voice-accent').value = currentAccent;
  }

  window.toggleTheme = function () {
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem(STORAGE_KEYS.theme, isDark ? 'dark' : 'light');
    document.getElementById('theme-btn').textContent = isDark ? '☀️' : '🌙';
  };

  window.saveAccent = function (val) {
    currentAccent = val;
    localStorage.setItem(STORAGE_KEYS.accent, val);
    showToast(`Đã đổi giọng phát âm sang ${val === 'en-GB' ? 'Anh (UK)' : 'Mỹ (US)'}`);
  };

  window.toggleSidebar = function (force) {
    const sb = document.getElementById('sidebar');
    const bd = document.getElementById('sidebar-backdrop');
    const open = force !== undefined ? force : sb.classList.contains('-translate-x-full');
    sb.classList.toggle('-translate-x-full', !open);
    bd.classList.toggle('hidden', !open);
  };

  // --- Sidebar Rendering ---
  window.renderSidebar = function () {
    const q = (document.getElementById('search-input').value || '').toLowerCase().trim();
    const customBox = document.getElementById('custom-lessons-list');
    const builtinBox = document.getElementById('builtin-lessons-list');

    const match = l =>
      !q ||
      l.title.toLowerCase().includes(q) ||
      (l.category || '').toLowerCase().includes(q) ||
      (l.subtitle || '').toLowerCase().includes(q);

    const makeItem = (l) => {
      const active = l.id === currentLessonId;
      const icon = l.mediaType === 'youtube' ? '▶️' : '🎧';
      return `
        <button onclick="selectLesson('${escapeHtml(l.id)}')"
          class="w-full text-left px-3 py-2.5 rounded-xl transition-all flex items-start gap-2.5 ${
            active
              ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/20'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
          }">
          <span class="text-sm mt-0.5 flex-none">${icon}</span>
          <div class="min-w-0 flex-1">
            <p class="text-xs font-semibold truncate">${escapeHtml(l.title)}</p>
            <p class="text-[10px] truncate mt-0.5 ${active ? 'text-indigo-100' : 'text-slate-400 dark:text-slate-500'}">${escapeHtml(l.category || (l.mediaType === 'youtube' ? 'YouTube' : 'Audio'))}</p>
          </div>
        </button>
      `;
    };

    const filteredCustom = customLessons.filter(match);
    customBox.innerHTML = filteredCustom.length
      ? filteredCustom.map(makeItem).join('')
      : `<p class="px-3 py-2 text-[11px] text-slate-400 dark:text-slate-500 italic">Chưa có video nào. Bấm "+ Thêm Video YouTube bất kỳ" ở trên!</p>`;

    const filteredBuiltin = (window.DEFAULT_LESSONS || []).filter(match);
    builtinBox.innerHTML = filteredBuiltin.length
      ? filteredBuiltin.map(makeItem).join('')
      : `<p class="px-3 py-2 text-[11px] text-slate-400 italic">Không tìm thấy bài phù hợp.</p>`;
  };

  // --- YouTube IFrame API ---
  window.onYouTubeIframeAPIReady = function () {
    ytApiReady = true;
    if (ytPendingVideoId) {
      mountYouTubePlayer(ytPendingVideoId);
      ytPendingVideoId = null;
    }
  };

  function mountYouTubePlayer(videoId) {
    if (!ytApiReady || !window.YT || !window.YT.Player) {
      ytPendingVideoId = videoId;
      return;
    }
    if (ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
      ytPlayer.cueVideoById(videoId);
      updateYtRateUI(1);
      startYtSync();
      return;
    }
    ytPlayer = new YT.Player('yt-player-mount', {
      videoId,
      playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
      events: {
        onReady: () => startYtSync(),
        onStateChange: () => startYtSync()
      }
    });
  }

  function startYtSync() {
    clearInterval(ytSyncTimer);
    ytSyncTimer = setInterval(() => {
      const lesson = getLessonById(currentLessonId);
      if (!lesson || lesson.mediaType !== 'youtube' || !ytPlayer || typeof ytPlayer.getCurrentTime !== 'function') return;
      const t = ytPlayer.getCurrentTime();
      const lines = lesson.lines || [];
      if (!lines.length) return;

      // Handle single-line shadowing loop
      if (loopLineIdx >= 0 && lines[loopLineIdx] && lines[loopLineIdx].time !== null) {
        const start = lines[loopLineIdx].time;
        const end = (lines[loopLineIdx + 1] && lines[loopLineIdx + 1].time !== null)
          ? lines[loopLineIdx + 1].time
          : start + 6;
        if (t >= end - 0.15) {
          ytPlayer.seekTo(start, true);
          return;
        }
      }

      // Highlight current line
      let idx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].time !== null && t >= lines[i].time - 0.1) idx = i;
      }
      if (idx !== activeLineIdx) {
        activeLineIdx = idx;
        document.querySelectorAll('.transcript-line').forEach(el => {
          const i = Number(el.dataset.idx);
          el.classList.toggle('active-line', i === activeLineIdx);
        });
        const activeEl = document.querySelector(`.transcript-line[data-idx="${activeLineIdx}"]`);
        if (activeEl) {
          activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }, 250);
  }

  function updateYtRateUI(rate) {
    document.querySelectorAll('.yt-rate-btn').forEach(btn => {
      const match = Number(btn.dataset.rate) === Number(rate);
      btn.className = match
        ? 'yt-rate-btn px-2 py-1 text-xs rounded-md border border-indigo-500 bg-indigo-50 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-bold'
        : 'yt-rate-btn px-2 py-1 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900';
    });
  }

  // --- Controls ---
  window.setPlaybackRate = function (rate) {
    const lesson = getLessonById(currentLessonId);
    if (lesson.mediaType === 'youtube') {
      if (ytPlayer && typeof ytPlayer.setPlaybackRate === 'function') {
        ytPlayer.setPlaybackRate(Number(rate));
      }
      updateYtRateUI(rate);
    } else {
      audioEl.playbackRate = Number(rate);
      document.getElementById('audio-speed-control').value = rate;
      document.getElementById('audio-speed-display').textContent = Number(rate).toFixed(2) + 'x';
    }
  };

  window.seekRelative = function (delta) {
    const lesson = getLessonById(currentLessonId);
    if (lesson.mediaType === 'youtube') {
      if (ytPlayer && typeof ytPlayer.getCurrentTime === 'function') {
        ytPlayer.seekTo(Math.max(0, ytPlayer.getCurrentTime() + delta), true);
      }
    } else {
      audioEl.currentTime = Math.max(0, audioEl.currentTime + delta);
    }
  };

  window.togglePlayPause = function () {
    const lesson = getLessonById(currentLessonId);
    if (lesson.mediaType === 'youtube') {
      if (!ytPlayer || typeof ytPlayer.getPlayerState !== 'function') return;
      const state = ytPlayer.getPlayerState();
      if (state === 1) ytPlayer.pauseVideo();
      else ytPlayer.playVideo();
    } else {
      if (audioEl.paused) audioEl.play();
      else audioEl.pause();
    }
  };

  window.jumpToLine = function (idx) {
    const lesson = getLessonById(currentLessonId);
    if (!lesson.lines || !lesson.lines[idx] || lesson.lines[idx].time === null) return;
    if (ytPlayer && typeof ytPlayer.seekTo === 'function') {
      ytPlayer.seekTo(lesson.lines[idx].time, true);
      ytPlayer.playVideo();
    }
  };

  window.toggleLoopLine = function (idx) {
    if (loopLineIdx === idx) {
      clearLoop();
      return;
    }
    loopLineIdx = idx;
    document.getElementById('ab-loop-btn').classList.remove('hidden');
    document.querySelectorAll('.transcript-line').forEach(el => {
      el.classList.toggle('loop-line', Number(el.dataset.idx) === loopLineIdx);
    });
    jumpToLine(idx);
    showToast('🔁 Đang lặp lại đúng câu này — bấm "Tắt" để dừng lặp');
  };

  window.clearLoop = function () {
    loopLineIdx = -1;
    document.getElementById('ab-loop-btn').classList.add('hidden');
    document.querySelectorAll('.transcript-line').forEach(el => el.classList.remove('loop-line'));
  };

  // --- Render Active Lesson ---
  window.selectLesson = function (id) {
    currentLessonId = id;
    localStorage.setItem(STORAGE_KEYS.lastLessonId, id);
    clearLoop();
    activeLineIdx = -1;

    const lesson = getLessonById(id);
    if (!lesson) return;

    document.getElementById('lesson-category').textContent = lesson.category || 'English Study';
    document.getElementById('lesson-accent').textContent = lesson.accentLabel ? `• ${lesson.accentLabel}` : '';
    document.getElementById('lesson-title').textContent = lesson.title;
    document.getElementById('lesson-subtitle').textContent = lesson.subtitle || (lesson.mediaType === 'youtube' ? 'YouTube Shadowing Lesson' : '');

    // Action buttons
    const srcLink = document.getElementById('source-yt-link');
    const ytHref = lesson.sourceUrl || (lesson.videoId ? `https://www.youtube.com/watch?v=${lesson.videoId}` : '');
    if (ytHref) {
      srcLink.href = ytHref;
      srcLink.classList.remove('hidden');
    } else {
      srcLink.classList.add('hidden');
    }
    document.getElementById('edit-lesson-btn').classList.toggle('hidden', !!lesson.builtIn);
    document.getElementById('delete-lesson-btn').classList.toggle('hidden', !!lesson.builtIn);

    // Media engine toggle
    const audioBox = document.getElementById('audio-player-box');
    const ytBox = document.getElementById('youtube-player-box');
    if (lesson.mediaType === 'youtube') {
      audioEl.pause();
      audioBox.classList.add('hidden');
      ytBox.classList.remove('hidden');
      mountYouTubePlayer(lesson.videoId);
    } else {
      if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') ytPlayer.pauseVideo();
      ytBox.classList.add('hidden');
      audioBox.classList.remove('hidden');
      audioEl.src = lesson.audioSrc;
      audioEl.playbackRate = Number(document.getElementById('audio-speed-control').value) || 1;
    }

    // Infographic
    const infoPanel = document.getElementById('infographic-panel');
    if (lesson.infographic) {
      document.getElementById('info-title').textContent = lesson.infographic.title;
      document.getElementById('info-caption').textContent = lesson.infographic.caption;
      document.getElementById('info-img').src = lesson.infographic.src;
      infoPanel.classList.remove('hidden');
    } else {
      infoPanel.classList.add('hidden');
    }

    renderTranscript(lesson);
    renderMindmap(lesson);
    renderVocab(lesson);
    setLevel(currentLevel);
    renderSidebar();
    toggleSidebar(false);
  };

  function renderTranscript(lesson) {
    const panel = document.getElementById('transcript-panel');
    if (lesson.builtIn && lesson.htmlContent) {
      panel.innerHTML = lesson.htmlContent;
      bindPeekHandlers(panel);
      return;
    }

    const lines = lesson.lines || [];
    if (!lines.length) {
      panel.innerHTML = `
        <div class="text-center py-10 space-y-3">
          <p class="text-4xl">📝</p>
          <p class="font-bold text-slate-800 dark:text-slate-100">Video này chưa có transcript</p>
          <p class="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">Bấm "✏️ Sửa transcript" ở góc trên để dán phụ đề từ YouTube (nút Show transcript) hoặc tải lên file <code class="font-mono">.srt/.vtt</code>.</p>
          <button onclick="openEditModal()" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold">＋ Dán Transcript ngay</button>
        </div>
      `;
      return;
    }

    panel.innerHTML = lines.map((line, i) => `
      <div class="transcript-line flex items-start gap-3 px-3 py-2 rounded-xl" data-idx="${i}">
        ${line.time !== null ? `
          <div class="flex flex-col items-center gap-1 flex-none pt-0.5">
            <button onclick="jumpToLine(${i})" title="Tua tới ${formatTime(line.time)}"
              class="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-slate-600 dark:text-slate-300 transition-colors">
              ${formatTime(line.time)}
            </button>
            <button onclick="toggleLoopLine(${i})" title="Lặp câu này để Shadowing"
              class="text-[11px] text-slate-400 hover:text-amber-500 transition-colors leading-none">🔁</button>
          </div>
        ` : ''}
        <p class="flex-1 text-base leading-relaxed">${renderMaskedLine(line.text, i)}</p>
      </div>
    `).join('');

    bindPeekHandlers(panel);
  }

  function bindPeekHandlers(container) {
    container.querySelectorAll('.blank-1, .blank-2, .blank-3').forEach(el => {
      el.addEventListener('click', (e) => {
        if (currentLevel === 0) return;
        // Only toggle peek if user isn't dragging to select text
        if (window.getSelection().toString().trim().length > 0) return;
        e.stopPropagation();
        el.classList.toggle('peeked');
      });
    });
  }

  function renderMindmap(lesson) {
    const panel = document.getElementById('mindmap-panel');
    if (lesson.builtIn && lesson.mindmap) {
      panel.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 dark:border-indigo-900/60 pb-3">
          <h3 class="font-bold text-indigo-900 dark:text-indigo-200 text-lg sm:text-xl">🧠 Dàn ý tư duy (Mindmap Outline)</h3>
          <span class="text-xs px-2.5 py-1 rounded-full bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-semibold">${lesson.mindmap.length} ý chính</span>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          ${lesson.mindmap.map(card => `
            <div class="bg-white dark:bg-slate-900/90 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
              <p class="font-bold text-slate-800 dark:text-slate-100 text-sm mb-2">${card.heading}</p>
              <ul class="list-disc pl-5 text-sm text-slate-600 dark:text-slate-300 space-y-1.5">
                ${card.bullets.map(b => `<li>${b}</li>`).join('')}
              </ul>
            </div>
          `).join('')}
        </div>
        ${lesson.mindmapTakeaway ? `
          <div class="bg-indigo-900 text-indigo-100 p-4 rounded-xl text-sm font-medium">
            🎯 <strong>Takeaway:</strong> ${escapeHtml(lesson.mindmapTakeaway)}
          </div>
        ` : ''}
      `;
      return;
    }

    const savedNotes = lessonNotes[lesson.id] ?? lesson.notes ?? '';
    panel.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 dark:border-indigo-900/60 pb-3">
        <div>
          <h3 class="font-bold text-indigo-900 dark:text-indigo-200 text-lg">🧠 Dàn ý Mindmap & Ghi chú nói</h3>
          <p class="text-xs text-slate-500 dark:text-slate-400">Tự lưu ngay khi gõ — dùng để tập nói lại toàn bộ video mà không cần đọc vẹt!</p>
        </div>
        <button onclick="copyAiPrompt()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm">
          ✨ Copy Prompt nhờ AI tóm tắt dàn ý
        </button>
      </div>
      <textarea id="mindmap-notes-editor" rows="10" placeholder="- [Point] Luận điểm chính...&#10;- [Reason 1] Ví dụ / lý do...&#10;- [Vocab] Các cụm từ ăn điểm muốn dùng..."
        class="w-full p-4 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200 dark:border-slate-700 text-sm leading-relaxed outline-none focus:border-indigo-500">${escapeHtml(savedNotes)}</textarea>
      <p class="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium" id="notes-save-status">✓ Mọi thay đổi được tự động lưu vào trình duyệt.</p>
    `;

    const editor = document.getElementById('mindmap-notes-editor');
    editor.addEventListener('input', () => {
      lessonNotes[lesson.id] = editor.value;
      saveJSON(STORAGE_KEYS.lessonNotes, lessonNotes);
      document.getElementById('notes-save-status').textContent = '✓ Đã tự động lưu!';
    });
  }

  window.copyAiPrompt = function () {
    const lesson = getLessonById(currentLessonId);
    const fullText = lesson.plainText || (lesson.lines || []).map(l => l.text).join(' ');
    if (!fullText.trim()) {
      showToast('Chưa có transcript để tạo prompt!');
      return;
    }
    const prompt = `Hãy tóm tắt transcript video "${lesson.title}" thành:
1. Dàn ý thuyết trình (Mindmap Outline) bằng tiếng Việt kèm từ khóa tiếng Anh in đậm để mình tự nói lại (Speaking).
2. 8-10 từ vựng / collocations đắt giá nhất kèm phiên âm IPA, nghĩa tiếng Việt và ngữ cảnh.

Transcript:
${fullText.slice(0, 6000)}`;
    navigator.clipboard.writeText(prompt)
      .then(() => showToast('✓ Đã copy prompt! Dán vào Gemini/ChatGPT để lấy dàn ý nha.'))
      .catch(() => showToast('Không copy được — hãy cấp quyền clipboard.'));
  };

  window.setLevel = function (lvl) {
    currentLevel = lvl;
    const tPanel = document.getElementById('transcript-panel');
    const mPanel = document.getElementById('mindmap-panel');

    document.querySelectorAll('.level-btn').forEach(btn => {
      const id = Number(btn.id.replace('lvl-', ''));
      const active = id === lvl;
      btn.className = active
        ? 'level-btn px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all bg-slate-900 dark:bg-indigo-600 text-white shadow-sm'
        : id === 4
          ? 'level-btn px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 hover:bg-purple-100 sm:ml-auto'
          : 'level-btn px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700';
      if (id === 4 && active) btn.classList.add('sm:ml-auto');
    });

    if (lvl === 4) {
      tPanel.classList.add('hidden');
      mPanel.classList.remove('hidden');
    } else {
      mPanel.classList.add('hidden');
      tPanel.classList.remove('hidden');
      tPanel.classList.remove('blur-level-1', 'blur-level-2', 'blur-level-3');
      tPanel.querySelectorAll('.peeked').forEach(el => el.classList.remove('peeked'));
      if (lvl > 0) tPanel.classList.add(`blur-level-${lvl}`);
    }
  };

  // --- Key Vocabulary Table ---
  function getCombinedVocab(lesson) {
    const base = (lesson.vocab || []).map((v, i) => ({ ...v, builtIn: true, idx: i }));
    const extra = (userVocab[lesson.id] || []).map((v, i) => ({ ...v, builtIn: false, idx: i }));
    return [...extra, ...base];
  }

  function renderVocab(lesson) {
    const items = getCombinedVocab(lesson);
    document.getElementById('vocab-count').textContent = items.length;
    const tbody = document.getElementById('vocab-tbody');

    if (!items.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="py-8 text-center text-xs text-slate-400 dark:text-slate-500">
            Chưa có từ vựng nào cho bài này. Bôi đen bất kỳ từ tiếng Anh nào phía trên để dịch & bấm <strong>"+ Lưu từ"</strong> nhé!
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = items.map(item => `
      <tr class="hover:bg-indigo-50/40 dark:hover:bg-slate-800/60 transition-colors">
        <td class="py-2.5 px-3 font-semibold text-indigo-700 dark:text-indigo-300">
          <div class="flex items-center gap-1.5">
            <span>${escapeHtml(item.term)}</span>
            <button data-word="${escapeHtml(item.term)}" onclick="speakWord(this.dataset.word)" class="text-slate-400 hover:text-indigo-600 p-0.5" title="Nghe phát âm">🔊</button>
            ${!item.builtIn ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 font-bold">Saved</span>` : ''}
          </div>
        </td>
        <td class="py-2.5 px-3 font-mono text-xs text-slate-500 dark:text-slate-400">${escapeHtml(item.ipa || '—')}</td>
        <td class="py-2.5 px-3 text-emerald-700 dark:text-emerald-400 font-medium">${escapeHtml(item.meaning)}</td>
        <td class="py-2.5 px-3 text-xs text-slate-500 dark:text-slate-400 italic hidden md:table-cell">${escapeHtml(item.context || '—')}</td>
        <td class="py-2.5 px-2 text-right">
          ${!item.builtIn ? `<button onclick="removeUserVocab(${item.idx})" class="text-slate-400 hover:text-rose-500 text-xs" title="Xóa từ">✕</button>` : ''}
        </td>
      </tr>
    `).join('');
  }

  window.speakWord = function (word) {
    if (!synth) return;
    if (synth.speaking) synth.cancel();
    const u = new SpeechSynthesisUtterance(word);
    u.lang = currentAccent;
    u.rate = 0.88;
    synth.speak(u);
  };

  window.toggleAddVocabForm = function () {
    document.getElementById('add-vocab-form').classList.toggle('hidden');
  };

  window.submitNewVocab = function (e) {
    e.preventDefault();
    const term = document.getElementById('v-term').value.trim();
    const ipa = document.getElementById('v-ipa').value.trim();
    const meaning = document.getElementById('v-meaning').value.trim();
    const context = document.getElementById('v-context').value.trim();
    if (!term || !meaning) return;
    addVocabEntry(term, ipa, meaning, context);
    e.target.reset();
    e.target.classList.add('hidden');
  };

  function addVocabEntry(term, ipa, meaning, context) {
    if (!userVocab[currentLessonId]) userVocab[currentLessonId] = [];
    const exists = userVocab[currentLessonId].some(v => v.term.toLowerCase() === term.toLowerCase());
    if (exists) {
      showToast('Từ này đã có trong bảng từ vựng rồi!');
      return;
    }
    userVocab[currentLessonId].unshift({ term, ipa, meaning, context });
    saveJSON(STORAGE_KEYS.userVocab, userVocab);
    renderVocab(getLessonById(currentLessonId));
    showToast(`✓ Đã lưu "${term}" vào bảng từ vựng!`);
  }

  window.removeUserVocab = function (idx) {
    if (!userVocab[currentLessonId]) return;
    userVocab[currentLessonId].splice(idx, 1);
    saveJSON(STORAGE_KEYS.userVocab, userVocab);
    renderVocab(getLessonById(currentLessonId));
  };

  // --- Magic Tooltip (Highlight -> Pronounce + Translate + Save Vocab) ---
  const tooltip = document.getElementById('magic-tooltip');
  const tooltipBody = document.getElementById('tooltip-body');

  document.addEventListener('mouseup', (e) => {
    if (tooltip.contains(e.target)) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'button') return;

    const selected = window.getSelection().toString().trim().replace(/\s+/g, ' ');
    if (selected.length < 2 || selected.length > 90) return;

    speakWord(selected);
    lastTooltipData = { term: selected, meaning: '' };

    tooltipBody.innerHTML = `
      <div class="text-[11px] text-slate-400 font-mono mb-1 flex items-center justify-between gap-2">
        <span class="truncate">"${escapeHtml(selected)}"</span>
        <span>🔊</span>
      </div>
      <div class="text-sky-300 text-xs">Đang dịch...</div>
    `;

    const left = Math.min(e.pageX, window.innerWidth - 325);
    tooltip.style.left = Math.max(10, left) + 'px';
    tooltip.style.top = (e.pageY + 18) + 'px';
    tooltip.style.display = 'block';

    fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q=' + encodeURIComponent(selected))
      .then(res => res.json())
      .then(data => {
        const translated = (data && data[0]) ? data[0].map(p => p[0]).join('') : '';
        lastTooltipData.meaning = translated || selected;
        tooltipBody.innerHTML = `
          <div class="text-[11px] text-slate-400 font-mono mb-1 flex items-center justify-between gap-2">
            <span class="truncate">"${escapeHtml(selected)}"</span>
            <button data-word="${escapeHtml(selected)}" onclick="speakWord(this.dataset.word)" class="hover:text-white">🔊</button>
          </div>
          <div class="text-emerald-400 font-bold text-sm mb-2">${escapeHtml(translated || 'Không dịch được')}</div>
          <button onclick="saveFromTooltip()" class="w-full py-1 px-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold">
            ＋ Lưu vào Bảng Từ Vựng
          </button>
        `;
      })
      .catch(() => {
        tooltipBody.innerHTML = `
          <div class="text-[11px] text-slate-400 mb-1">"${escapeHtml(selected)}"</div>
          <div class="text-rose-400 text-xs">Lỗi kết nối dịch (offline?)</div>
        `;
      });
  });

  window.saveFromTooltip = function () {
    if (!lastTooltipData.term) return;
    addVocabEntry(lastTooltipData.term, '', lastTooltipData.meaning || lastTooltipData.term, '');
    tooltip.style.display = 'none';
  };

  document.addEventListener('mousedown', (e) => {
    if (!tooltip.contains(e.target)) {
      tooltip.style.display = 'none';
    }
  });

  // --- Add / Edit YouTube Modal ---
  window.openAddModal = function () {
    editingLessonId = null;
    document.getElementById('modal-title').textContent = 'Thêm video YouTube mới';
    document.getElementById('yt-form').reset();
    document.getElementById('m-category').value = 'YouTube Study';
    document.getElementById('m-preview').classList.add('hidden');
    document.getElementById('parse-status').textContent = 'Chưa nhập transcript (vẫn có thể lưu để xem video trước, bổ sung sau).';
    document.getElementById('yt-modal').classList.remove('hidden');
    toggleSidebar(false);
  };

  window.openEditModal = function () {
    const lesson = customLessons.find(l => l.id === currentLessonId);
    if (!lesson) return;
    editingLessonId = lesson.id;
    document.getElementById('modal-title').textContent = 'Chỉnh sửa bài học YouTube';
    document.getElementById('m-url').value = lesson.sourceUrl || lesson.videoId;
    document.getElementById('m-title').value = lesson.title;
    document.getElementById('m-category').value = lesson.category || 'YouTube Study';
    document.getElementById('m-transcript').value = lesson.rawTranscript || '';
    document.getElementById('m-notes').value = lessonNotes[lesson.id] ?? lesson.notes ?? '';
    previewYouTubeUrl(lesson.sourceUrl || lesson.videoId);
    updateParsePreview();
    document.getElementById('yt-modal').classList.remove('hidden');
  };

  window.closeModal = function () {
    document.getElementById('yt-modal').classList.add('hidden');
  };

  window.previewYouTubeUrl = function (val) {
    const vid = extractYouTubeId(val);
    const preview = document.getElementById('m-preview');
    if (vid) {
      document.getElementById('m-vid-id').textContent = vid;
      document.getElementById('m-thumb').src = `https://img.youtube.com/vi/${vid}/mqdefault.jpg`;
      preview.classList.remove('hidden');
    } else {
      preview.classList.add('hidden');
    }
  };

  window.loadSubtitleFile = function (e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      document.getElementById('m-transcript').value = reader.result || '';
      updateParsePreview();
      showToast(`✓ Đã nạp file "${file.name}"`);
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  window.updateParsePreview = function () {
    const raw = document.getElementById('m-transcript').value;
    const parsed = parseTranscript(raw);
    const status = document.getElementById('parse-status');
    if (!raw.trim()) {
      status.textContent = 'Chưa nhập transcript (vẫn có thể lưu để xem video trước, bổ sung sau).';
      status.className = 'text-slate-500 dark:text-slate-400';
      return;
    }
    const withTs = parsed.filter(p => p.time !== null).length;
    status.textContent = withTs > 0
      ? `✓ Nhận diện ${parsed.length} dòng (${withTs} dòng có mốc thời gian click-to-seek)!`
      : `✓ Nhận diện ${parsed.length} đoạn văn bản (không có mốc thời gian).`;
    status.className = 'text-emerald-600 dark:text-emerald-400 font-semibold';
  };

  window.saveYouTubeLesson = function (e) {
    e.preventDefault();
    const urlVal = document.getElementById('m-url').value.trim();
    const videoId = extractYouTubeId(urlVal);
    if (!videoId) {
      showToast('⚠️ Link YouTube chưa hợp lệ — vui lòng kiểm tra lại!');
      return;
    }
    const title = document.getElementById('m-title').value.trim();
    const category = document.getElementById('m-category').value.trim() || 'YouTube Study';
    const rawTranscript = document.getElementById('m-transcript').value;
    const notes = document.getElementById('m-notes').value;
    const lines = parseTranscript(rawTranscript);

    const id = editingLessonId || `yt-${videoId}-${Date.now()}`;
    const lessonObj = {
      id,
      builtIn: false,
      mediaType: 'youtube',
      videoId,
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      title,
      subtitle: `${lines.length} dòng transcript • YouTube Embedded`,
      category,
      rawTranscript,
      lines,
      plainText: lines.map(l => l.text).join(' '),
      notes,
      vocab: []
    };

    if (editingLessonId) {
      const idx = customLessons.findIndex(l => l.id === editingLessonId);
      if (idx !== -1) customLessons[idx] = lessonObj;
    } else {
      customLessons.unshift(lessonObj);
    }

    if (notes) {
      lessonNotes[id] = notes;
      saveJSON(STORAGE_KEYS.lessonNotes, lessonNotes);
    }

    saveJSON(STORAGE_KEYS.customLessons, customLessons);
    closeModal();
    selectLesson(id);
    showToast(editingLessonId ? '✓ Đã cập nhật bài học!' : '🎉 Đã thêm video YouTube mới!');
  };

  window.deleteCurrentLesson = function () {
    const lesson = customLessons.find(l => l.id === currentLessonId);
    if (!lesson) return;
    if (!confirm(`Xóa bài học "${lesson.title}" khỏi thư viện trình duyệt?`)) return;
    customLessons = customLessons.filter(l => l.id !== currentLessonId);
    saveJSON(STORAGE_KEYS.customLessons, customLessons);
    selectLesson('vietnam-boom-5-years');
    showToast('Đã xóa bài học.');
  };

  // --- Export / Import JSON ---
  window.exportData = function () {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      customLessons,
      userVocab,
      lessonNotes
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `shadowing-hub-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('✓ Đã tải file backup JSON!');
  };

  window.importData = function (e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        // Single lesson JSON (from tools/fetch_youtube.py)
        if (data.videoId && data.title) {
          const id = data.id || `yt-${data.videoId}-${Date.now()}`;
          customLessons.unshift({
            ...data,
            id,
            builtIn: false,
            mediaType: 'youtube',
            sourceUrl: data.sourceUrl || `https://www.youtube.com/watch?v=${data.videoId}`,
            subtitle: `${(data.lines || []).length} dòng transcript • Imported`,
            plainText: (data.lines || []).map(l => l.text).join(' ')
          });
          saveJSON(STORAGE_KEYS.customLessons, customLessons);
          selectLesson(id);
          showToast(`✓ Đã import bài học "${data.title}"!`);
        } else if (data.customLessons || data.userVocab || data.lessonNotes) {
          if (Array.isArray(data.customLessons)) {
            const existingIds = new Set(customLessons.map(l => l.id));
            data.customLessons.forEach(l => {
              if (!existingIds.has(l.id)) customLessons.push(l);
            });
            saveJSON(STORAGE_KEYS.customLessons, customLessons);
          }
          if (data.userVocab) {
            userVocab = { ...userVocab, ...data.userVocab };
            saveJSON(STORAGE_KEYS.userVocab, userVocab);
          }
          if (data.lessonNotes) {
            lessonNotes = { ...lessonNotes, ...data.lessonNotes };
            saveJSON(STORAGE_KEYS.lessonNotes, lessonNotes);
          }
          selectLesson(currentLessonId);
          showToast('✓ Đã khôi phục dữ liệu từ file backup JSON!');
        } else {
          showToast('⚠️ File JSON không đúng định dạng Shadowing Hub.');
        }
      } catch {
        showToast('⚠️ Không đọc được file JSON!');
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  // --- Lightbox ---
  window.openLightbox = function () {
    const src = document.getElementById('info-img').src;
    if (!src) return;
    document.getElementById('lightbox-img').src = src;
    document.getElementById('lightbox').classList.remove('hidden');
  };
  window.closeLightbox = function () {
    document.getElementById('lightbox').classList.add('hidden');
  };

  // --- Events ---
  document.getElementById('audio-speed-control').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    audioEl.playbackRate = val;
    document.getElementById('audio-speed-display').textContent = val.toFixed(2) + 'x';
  });

  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (e.code === 'Escape') {
      closeModal();
      closeLightbox();
      tooltip.style.display = 'none';
      return;
    }
    if (e.code === 'Space' && tag !== 'input' && tag !== 'textarea' && tag !== 'select' && tag !== 'button') {
      const lesson = getLessonById(currentLessonId);
      if (lesson.mediaType === 'youtube') {
        e.preventDefault();
        togglePlayPause();
      }
    }
  });

  // --- Init ---
  initTheme();
  selectLesson(getLessonById(currentLessonId).id);
})();
