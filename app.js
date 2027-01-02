(() => {
  'use strict';

  const STORAGE_KEYS = {
    customLessons: 'sh_custom_lessons_v1',
    userVocab: 'sh_user_vocab_v1',
    lessonNotes: 'sh_lesson_notes_v1',
    theme: 'sh_theme_v1',
    accent: 'sh_accent_v1',
    lastLessonId: 'sh_last_lesson_v1',
    geminiKey: 'sh_gemini_api_key_v2',
    geminiModel: 'sh_gemini_model_v2'
  };

  const DEFAULT_MODEL = 'gemini-3.6-flash';

  const STOPWORDS = new Set([
    'a','an','the','and','or','but','if','then','else','when','while','where','which','that','this','these','those',
    'is','am','are','was','were','be','been','being','have','has','had','do','does','did','will','would','shall','should',
    'can','could','may','might','must','to','of','in','on','at','for','with','from','by','about','into','through','over',
    'after','before','between','under','again','further','once','here','there','all','any','both','each','few','more',
    'most','other','some','such','no','nor','not','only','own','same','so','than','too','very','just','now','also',
    'it','its','he','him','his','she','her','they','them','their','we','us','our','you','your','i','me','my','as','up','out'
  ]);

  let customLessons = loadJSON(STORAGE_KEYS.customLessons, []);
  let userVocab = loadJSON(STORAGE_KEYS.userVocab, {});
  let lessonNotes = loadJSON(STORAGE_KEYS.lessonNotes, {});
  let currentAccent = localStorage.getItem(STORAGE_KEYS.accent) || 'en-GB';
  let currentLessonId = localStorage.getItem(STORAGE_KEYS.lastLessonId) || '';
  let currentLevel = 0;
  let currentTab = 'transcript';
  let showInlineVi = false;
  let editingLessonId = null;
  let pendingAiData = null; // { mindmap, mindmapTakeaway, vocab, translation, analysis, lineTranslations, aiGenerated }

  // YouTube Player State
  let ytApiReady = false;
  let ytPlayer = null;
  let ytPendingVideoId = null;
  let ytSyncTimer = null;
  let activeLineIdx = -1;
  let loopLineIdx = -1;
  let autoPauseEnabled = false;
  let lastAutoPausedLineIdx = -1;
  let lastTooltipData = { term: '', meaning: '' };

  const synth = window.speechSynthesis;
  const audioEl = document.getElementById('main-audio');

  // --- Storage & Utility Helpers ---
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
  function getGeminiKey() {
    return (localStorage.getItem(STORAGE_KEYS.geminiKey) || '').trim();
  }
  function getGeminiModel() {
    return (localStorage.getItem(STORAGE_KEYS.geminiModel) || DEFAULT_MODEL).trim();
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
    return getAllLessons().find(l => l.id === id) || getAllLessons()[0] || null;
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
    }, 2800);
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
    const cleaned = String(str || '').trim().replace(',', '.');
    if (!cleaned) return null;
    const parts = cleaned.split(':').map(Number);
    if (parts.some(Number.isNaN)) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 1) return parts[0];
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
        const content = lines.slice(tsIdx + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        if (content && (items.length === 0 || items[items.length - 1].text !== content)) {
          items.push({ time: sec, text: content });
        }
      }
      if (items.length > 0) return items;
    }

    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const tsOnlyRe = /^\[?\(?\d{1,2}:\d{2}(?::\d{2})?\)?\]?$/;
    const inlineTsRe = /^\[?\(?(\d{1,2}:\d{2}(?::\d{2})?)\)?\]?\s+(.+)$/;
    const tsCount = lines.filter(l => tsOnlyRe.test(l) || inlineTsRe.test(l)).length;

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

    return text.split(/\n+/).map(p => p.trim()).filter(Boolean).map(p => ({ time: null, text: p }));
  }

  function formatLinesToRaw(lines) {
    return (lines || []).map(l => (l.time !== null && l.time !== undefined)
      ? `${formatTime(l.time)} ${l.text}`
      : l.text
    ).join('\n');
  }

  // Deterministic Active Recall mask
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
      return cls ? `<span class="${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok);
    }).join('');
  }

  // --- Theme, Accent & API Status ---
  function initThemeAndStatus() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = saved ? saved === 'dark' : prefersDark;
    document.documentElement.classList.toggle('dark', isDark);
    document.getElementById('theme-btn').textContent = isDark ? '☀️' : '🌙';
    document.getElementById('voice-accent').value = currentAccent;
    updateApiStatusBadge();
  }

  function updateApiStatusBadge() {
    const hasKey = Boolean(getGeminiKey());
    const btn = document.getElementById('api-status-btn');
    const dot = document.getElementById('api-dot');
    const label = document.getElementById('api-status-label');
    if (hasKey) {
      btn.className = 'px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 transition-colors flex items-center gap-1.5';
      dot.className = 'w-2 h-2 rounded-full bg-emerald-500';
      label.textContent = 'Gemini Ready';
    } else {
      btn.className = 'px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 transition-colors flex items-center gap-1.5';
      dot.className = 'w-2 h-2 rounded-full bg-amber-400';
      label.textContent = 'Cài Gemini Key';
    }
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

  // --- Tabs (Transcript / Analysis / Mindmap / Vocab / Quiz) ---
  window.switchTab = function (tab) {
    currentTab = tab;
    const panels = {
      transcript: document.getElementById('transcript-panel'),
      analysis: document.getElementById('analysis-panel'),
      mindmap: document.getElementById('mindmap-panel'),
      vocab: document.getElementById('vocab-panel'),
      quiz: document.getElementById('quiz-panel')
    };
    Object.entries(panels).forEach(([k, el]) => {
      if (el) el.classList.toggle('hidden', k !== tab);
    });
    document.getElementById('recall-strip').classList.toggle('hidden', tab !== 'transcript');

    ['transcript', 'analysis', 'mindmap', 'vocab', 'quiz'].forEach(k => {
      const btn = document.getElementById(`tab-${k}`);
      if (!btn) return;
      const active = k === tab;
      btn.className = active
        ? 'tab-btn px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all bg-slate-900 dark:bg-indigo-600 text-white shadow-sm flex items-center gap-1'
        : 'tab-btn px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1';
    });
    if (tab === 'quiz' && typeof window.renderLessonQuiz === 'function') window.renderLessonQuiz();
  };

  window.toggleInlineVi = function () {
    showInlineVi = !showInlineVi;
    const btn = document.getElementById('inline-vi-btn');
    if (btn) {
      btn.className = showInlineVi
        ? 'px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-all border border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 ml-auto flex-none'
        : 'px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-all border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 ml-auto flex-none';
    }
    document.querySelectorAll('.inline-vi-text').forEach(el => {
      el.classList.toggle('hidden', !showInlineVi);
    });
  };

  // --- Sidebar ---
  window.renderSidebar = function () {
    const q = (document.getElementById('search-input').value || '').toLowerCase().trim();
    const customBox = document.getElementById('custom-lessons-list');

    const match = l =>
      !q ||
      l.title.toLowerCase().includes(q) ||
      (l.category || '').toLowerCase().includes(q) ||
      (l.subtitle || '').toLowerCase().includes(q);

    const makeItem = (l) => {
      const active = l.id === currentLessonId;
      const icon = l.mediaType === 'youtube' ? (l.aiGenerated ? '✨' : '▶️') : '🎧';
      return `
        <button onclick="selectLesson('${escapeHtml(l.id)}')"
          class="w-full text-left px-3 py-2 rounded-xl transition-all flex items-start gap-2.5 ${
            active
              ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/20'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
          }">
          <span class="text-sm mt-0.5 flex-none">${icon}</span>
          <div class="min-w-0 flex-1">
            <p class="text-xs font-semibold truncate">${escapeHtml(l.title)}</p>
            <p class="text-[10px] truncate mt-0.5 ${active ? 'text-indigo-100' : 'text-slate-400 dark:text-slate-500'}">${escapeHtml(l.category || 'YouTube Study')}</p>
          </div>
        </button>
      `;
    };

    const fCustom = getAllLessons().filter(match);
    customBox.innerHTML = fCustom.length
      ? fCustom.map(makeItem).join('')
      : `<p class="px-3 py-3 text-[11px] text-slate-400 dark:text-slate-500 italic">Chưa có video nào. Bấm "✨ Thêm Video YouTube" để bắt đầu nhé!</p>`;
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
    if (ytPlayer && typeof ytPlayer.cueVideoById === 'function') {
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
      const state = typeof ytPlayer.getPlayerState === 'function' ? ytPlayer.getPlayerState() : 0;
      const t = ytPlayer.getCurrentTime();
      const lines = lesson.lines || [];
      if (!lines.length) return;

      // Single-line loop
      if (loopLineIdx >= 0 && lines[loopLineIdx] && lines[loopLineIdx].time !== null) {
        const start = lines[loopLineIdx].time;
        const end = (lines[loopLineIdx + 1] && lines[loopLineIdx + 1].time !== null)
          ? lines[loopLineIdx + 1].time
          : start + 6;
        if (state === 1 && t >= end - 0.15) {
          ytPlayer.seekTo(start, true);
          return;
        }
      }

      // Compute current active line
      let idx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].time !== null && t >= lines[i].time - 0.1) idx = i;
      }

      // Auto-pause at end of each line for shadowing
      if (autoPauseEnabled && loopLineIdx === -1 && state === 1 && activeLineIdx >= 0 && idx > activeLineIdx && lastAutoPausedLineIdx !== activeLineIdx) {
        lastAutoPausedLineIdx = activeLineIdx;
        ytPlayer.pauseVideo();
        showToast('⏸ Dừng để bạn nhại lại câu vừa nghe! Bấm Space/Play để tiếp tục.');
        return;
      }

      if (idx !== activeLineIdx) {
        activeLineIdx = idx;
        if (idx !== lastAutoPausedLineIdx) lastAutoPausedLineIdx = -1;
        document.querySelectorAll('.transcript-line').forEach(el => {
          el.classList.toggle('active-line', Number(el.dataset.idx) === activeLineIdx);
        });
        const activeEl = document.querySelector(`.transcript-line[data-idx="${activeLineIdx}"]`);
        if (activeEl && currentTab === 'transcript') {
          activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }, 200);
  }

  function updateYtRateUI(rate) {
    document.querySelectorAll('.yt-rate-btn').forEach(btn => {
      const match = Number(btn.dataset.rate) === Number(rate);
      btn.className = match
        ? 'yt-rate-btn px-1.5 py-0.5 text-[11px] rounded border border-indigo-500 bg-indigo-50 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-bold'
        : 'yt-rate-btn px-1.5 py-0.5 text-[11px] rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800';
    });
  }

  // --- Controls ---
  window.setPlaybackRate = function (rate) {
    const lesson = getLessonById(currentLessonId);
    if (lesson.mediaType === 'youtube') {
      if (ytPlayer && typeof ytPlayer.setPlaybackRate === 'function') ytPlayer.setPlaybackRate(Number(rate));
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
        lastAutoPausedLineIdx = -1;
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
      if (ytPlayer.getPlayerState() === 1) ytPlayer.pauseVideo();
      else ytPlayer.playVideo();
    } else {
      if (audioEl.paused) audioEl.play();
      else audioEl.pause();
    }
  };

  window.replayActiveLine = function () {
    const idx = activeLineIdx >= 0 ? activeLineIdx : 0;
    jumpToLine(idx);
  };

  window.toggleAutoPause = function () {
    autoPauseEnabled = !autoPauseEnabled;
    lastAutoPausedLineIdx = -1;
    const btn = document.getElementById('auto-pause-btn');
    btn.className = autoPauseEnabled
      ? 'px-2.5 py-1.5 rounded-lg text-[11px] font-bold border border-indigo-500 bg-indigo-50 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 transition-colors'
      : 'px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors';
    btn.textContent = autoPauseEnabled ? '⏸ Tự dừng: BẬT' : '⏸ Tự dừng cuối câu';
    showToast(autoPauseEnabled ? 'Đã bật tự dừng sau mỗi câu để bạn nhại!' : 'Đã tắt tự dừng cuối câu.');
  };

  window.jumpToLine = function (idx) {
    const lesson = getLessonById(currentLessonId);
    if (!lesson.lines || !lesson.lines[idx] || lesson.lines[idx].time === null) return;
    lastAutoPausedLineIdx = -1;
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
    showToast('🔁 Đang lặp lại câu này — bấm "Tắt lặp" để dừng');
  };

  window.clearLoop = function () {
    loopLineIdx = -1;
    document.getElementById('ab-loop-btn').classList.add('hidden');
    document.querySelectorAll('.transcript-line').forEach(el => el.classList.remove('loop-line'));
  };

  // --- Select & Render Lesson ---
  function showEmptyState() {
    currentLessonId = '';
    document.getElementById('empty-state').classList.remove('hidden');
    document.getElementById('studio-workspace').classList.add('hidden');
    document.getElementById('topbar-lesson-title').textContent = 'Chưa có bài học';
    if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') ytPlayer.pauseVideo();
    audioEl.pause();
    renderSidebar();
  }

  window.selectLesson = function (id) {
    const lesson = getLessonById(id);
    if (!lesson) {
      showEmptyState();
      return;
    }

    document.getElementById('empty-state').classList.add('hidden');
    document.getElementById('studio-workspace').classList.remove('hidden');

    currentLessonId = lesson.id;
    localStorage.setItem(STORAGE_KEYS.lastLessonId, lesson.id);
    clearLoop();
    activeLineIdx = -1;
    lastAutoPausedLineIdx = -1;

    document.getElementById('topbar-lesson-title').textContent = lesson.title;
    document.getElementById('lesson-category').textContent = lesson.category || 'English Study';
    document.getElementById('lesson-accent').textContent = lesson.accentLabel ? `• ${lesson.accentLabel}` : '';
    document.getElementById('lesson-ai-badge').classList.toggle('hidden', !lesson.aiGenerated);
    document.getElementById('lesson-title').textContent = lesson.title;
    document.getElementById('lesson-subtitle').textContent = lesson.subtitle || '';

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
    renderAnalysis(lesson);
    renderMindmap(lesson);
    renderVocab(lesson);
    setLevel(currentLevel);
    switchTab(currentTab);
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
          <p class="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">Bấm nút bên dưới để dùng <strong>Gemini AI tự lấy transcript</strong> hoặc dán phụ đề thủ công.</p>
          <button onclick="openEditModal()" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold">✨ Lấy / Dán Transcript</button>
        </div>
      `;
      return;
    }

    panel.innerHTML = lines.map((line, i) => `
      <div class="transcript-line flex items-start gap-2.5 px-2.5 py-2 rounded-xl" data-idx="${i}">
        <div class="flex flex-col items-center gap-1 flex-none pt-0.5 min-w-[42px]">
          ${line.time !== null && line.time !== undefined ? `
            <button onclick="jumpToLine(${i})" title="Tua tới ${formatTime(line.time)}"
              class="text-[11px] font-mono font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-slate-600 dark:text-slate-300 transition-colors">
              ${formatTime(line.time)}
            </button>
          ` : ''}
          <div class="flex items-center gap-1">
            ${line.time !== null && line.time !== undefined ? `
              <button onclick="toggleLoopLine(${i})" title="Lặp câu này để Shadowing"
                class="text-[11px] text-slate-400 hover:text-amber-500 transition-colors leading-none">🔁</button>
            ` : ''}
            <button id="line-mic-${i}" onclick="toggleLineRecord(${i})" title="Ghi âm đọc câu này để chấm phát âm"
              class="text-[12px] px-1 py-0.5 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-slate-500 hover:text-rose-600 transition-colors leading-none">🎙️</button>
          </div>
        </div>
        <div class="flex-1 space-y-1 min-w-0">
          <p class="text-[15px] leading-relaxed">${renderMaskedLine(line.text, i)}</p>
          ${line.vi ? `<p class="inline-vi-text ${showInlineVi ? '' : 'hidden'} text-xs sm:text-[13px] text-emerald-700 dark:text-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30 px-2.5 py-1 rounded-lg">${escapeHtml(line.vi)}</p>` : ''}
          <div id="line-fb-${i}" class="hidden mt-1.5"></div>
        </div>
      </div>
    `).join('');

    bindPeekHandlers(panel);
  }

  // --- Inline Per-Line Shadowing Recorder & Pronunciation Feedback (v3.8) ---
  let lineRec = null;
  let lineRecStream = null;
  let lineRecChunks = [];
  let lineRecIdx = -1;
  let lineAudioUrls = {};

  function stopLineRecorderStream() {
    if (lineRecStream) {
      lineRecStream.getTracks().forEach(t => t.stop());
      lineRecStream = null;
    }
  }

  function resetLineMicBtn(idx) {
    const b = document.getElementById(`line-mic-${idx}`);
    if (!b) return;
    b.textContent = '🎙️';
    b.className = 'text-[12px] px-1 py-0.5 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-slate-500 hover:text-rose-600 transition-colors leading-none';
    b.title = 'Ghi âm đọc câu này để chấm phát âm';
  }

  window.closeLineFeedback = function (idx) {
    const box = document.getElementById(`line-fb-${idx}`);
    if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
  };

  window.toggleLineRecord = async function (idx) {
    const lesson = getLessonById(currentLessonId);
    const targetLine = lesson?.lines?.[idx];
    if (!targetLine) return;

    // Stop if already recording this same line
    if (lineRec && lineRec.state === 'recording' && lineRecIdx === idx) {
      lineRec.stop();
      return;
    }
    // If recording a different line, cancel it first
    if (lineRec && lineRec.state === 'recording') {
      const oldIdx = lineRecIdx;
      lineRec.onstop = () => { stopLineRecorderStream(); resetLineMicBtn(oldIdx); };
      lineRec.stop();
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      return showToast('⚠️ Hãy mở trang bằng https:// để dùng micro!');
    }

    // Pause YouTube/audio while recording so mic only captures user's voice
    if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') ytPlayer.pauseVideo();
    if (audioEl && !audioEl.paused) audioEl.pause();

    const fbBox = document.getElementById(`line-fb-${idx}`);
    const micBtn = document.getElementById(`line-mic-${idx}`);
    try {
      lineRecStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
      const mimeType = pickSupportedMime(false);
      lineRecChunks = [];
      lineRecIdx = idx;
      try {
        lineRec = mimeType ? new MediaRecorder(lineRecStream, { mimeType, audioBitsPerSecond: 48000 }) : new MediaRecorder(lineRecStream);
      } catch {
        lineRec = mimeType ? new MediaRecorder(lineRecStream, { mimeType }) : new MediaRecorder(lineRecStream);
      }

      lineRec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) lineRecChunks.push(ev.data);
      };

      lineRec.onstop = async () => {
        stopLineRecorderStream();
        resetLineMicBtn(idx);
        const finalMime = (lineRec.mimeType || mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(lineRecChunks, { type: finalMime });
        lineRec = null;
        lineRecIdx = -1;
        if (blob.size < 800) {
          showToast('Bản ghi quá ngắn — hãy bấm giữ/nói trọn câu nhé!');
          return;
        }
        await evaluateLinePronunciation(idx, targetLine.text, blob);
      };

      lineRec.start(250);
      if (micBtn) {
        micBtn.textContent = '⏹';
        micBtn.className = 'text-[12px] px-1.5 py-0.5 rounded bg-rose-600 text-white animate-pulse leading-none';
        micBtn.title = 'Bấm để dừng & chấm phát âm ngay';
      }
      if (fbBox) {
        fbBox.classList.remove('hidden');
        fbBox.innerHTML = `<div class="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 font-semibold flex items-center justify-between gap-2">
          <span>🔴 Đang ghi âm… đọc xong câu này bấm ⏹ để chấm phát âm!</span>
          <button onclick="toggleLineRecord(${idx})" class="px-2 py-0.5 rounded-lg bg-rose-600 text-white text-[11px] font-bold">⏹ Dừng</button>
        </div>`;
      }
    } catch (err) {
      stopLineRecorderStream();
      resetLineMicBtn(idx);
      showToast(`❌ Không mở được mic: ${err.name === 'NotAllowedError' ? 'Hãy cho phép quyền Micro trên thanh địa chỉ!' : err.message}`);
    }
  };

  async function evaluateLinePronunciation(idx, targetText, blob) {
    const fbBox = document.getElementById(`line-fb-${idx}`);
    if (!fbBox) return;

    const apiKey = getGeminiKey();
    if (!apiKey) {
      openSettingsModal();
      showToast('Hãy cài Gemini API Key trước để chấm phát âm từng câu!');
      fbBox.classList.add('hidden');
      return;
    }

    if (lineAudioUrls[idx]) URL.revokeObjectURL(lineAudioUrls[idx]);
    lineAudioUrls[idx] = URL.createObjectURL(blob);
    const audioUrl = lineAudioUrls[idx];

    fbBox.classList.remove('hidden');
    fbBox.innerHTML = `<div class="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-200 font-medium">⏳ Gemini đang nghe & soi phát âm từng từ…</div>`;

    try {
      const b64 = await blobToBase64(blob);
      const cleanMime = (blob.type || 'audio/webm').split(';')[0];
      const prompt = `You are a sharp English pronunciation coach for a Vietnamese learner shadowing ONE sentence.
Target sentence: "${targetText}"

Listen carefully to the learner's audio and evaluate:
1. score: number string out of 10 (e.g. "8.5/10").
2. heard: exact transcription of what the learner actually pronounced.
3. verdict: short encouraging Vietnamese feedback (1-2 sentences, mention intonation/stress/ending sounds).
4. wordFixes: array of ONLY words that were mispronounced, skipped, or sounded unclear (empty array if great!):
   - word: target English word
   - heard: how it sounded
   - ipa: accurate /IPA/
   - tip: short Vietnamese fix tip (ending sound, vowel length, stress...).`;

      const schema = {
        type: 'OBJECT',
        required: ['score', 'heard', 'verdict', 'wordFixes'],
        properties: {
          score: { type: 'STRING' },
          heard: { type: 'STRING' },
          verdict: { type: 'STRING' },
          wordFixes: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: ['word', 'heard', 'ipa', 'tip'],
              properties: {
                word: { type: 'STRING' },
                heard: { type: 'STRING' },
                ipa: { type: 'STRING' },
                tip: { type: 'STRING' }
              }
            }
          }
        }
      };

      const body = JSON.stringify({
        contents: [{ parts: [{ inlineData: { mimeType: cleanMime, data: b64 } }, { text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2 }
      });

      const candidates = [...new Set(['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', getGeminiModel(), 'gemini-3.5-flash'])];
      let resData = null, lastErr = null;
      for (const m of candidates) {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body
        });
        const j = await res.json().catch(() => ({}));
        if (res.ok) { resData = j; recordTokenUsage('Chấm câu Shadowing', m, j?.usageMetadata); break; }
        lastErr = new Error(j?.error?.message || `HTTP ${res.status}`);
        if (res.status === 401 || res.status === 403) throw lastErr;
      }
      if (!resData) throw lastErr || new Error('Không kết nối được Gemini.');

      const raw = resData?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      const r = extractJsonFromText(raw);
      const numScore = parseFloat(r.score) || 0;
      const badgeCls = numScore >= 8 ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-400/40'
        : numScore >= 6 ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-400/40'
        : 'bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-400/40';

      const fixes = Array.isArray(r.wordFixes) ? r.wordFixes : [];
      fbBox.innerHTML = `
        <div class="p-3 rounded-xl bg-white/80 dark:bg-slate-900/90 border border-amber-300/35 space-y-2 text-xs shadow-sm">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded-full font-extrabold border ${badgeCls}">${escapeHtml(r.score)}</span>
              <span class="text-slate-600 dark:text-slate-300 font-medium">${escapeHtml(r.verdict)}</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button onclick="toggleLineRecord(${idx})" class="text-[11px] font-semibold px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-rose-100 text-rose-600 dark:text-rose-300">🎙️ Đọc lại</button>
              <button onclick="closeLineFeedback(${idx})" class="text-slate-400 hover:text-slate-200 px-1">✕</button>
            </div>
          </div>
          <audio src="${audioUrl}" controls class="w-full h-8"></audio>
          ${r.heard ? `<p class="text-[11px] text-slate-500 dark:text-slate-400"><strong>Máy nghe được:</strong> <span class="italic">"${escapeHtml(r.heard)}"</span></p>` : ''}
          ${fixes.length ? `
            <div class="space-y-1 pt-1">
              ${fixes.map(f => `
                <div class="flex items-start justify-between gap-2 p-2 rounded-lg bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/70 dark:border-rose-900/50">
                  <div>
                    <strong class="text-rose-700 dark:text-rose-300">${escapeHtml(f.word)}</strong>
                    <span class="text-slate-400"> (nghe: "${escapeHtml(f.heard)}")</span>
                    <span class="font-mono text-indigo-600 dark:text-amber-300 ml-1">${escapeHtml(f.ipa)}</span>
                    <p class="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">${escapeHtml(f.tip)}</p>
                  </div>
                  <button data-word="${escapeHtml(f.word)}" onclick="speakWord(this.dataset.word)" class="flex-none text-sm hover:scale-110 transition-transform" title="Nghe phát âm chuẩn">🔊</button>
                </div>
              `).join('')}
            </div>
          ` : `<p class="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">✅ Phát âm rõ ràng, chuẩn xác cả câu!</p>`}
        </div>
      `;
    } catch (err) {
      fbBox.innerHTML = `<div class="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
        <span>❌ Lỗi chấm: ${escapeHtml(err.message)}</span>
        <button onclick="closeLineFeedback(${idx})" class="px-1.5">✕</button>
      </div>`;
    }
  }

  // --- Vietnamese Translation + Critical Analysis Panel ---
  function renderAnalysis(lesson) {
    const panel = document.getElementById('analysis-panel');
    if (!panel) return;
    const analysis = lesson.analysis || null;
    const translation = lesson.translation || '';

    if (!analysis && !translation) {
      panel.innerHTML = `
        <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-8 text-center space-y-3">
          <p class="text-4xl">🇻🇳</p>
          <p class="font-bold text-slate-900 dark:text-white text-base">Chưa có bản Dịch & Phân tích phản biện</p>
          <p class="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">Bấm nút bên dưới để Gemini dịch mượt toàn bộ bài sang tiếng Việt, bóc luận điểm cốt lõi (BLUF), lật giả định ngầm và đặt câu hỏi phản biện!</p>
          <button id="analyze-now-btn" onclick="generateAnalysisForCurrentLesson()" class="px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white text-xs font-bold shadow-sm">
            ✨ Dịch & Phân tích phản biện ngay
          </button>
          <p id="analyze-now-status" class="hidden text-[11px] font-medium mt-2"></p>
        </div>
      `;
      return;
    }

    const keyInsights = Array.isArray(analysis?.keyInsights) ? analysis.keyInsights : [];
    const assumptions = Array.isArray(analysis?.hiddenAssumptions) ? analysis.hiddenAssumptions : [];
    const questions = Array.isArray(analysis?.criticalQuestions) ? analysis.criticalQuestions : [];

    panel.innerHTML = `
      <div class="space-y-4">
        ${analysis?.summary ? `
          <div class="bg-gradient-to-br from-indigo-600 to-violet-700 text-white rounded-2xl p-4 sm:p-5 shadow-sm space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[10px] font-bold uppercase tracking-wider bg-white/20 px-2 py-0.5 rounded-full">BLUF • Kết luận cốt lõi</span>
              <button id="analyze-now-btn" onclick="generateAnalysisForCurrentLesson()" class="text-[11px] font-semibold bg-white/15 hover:bg-white/25 px-2.5 py-1 rounded-lg">🔄 Phân tích lại</button>
            </div>
            <p class="text-sm sm:text-[15px] leading-relaxed font-medium">${escapeHtml(analysis.summary)}</p>
            <p id="analyze-now-status" class="hidden text-[11px] bg-white/15 rounded-lg px-2.5 py-1 mt-2"></p>
          </div>
        ` : ''}

        ${translation ? `
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 sm:p-5 space-y-2">
            <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
              <h3 class="font-bold text-slate-900 dark:text-white text-sm sm:text-base">🇻🇳 Bản dịch tiếng Việt tự nhiên</h3>
              <button onclick="copyText(getLessonTranslation())" class="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">📋 Copy</button>
            </div>
            <p class="text-sm leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-line">${escapeHtml(translation)}</p>
          </div>
        ` : ''}

        ${keyInsights.length ? `
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-emerald-200 dark:border-emerald-900/60 shadow-sm p-4 sm:p-5 space-y-2.5">
            <h3 class="font-bold text-emerald-800 dark:text-emerald-300 text-sm sm:text-base">💡 Phân tích luận điểm chính ("So What?")</h3>
            <ul class="space-y-2 text-sm text-slate-700 dark:text-slate-300">
              ${keyInsights.map(item => `<li class="flex items-start gap-2"><span class="text-emerald-500 mt-0.5 flex-none">▸</span><span>${escapeHtml(item)}</span></li>`).join('')}
            </ul>
          </div>
        ` : ''}

        ${assumptions.length ? `
          <div class="bg-amber-50/80 dark:bg-amber-950/30 rounded-2xl border border-amber-200 dark:border-amber-900/60 p-4 sm:p-5 space-y-2.5">
            <h3 class="font-bold text-amber-900 dark:text-amber-300 text-sm sm:text-base">⚠️ Giả định ngầm & Điểm yếu logic (Critical Challenge)</h3>
            <ul class="space-y-2 text-sm text-amber-950/90 dark:text-amber-100/90">
              ${assumptions.map(item => `<li class="flex items-start gap-2"><span class="text-amber-600 dark:text-amber-400 mt-0.5 flex-none">!</span><span>${escapeHtml(item)}</span></li>`).join('')}
            </ul>
          </div>
        ` : ''}

        ${questions.length ? `
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 dark:border-rose-900/60 shadow-sm p-4 sm:p-5 space-y-3">
            <h3 class="font-bold text-rose-800 dark:text-rose-300 text-sm sm:text-base">🥊 Câu hỏi Phản biện & Gợi ý luyện Debate</h3>
            <div class="space-y-3">
              ${questions.map((q, idx) => `
                <div class="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5">
                  <p class="text-xs font-bold text-rose-600 dark:text-rose-400">Debate ${idx + 1}</p>
                  <p class="text-sm font-semibold text-slate-900 dark:text-white">${escapeHtml(typeof q === 'string' ? q : (q.questionVi || ''))}</p>
                  ${q.questionEn ? `
                    <div class="flex items-start gap-1.5 text-xs text-indigo-700 dark:text-indigo-300 font-medium italic">
                      <span>"${escapeHtml(q.questionEn)}"</span>
                      <button data-word="${escapeHtml(q.questionEn)}" onclick="speakWord(this.dataset.word)" class="flex-none hover:scale-110 transition-transform" title="Nghe câu hỏi">🔊</button>
                    </div>
                  ` : ''}
                  ${q.counterAngle ? `<p class="text-xs text-slate-600 dark:text-slate-400 pt-1"><strong>Gợi ý phản biện:</strong> ${escapeHtml(q.counterAngle)}</p>` : ''}
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  window.getLessonTranslation = function () {
    return getLessonById(currentLessonId)?.translation || '';
  };

  window.copyText = function (text) {
    if (!text) return;
    navigator.clipboard.writeText(text)
      .then(() => showToast('✓ Đã copy!'))
      .catch(() => showToast('Không copy được clipboard.'));
  };

  window.generateAnalysisForCurrentLesson = async function () {
    const lesson = customLessons.find(l => l.id === currentLessonId);
    if (!lesson) return;
    const text = lesson.plainText || (lesson.lines || []).map(l => l.text).join(' ');
    if (!text.trim()) return showToast('Bài học chưa có transcript để dịch & phân tích!');

    const apiKey = getGeminiKey();
    if (!apiKey) {
      openSettingsModal();
      showToast('Hãy dán Gemini API Key trước nha!');
      return;
    }

    const btn = document.getElementById('analyze-now-btn');
    const status = document.getElementById('analyze-now-status');
    if (btn) btn.disabled = true;
    if (status) {
      status.classList.remove('hidden');
      status.textContent = '⏳ Gemini đang dịch & phân tích phản biện...';
    }

    const schema = {
      type: 'OBJECT',
      required: ['translation', 'analysis'],
      properties: {
        translation: { type: 'STRING' },
        analysis: {
          type: 'OBJECT',
          required: ['summary', 'keyInsights', 'hiddenAssumptions', 'criticalQuestions'],
          properties: {
            summary: { type: 'STRING' },
            keyInsights: { type: 'ARRAY', items: { type: 'STRING' } },
            hiddenAssumptions: { type: 'ARRAY', items: { type: 'STRING' } },
            criticalQuestions: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                required: ['questionVi', 'questionEn', 'counterAngle'],
                properties: {
                  questionVi: { type: 'STRING' },
                  questionEn: { type: 'STRING' },
                  counterAngle: { type: 'STRING' }
                }
              }
            }
          }
        }
      }
    };

    const prompt = `Bạn là giáo sư Harvard MBA kiêm coach phản biện tiếng Anh cho người Việt.
Hãy dịch mượt và phân tích phản biện đoạn transcript sau đây (tiêu đề: "${lesson.title}"):

1. translation: Bản dịch tiếng Việt tự nhiên, dễ hiểu (không dịch word-by-word).
2. analysis.summary: Kết luận cốt lõi (BLUF) trong 2-3 câu sắc bén.
3. analysis.keyInsights: 3-4 luận điểm chính kèm hàm ý thực tế ("So What?").
4. analysis.hiddenAssumptions: 2-3 giả định ngầm, thiên kiến hoặc điểm gãy logic của người nói.
5. analysis.criticalQuestions: 2-3 câu hỏi phản biện sắc bén gồm câu hỏi tiếng Việt (questionVi), câu hỏi tiếng Anh chuẩn Debate (questionEn), và gợi ý hướng phản biện (counterAngle).

Transcript:
${text.slice(0, 8000)}`;

    try {
      const models = [...new Set([getGeminiModel(), 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.5-flash'])];
      let result = null;
      let lastErr = null;
      for (const m of models) {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.3 }
          })
        });
        const j = await res.json().catch(() => ({}));
        if (res.ok) { result = j; recordTokenUsage('Dịch & Phản biện', m, j?.usageMetadata); break; }
        lastErr = new Error(j?.error?.message || `HTTP ${res.status}`);
        if (res.status === 401 || res.status === 403) throw lastErr;
      }
      if (!result) throw lastErr || new Error('Không thể kết nối Gemini.');
      const raw = result?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      const parsed = extractJsonFromText(raw);
      lesson.translation = parsed.translation || '';
      lesson.analysis = parsed.analysis || null;
      saveJSON(STORAGE_KEYS.customLessons, customLessons);
      renderAnalysis(lesson);
      showToast('🎉 Đã dịch & phân tích phản biện xong!');
    } catch (err) {
      if (status) status.textContent = `❌ Lỗi: ${err.message}`;
      showToast(`❌ ${err.message}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  function bindPeekHandlers(container) {
    container.querySelectorAll('.blank-1, .blank-2, .blank-3').forEach(el => {
      el.addEventListener('click', (e) => {
        if (currentLevel === 0) return;
        if (window.getSelection().toString().trim().length > 0) return;
        e.stopPropagation();
        el.classList.toggle('peeked');
      });
    });
  }

  function renderMindmap(lesson) {
    const panel = document.getElementById('mindmap-panel');
    if (Array.isArray(lesson.mindmap) && lesson.mindmap.length > 0) {
      panel.innerHTML = `
        <div class="bg-gradient-to-br from-indigo-50/90 to-white dark:from-slate-900 dark:to-indigo-950/30 rounded-2xl border border-indigo-200 dark:border-indigo-900/60 p-4 sm:p-5 space-y-4 shadow-sm">
          <div class="flex items-center justify-between gap-2 border-b border-indigo-200 dark:border-indigo-900/60 pb-2.5">
            <h3 class="font-bold text-indigo-900 dark:text-indigo-200 text-base">🧠 Dàn ý tư duy (Mindmap Outline)</h3>
            <span class="text-[11px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-semibold">${lesson.mindmap.length} ý chính</span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            ${lesson.mindmap.map(card => `
              <div class="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
                <p class="font-bold text-slate-800 dark:text-slate-100 text-xs sm:text-sm mb-1.5">${card.heading}</p>
                <ul class="list-disc pl-4 text-xs sm:text-sm text-slate-600 dark:text-slate-300 space-y-1">
                  ${(card.bullets || []).map(b => `<li>${b}</li>`).join('')}
                </ul>
              </div>
            `).join('')}
          </div>
          ${lesson.mindmapTakeaway ? `
            <div class="bg-indigo-900 text-indigo-100 p-3.5 rounded-xl text-xs sm:text-sm font-medium">
              🎯 <strong>Takeaway:</strong> ${escapeHtml(lesson.mindmapTakeaway)}
            </div>
          ` : ''}
        </div>
      `;
      return;
    }

    const savedNotes = lessonNotes[lesson.id] ?? lesson.notes ?? '';
    panel.innerHTML = `
      <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3 shadow-sm">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
          <div>
            <h3 class="font-bold text-slate-900 dark:text-white text-sm sm:text-base">🧠 Ghi chú Mindmap Speaking</h3>
            <p class="text-[11px] text-slate-500 dark:text-slate-400">Tự động lưu khi gõ.</p>
          </div>
          <button onclick="copyAiPrompt()" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-indigo-600 hover:bg-indigo-700 text-white">✨ Copy Prompt AI</button>
        </div>
        <textarea id="mindmap-notes-editor" rows="9" placeholder="- [Point] Luận điểm chính...&#10;- [Example] Ví dụ...&#10;- [Vocab] Từ khóa muốn dùng..."
          class="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm leading-relaxed outline-none focus:border-indigo-500">${escapeHtml(savedNotes)}</textarea>
      </div>
    `;
    const editor = document.getElementById('mindmap-notes-editor');
    editor.addEventListener('input', () => {
      lessonNotes[lesson.id] = editor.value;
      saveJSON(STORAGE_KEYS.lessonNotes, lessonNotes);
    });
  }

  window.copyAiPrompt = function () {
    const lesson = getLessonById(currentLessonId);
    const fullText = lesson.plainText || (lesson.lines || []).map(l => l.text).join(' ');
    if (!fullText.trim()) return showToast('Chưa có transcript để tạo prompt!');
    const prompt = `Tóm tắt transcript video "${lesson.title}" thành:
1. Dàn ý thuyết trình (Mindmap) bằng tiếng Việt kèm keyword tiếng Anh in đậm.
2. 8-10 từ vựng / collocations đắt giá kèm IPA, nghĩa tiếng Việt và ngữ cảnh.

Transcript:
${fullText.slice(0, 6000)}`;
    navigator.clipboard.writeText(prompt)
      .then(() => showToast('✓ Đã copy prompt!'))
      .catch(() => showToast('Không copy được clipboard.'));
  };

  window.setLevel = function (lvl) {
    currentLevel = lvl;
    const tPanel = document.getElementById('transcript-panel');
    document.querySelectorAll('.level-btn').forEach(btn => {
      const id = Number(btn.id.replace('lvl-', ''));
      btn.className = id === lvl
        ? 'level-btn px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-all bg-slate-900 dark:bg-indigo-600 text-white shadow-sm'
        : 'level-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-all bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700';
    });
    tPanel.classList.remove('blur-level-1', 'blur-level-2', 'blur-level-3');
    tPanel.querySelectorAll('.peeked').forEach(el => el.classList.remove('peeked'));
    if (lvl > 0) tPanel.classList.add(`blur-level-${lvl}`);
  };

  // --- Vocabulary Table ---
  function getCombinedVocab(lesson) {
    const base = (lesson.vocab || []).map((v, i) => ({ ...v, builtIn: true, idx: i }));
    const extra = (userVocab[lesson.id] || []).map((v, i) => ({ ...v, builtIn: false, idx: i }));
    return [...extra, ...base];
  }

  function renderVocab(lesson) {
    const items = getCombinedVocab(lesson);
    document.getElementById('vocab-count').textContent = items.length;
    document.getElementById('vocab-tab-count').textContent = items.length;
    const tbody = document.getElementById('vocab-tbody');

    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="py-8 text-center text-xs text-slate-400">Chưa có từ vựng. Bôi đen bất kỳ từ tiếng Anh nào trong Transcript để dịch & lưu nhanh!</td></tr>`;
      return;
    }

    tbody.innerHTML = items.map(item => `
      <tr class="hover:bg-indigo-50/40 dark:hover:bg-slate-800/60 transition-colors">
        <td class="py-2.5 px-3 font-semibold text-indigo-700 dark:text-indigo-300">
          <div class="flex items-center gap-1.5">
            <span>${escapeHtml(item.term)}</span>
            <button data-word="${escapeHtml(item.term)}" onclick="speakWord(this.dataset.word)" class="text-slate-400 hover:text-indigo-600 p-0.5" title="Nghe đọc">🔊</button>
            ${!item.builtIn ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 font-bold">Saved</span>` : ''}
          </div>
        </td>
        <td class="py-2.5 px-3 font-mono text-xs text-slate-500 dark:text-slate-400">${escapeHtml(item.ipa || '—')}</td>
        <td class="py-2.5 px-3 text-emerald-700 dark:text-emerald-400 font-medium">${escapeHtml(item.meaning)}</td>
        <td class="py-2.5 px-3 text-xs text-slate-500 dark:text-slate-400 italic hidden sm:table-cell">${escapeHtml(item.context || '—')}</td>
        <td class="py-2.5 px-2 text-right">
          ${!item.builtIn ? `<button onclick="removeUserVocab(${item.idx})" class="text-slate-400 hover:text-rose-500 text-xs" title="Xóa">✕</button>` : ''}
        </td>
      </tr>
    `).join('');
  }

  const dictAudioCache = new Map();
  let activeDictAudio = null;

  // Pick the highest-quality Natural/Neural voice available in the user's browser
  function pickBestVoice(accent) {
    if (!synth) return null;
    const voices = synth.getVoices() || [];
    if (!voices.length) return null;
    const targetPrefix = (accent || 'en-GB').toLowerCase();
    const enVoices = voices.filter(v => (v.lang || '').toLowerCase().startsWith('en'));
    if (!enVoices.length) return null;

    const score = (v) => {
      const name = (v.name || '').toLowerCase();
      const lang = (v.lang || '').toLowerCase();
      let s = 0;
      if (lang === targetPrefix) s += 50;
      else if (lang.startsWith(targetPrefix.slice(0, 5))) s += 40;
      else if (targetPrefix === 'en-gb' && lang.includes('gb')) s += 40;
      else if (targetPrefix === 'en-us' && lang.includes('us')) s += 40;
      if (/natural|neural|online/.test(name)) s += 100;
      if (/google uk english male|google uk english female|google us english/.test(name)) s += 75;
      if (/ryan|sonia|libby|aria|ava|andrew|brian|emma|guy|jenny|daniel|serena|samantha|oliver|arthur/.test(name)) s += 35;
      if (/david|zira|mark/.test(name) && !/natural|neural/.test(name)) s -= 40;
      if (v.default) s += 5;
      return s;
    };

    return enVoices.sort((a, b) => score(b) - score(a))[0];
  }

  function speakWithBrowserTTS(word) {
    if (!synth) return;
    if (synth.speaking) synth.cancel();
    const u = new SpeechSynthesisUtterance(word);
    const best = pickBestVoice(currentAccent);
    if (best) {
      u.voice = best;
      u.lang = best.lang;
    } else {
      u.lang = currentAccent;
    }
    u.rate = 0.9;
    synth.speak(u);
  }

  async function fetchHumanWordAudio(word) {
    const clean = word.trim().toLowerCase().replace(/^[^a-z]+|[^a-z'-]+$/g, '');
    // Only single English words exist in Dictionary API
    if (!clean || /\s/.test(clean)) return null;
    const cacheKey = `${currentAccent}:${clean}`;
    if (dictAudioCache.has(cacheKey)) return dictAudioCache.get(cacheKey);

    try {
      const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean)}`);
      if (!res.ok) {
        dictAudioCache.set(cacheKey, null);
        return null;
      }
      const data = await res.json();
      const phonetics = (data || []).flatMap(e => e.phonetics || []).filter(p => p && p.audio);
      if (!phonetics.length) {
        dictAudioCache.set(cacheKey, null);
        return null;
      }
      const preferUk = currentAccent === 'en-GB';
      const preferred = phonetics.find(p => preferUk ? /(-uk|_gb_|uk\.mp3)/i.test(p.audio) : /(-us|_us_|us\.mp3)/i.test(p.audio));
      let url = (preferred || phonetics[0]).audio;
      if (url.startsWith('//')) url = 'https:' + url;
      dictAudioCache.set(cacheKey, url);
      return url;
    } catch {
      return null;
    }
  }

  window.speakWord = async function (word) {
    if (activeDictAudio) {
      activeDictAudio.pause();
      activeDictAudio = null;
    }
    if (synth && synth.speaking) synth.cancel();

    // 1. Prefer real human-recorded pronunciation MP3 for single words
    const humanUrl = await fetchHumanWordAudio(word);
    if (humanUrl) {
      try {
        const audio = new Audio(humanUrl);
        activeDictAudio = audio;
        await audio.play();
        return;
      } catch {
        // Fallback to neural browser TTS
      }
    }
    // 2. Fallback to best Neural / Natural / Google browser voice
    speakWithBrowserTTS(word);
  };

  if (synth && typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', () => pickBestVoice(currentAccent));
  }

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
    if (userVocab[currentLessonId].some(v => v.term.toLowerCase() === term.toLowerCase())) {
      return showToast('Từ này đã có trong bảng từ vựng!');
    }
    userVocab[currentLessonId].unshift({ term, ipa, meaning, context });
    saveJSON(STORAGE_KEYS.userVocab, userVocab);
    renderVocab(getLessonById(currentLessonId));
    showToast(`✓ Đã lưu "${term}"!`);
  }

  window.removeUserVocab = function (idx) {
    if (!userVocab[currentLessonId]) return;
    userVocab[currentLessonId].splice(idx, 1);
    saveJSON(STORAGE_KEYS.userVocab, userVocab);
    renderVocab(getLessonById(currentLessonId));
  };

  // --- Highlight Translation Tooltip ---
  const tooltip = document.getElementById('magic-tooltip');
  const tooltipBody = document.getElementById('tooltip-body');

  document.addEventListener('mouseup', (e) => {
    if (tooltip.contains(e.target)) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (['input', 'textarea', 'button', 'select'].includes(tag)) return;

    const selected = window.getSelection().toString().trim().replace(/\s+/g, ' ');
    if (selected.length < 2 || selected.length > 90) return;

    speakWord(selected);
    lastTooltipData = { term: selected, meaning: '' };

    tooltipBody.innerHTML = `
      <div class="text-[11px] text-slate-400 font-mono mb-1 flex items-center justify-between gap-2">
        <span class="truncate">"${escapeHtml(selected)}"</span><span>🔊</span>
      </div>
      <div class="text-sky-300 text-xs">Đang dịch...</div>
    `;
    tooltip.style.left = Math.max(10, Math.min(e.pageX, window.innerWidth - 320)) + 'px';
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
          <div class="grid grid-cols-2 gap-1.5">
            <button onclick="saveFromTooltip()" class="py-1 px-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold">＋ Lưu từ</button>
            <button onclick="askTutorFromTooltip()" class="py-1 px-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-indigo-950 text-[11px] font-bold">💬 Hỏi Tutor</button>
          </div>
        `;
      })
      .catch(() => {
        tooltipBody.innerHTML = `<div class="text-rose-400 text-xs">Lỗi kết nối dịch</div>`;
      });
  });

  window.saveFromTooltip = function () {
    if (!lastTooltipData.term) return;
    addVocabEntry(lastTooltipData.term, '', lastTooltipData.meaning || lastTooltipData.term, '');
    tooltip.style.display = 'none';
  };
  document.addEventListener('mousedown', (e) => {
    if (!tooltip.contains(e.target)) tooltip.style.display = 'none';
  });

  // --- Settings Modal (Gemini API Key & Live Model List) ---
  window.openSettingsModal = function () {
    document.getElementById('s-gemini-key').value = getGeminiKey();
    const sel = document.getElementById('s-gemini-model');
    const savedModel = getGeminiModel();
    if (![...sel.options].some(o => o.value === savedModel)) {
      const opt = document.createElement('option');
      opt.value = savedModel;
      opt.textContent = savedModel;
      sel.prepend(opt);
    }
    sel.value = savedModel;
    document.getElementById('model-status').textContent = '';
    document.getElementById('settings-modal').classList.remove('hidden');
  };

  window.closeSettingsModal = function () {
    document.getElementById('settings-modal').classList.add('hidden');
  };

  window.toggleKeyVisibility = function () {
    const inp = document.getElementById('s-gemini-key');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  };

  window.saveSettings = function () {
    const key = document.getElementById('s-gemini-key').value.trim();
    const model = document.getElementById('s-gemini-model').value;
    if (key) localStorage.setItem(STORAGE_KEYS.geminiKey, key);
    else localStorage.removeItem(STORAGE_KEYS.geminiKey);
    localStorage.setItem(STORAGE_KEYS.geminiModel, model);
    updateApiStatusBadge();
    closeSettingsModal();
    showToast(key ? `✓ Đã lưu Gemini Key (${model})!` : 'Đã xóa Gemini Key.');
  };

  window.clearGeminiKey = function () {
    localStorage.removeItem(STORAGE_KEYS.geminiKey);
    document.getElementById('s-gemini-key').value = '';
    updateApiStatusBadge();
    showToast('Đã xóa Gemini Key khỏi trình duyệt.');
  };

  window.loadGeminiModels = async function () {
    const key = document.getElementById('s-gemini-key').value.trim();
    const status = document.getElementById('model-status');
    const btn = document.getElementById('load-models-btn');
    if (!key) {
      status.textContent = 'Hãy dán Gemini API Key trước nhé!';
      status.className = 'text-[10px] text-rose-500 mt-1';
      return;
    }
    btn.disabled = true;
    status.textContent = 'Đang tải danh sách model...';
    status.className = 'text-[10px] text-slate-500 mt-1';
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
      const models = (data.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => m.name.replace('models/', ''))
        .filter(id => /^gemini-/.test(id) && /(flash|pro)/.test(id) && !/(image|tts|embedding|live|robotics|computer)/.test(id))
        .sort((a, b) => (b.includes('flash') - a.includes('flash')) || b.localeCompare(a));

      if (!models.length) throw new Error('Không tìm thấy model Gemini phù hợp.');
      const sel = document.getElementById('s-gemini-model');
      const prev = sel.value;
      sel.innerHTML = models.map(id => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`).join('');
      if (models.includes(prev)) sel.value = prev;
      status.textContent = `✓ Đã tải ${models.length} model khả dụng từ key của bạn!`;
      status.className = 'text-[10px] text-emerald-600 dark:text-emerald-400 mt-1 font-medium';
    } catch (err) {
      status.textContent = `Lỗi: ${err.message}`;
      status.className = 'text-[10px] text-rose-500 mt-1';
    } finally {
      btn.disabled = false;
    }
  };

  window.testGeminiKey = async function () {
    const key = document.getElementById('s-gemini-key').value.trim();
    const status = document.getElementById('model-status');
    if (!key) {
      status.textContent = 'Hãy dán Gemini API Key trước!';
      status.className = 'text-[10px] text-rose-500 mt-1';
      return;
    }
    status.textContent = 'Đang kiểm tra kết nối...';
    status.className = 'text-[10px] text-slate-500 mt-1';
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
      status.textContent = '✅ Kết nối Gemini API thành công! Bấm "Lưu cài đặt" là xài ngay.';
      status.className = 'text-[10px] text-emerald-600 dark:text-emerald-400 mt-1 font-bold';
    } catch (err) {
      status.textContent = `❌ Key lỗi: ${err.message}`;
      status.className = 'text-[10px] text-rose-500 mt-1';
    }
  };

  // --- Gemini YouTube Auto-Fetch Engine ---
  function setAiStatus(msg, tone = 'info') {
    const el = document.getElementById('ai-fetch-status');
    el.classList.remove('hidden');
    el.textContent = msg;
    const styles = {
      info: 'text-[11px] font-medium px-3 py-2 rounded-lg bg-indigo-100/80 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200',
      ok: 'text-[11px] font-semibold px-3 py-2 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300',
      err: 'text-[11px] font-medium px-3 py-2 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
    };
    el.className = styles[tone] || styles.info;
  }

  function extractJsonFromText(text) {
    const cleaned = text.trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    return JSON.parse(cleaned);
  }

  let activeAbortController = null;
  let userCancelledFetch = false;
  let elapsedTimer = null;

  window.cancelGeminiFetch = function () {
    userCancelledFetch = true;
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    clearInterval(elapsedTimer);
    document.getElementById('ai-cancel-btn').classList.add('hidden');
    setAiStatus('⏹ Đã hủy yêu cầu.', 'info');
  };

  window.autoFetchWithGemini = async function () {
    const urlInput = document.getElementById('m-url').value.trim();
    const videoId = extractYouTubeId(urlInput);
    if (!videoId) return setAiStatus('⚠️ Vui lòng dán link YouTube hợp lệ trước!', 'err');

    const apiKey = getGeminiKey();
    if (!apiKey) {
      openSettingsModal();
      showToast('Hãy dán Gemini API Key 1 lần (miễn phí tại AI Studio) nhé!');
      return;
    }

    const selectedModel = getGeminiModel();
    const startStr = document.getElementById('m-start').value.trim();
    const endStr = document.getElementById('m-end').value.trim();
    const startSec = startStr ? parseTimeStr(startStr) : null;
    const endSec = endStr ? parseTimeStr(endStr) : null;

    if ((startStr && startSec === null) || (endStr && endSec === null)) {
      return setAiStatus('⚠️ Định dạng thời gian chưa đúng (dùng VD: 0:00, 1:30, 12:00).', 'err');
    }
    if (startSec !== null && endSec !== null && endSec <= startSec) {
      return setAiStatus('⚠️ "Đến phút" phải lớn hơn "Từ phút"!', 'err');
    }

    // Build real videoMetadata clipping so Gemini does NOT download/process the entire 1-hour video!
    const videoPart = {
      fileData: { mimeType: 'video/mp4', fileUri: `https://www.youtube.com/watch?v=${videoId}` }
    };
    const videoMetadata = {};
    if (startSec !== null) videoMetadata.startOffset = `${Math.floor(startSec)}s`;
    if (endSec !== null) videoMetadata.endOffset = `${Math.floor(endSec)}s`;
    if (Object.keys(videoMetadata).length > 0) {
      videoPart.videoMetadata = videoMetadata;
    }

    const rangeNote = (startSec !== null || endSec !== null)
      ? `This request is clipped to the segment from ${startStr || '0:00'} to ${endStr || 'the end'}. Report each line "time" as integer seconds relative to the START OF THIS CLIP (starting near 0).`
      : `Transcribe the spoken English content cleanly (keep up to the first 5-8 minutes if the video is very long so JSON completes quickly).`;

    const prompt = `You are an English shadowing coach & Harvard MBA critical-thinking analyst for Vietnamese learners. Listen carefully to this YouTube video clip.
${rangeNote}

Return ONLY valid JSON matching the schema:
- title: concise English title
- category: 1-2 word topic tag (e.g., Macro Economics, Tech, Career, Psychology)
- lines: array of { time (integer seconds from start of this clip), text (exact English sentence ~8-20 words), vi (natural Vietnamese translation of that exact sentence) }
- translation: smooth, natural full Vietnamese translation of the clip
- analysis:
  - summary: BLUF core conclusion in Vietnamese (2-3 sharp sentences)
  - keyInsights: 3-4 Vietnamese bullets explaining key insights + practical "So What?"
  - hiddenAssumptions: 2-3 Vietnamese bullets challenging hidden assumptions, biases, or logical gaps
  - criticalQuestions: 2-3 debate challenges { questionVi, questionEn, counterAngle (Vietnamese counter-argument hint) }
- mindmap: 3-4 cards { heading (Vietnamese title), bullets (Vietnamese bullets with <strong>English keyword</strong>) }
- mindmapTakeaway: one punchy summary quote
- vocab: 8-12 useful terms/collocations { term, ipa, meaning (Vietnamese), context }`;

    // Cap fallback chain to 4 fast candidates so user never waits minutes
    const selOptions = [...document.getElementById('s-gemini-model').options].map(o => o.value);
    const defaultFallbacks = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'];
    let candidates = [...new Set([selectedModel, ...selOptions.filter(m => /flash-lite/.test(m)), ...defaultFallbacks])];

    const responseSchema = {
      type: 'OBJECT',
      required: ['title', 'category', 'lines', 'translation', 'analysis', 'mindmap', 'mindmapTakeaway', 'vocab'],
      properties: {
        title: { type: 'STRING' },
        category: { type: 'STRING' },
        lines: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['time', 'text', 'vi'],
            properties: {
              time: { type: 'INTEGER' },
              text: { type: 'STRING' },
              vi: { type: 'STRING' }
            }
          }
        },
        translation: { type: 'STRING' },
        analysis: {
          type: 'OBJECT',
          required: ['summary', 'keyInsights', 'hiddenAssumptions', 'criticalQuestions'],
          properties: {
            summary: { type: 'STRING' },
            keyInsights: { type: 'ARRAY', items: { type: 'STRING' } },
            hiddenAssumptions: { type: 'ARRAY', items: { type: 'STRING' } },
            criticalQuestions: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                required: ['questionVi', 'questionEn', 'counterAngle'],
                properties: {
                  questionVi: { type: 'STRING' },
                  questionEn: { type: 'STRING' },
                  counterAngle: { type: 'STRING' }
                }
              }
            }
          }
        },
        mindmap: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['heading', 'bullets'],
            properties: {
              heading: { type: 'STRING' },
              bullets: { type: 'ARRAY', items: { type: 'STRING' } }
            }
          }
        },
        mindmapTakeaway: { type: 'STRING' },
        vocab: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['term', 'ipa', 'meaning', 'context'],
            properties: {
              term: { type: 'STRING' },
              ipa: { type: 'STRING' },
              meaning: { type: 'STRING' },
              context: { type: 'STRING' }
            }
          }
        }
      }
    };

    const requestBody = JSON.stringify({
      contents: [{
        parts: [videoPart, { text: prompt }]
      }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema,
        temperature: 0.2
      }
    });

    const btn = document.getElementById('ai-fetch-btn');
    const cancelBtn = document.getElementById('ai-cancel-btn');
    btn.disabled = true;
    cancelBtn.classList.remove('hidden');
    userCancelledFetch = false;

    const startClock = Date.now();
    let currentLabel = selectedModel;
    clearInterval(elapsedTimer);
    const updateClock = () => {
      const secs = Math.floor((Date.now() - startClock) / 1000);
      btn.innerHTML = `<span class="spinner"></span><span>${escapeHtml(currentLabel)} (${secs}s)</span>`;
    };
    updateClock();
    elapsedTimer = setInterval(updateClock, 1000);

    const clipBadge = Object.keys(videoMetadata).length
      ? ` (đã cắt đoạn ${startStr || '0:00'}→${endStr || 'hết'} bằng videoMetadata)`
      : '';
    setAiStatus(`⏳ Đang gửi tới ${selectedModel}${clipBadge}...`, 'info');

    try {
      let data = null;
      let usedModel = selectedModel;
      let lastError = null;
      const tried = new Set();
      const attemptLog = [];
      let refreshedLive = false;
      let idx = 0;

      while (idx < candidates.length && tried.size < 4 && !userCancelledFetch) {
        const model = candidates[idx++];
        if (!model || tried.has(model)) continue;
        tried.add(model);
        usedModel = model;
        currentLabel = model;
        updateClock();

        if (tried.size > 1) {
          setAiStatus(`🔄 Thử model ${model} (${tried.size}/4)...`, 'info');
        }

        activeAbortController = new AbortController();
        const timeoutId = setTimeout(() => {
          if (activeAbortController) activeAbortController.abort();
        }, 45000); // Hard 45s timeout per model so it NEVER hangs 5 minutes!

        let res, json;
        try {
          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
          res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: requestBody,
            signal: activeAbortController.signal
          });
          json = await res.json().catch(() => ({}));
        } catch (fetchErr) {
          clearTimeout(timeoutId);
          if (userCancelledFetch) return;
          const isTimeout = fetchErr.name === 'AbortError';
          attemptLog.push(`${model}: ${isTimeout ? 'timeout 45s' : 'network error'}`);
          lastError = new Error(isTimeout ? `Quá 45 giây chưa phản hồi` : fetchErr.message);
          continue;
        }
        clearTimeout(timeoutId);

        if (res.ok) {
          data = json;
          recordTokenUsage('Bóc Video YouTube', model, json?.usageMetadata);
          break;
        }

        const msg = json?.error?.message || `HTTP ${res.status}`;
        attemptLog.push(`${model}: ${res.status}`);
        lastError = new Error(msg);

        if (res.status === 401 || res.status === 403 || /api key not valid|invalid api key/i.test(msg)) {
          throw lastError;
        }

        const retryable =
          res.status === 503 ||
          res.status === 429 ||
          res.status === 404 ||
          res.status === 500 ||
          /high demand|overloaded|unavailable|not found|retired|quota|rate limit/i.test(msg);

        if (!retryable) throw lastError;

        if (!refreshedLive && tried.size >= 1) {
          refreshedLive = true;
          try {
            const mRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
            if (mRes.ok) {
              const mData = await mRes.json();
              const liveModels = (mData.models || [])
                .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
                .map(m => m.name.replace('models/', ''))
                .filter(id => /^gemini-/.test(id) && /flash/.test(id) && !/(image|tts|embedding|live|robotics|computer|audio)/.test(id))
                .sort((a, b) => (b.includes('lite') - a.includes('lite')) || b.localeCompare(a));
              candidates = [...candidates, ...liveModels.filter(m => !tried.has(m))];
            }
          } catch {
            // ignore discovery failure
          }
        }
      }

      if (userCancelledFetch) return;
      if (!data) {
        const logStr = attemptLog.length ? ` [Đã thử: ${attemptLog.join(', ')}]` : '';
        throw new Error(`${lastError?.message || 'Không lấy được phản hồi.'}${logStr}`);
      }

      const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      if (!rawText) throw new Error('Gemini không trả về nội dung (video có thể Private/Unlisted hoặc bị giới hạn khu vực).');

      let parsed = extractJsonFromText(rawText);
      // Unwrap if model wrapped inside an array or nested object
      if (Array.isArray(parsed)) parsed = parsed[0] || {};
      if (parsed.data && typeof parsed.data === 'object') parsed = parsed.data;

      const rawLines = parsed.lines || parsed.transcript || parsed.segments || parsed.subtitles || [];
      const offsetShift = startSec !== null ? Math.floor(startSec) : 0;
      const lines = (Array.isArray(rawLines) ? rawLines : []).map(l => {
        if (typeof l === 'string') return { time: null, text: l.trim(), vi: '' };
        const tRaw = l.time ?? l.start ?? l.timestamp ?? 0;
        const rawTime = typeof tRaw === 'number' ? Math.max(0, Math.floor(tRaw)) : (parseTimeStr(tRaw) ?? 0);
        const adjusted = (offsetShift > 0 && rawTime < offsetShift) ? rawTime + offsetShift : rawTime;
        return {
          time: adjusted,
          text: String(l.text || l.sentence || l.content || '').trim(),
          vi: String(l.vi || l.translation || '').trim()
        };
      }).filter(l => l.text);

      const rawMindmap = parsed.mindmap || parsed.mind_map || parsed.outline || [];
      const rawVocab = parsed.vocab || parsed.vocabulary || parsed.key_vocab || [];

      if (lines.length === 0 && rawVocab.length === 0 && rawMindmap.length === 0) {
        const snippet = rawText.replace(/\s+/g, ' ').slice(0, 180);
        throw new Error(`Model (${usedModel}) trả về dữ liệu trống hoặc sai định dạng. Thử lại nhé! [Phản hồi: ${snippet}]`);
      }

      if (parsed.title) document.getElementById('m-title').value = parsed.title;
      if (parsed.category) document.getElementById('m-category').value = parsed.category;
      document.getElementById('m-transcript').value = formatLinesToRaw(lines);
      updateParsePreview();

      pendingAiData = {
        mindmap: Array.isArray(rawMindmap) ? rawMindmap : [],
        mindmapTakeaway: parsed.mindmapTakeaway || parsed.takeaway || '',
        vocab: Array.isArray(rawVocab) ? rawVocab : [],
        translation: parsed.translation || '',
        analysis: parsed.analysis || null,
        lineTranslations: lines.map(l => l.vi || ''),
        aiGenerated: true
      };

      document.getElementById('manual-details').open = true;
      const elapsed = Math.floor((Date.now() - startClock) / 1000);
      const analysisTag = pendingAiData.analysis ? ' + Dịch & Phản biện' : '';
      setAiStatus(`✅ Xong trong ${elapsed}s (${usedModel})! Đã lấy ${lines.length} câu song ngữ, ${pendingAiData.mindmap.length} Mindmap, ${pendingAiData.vocab.length} từ vựng${analysisTag}!`, 'ok');
      showToast('🎉 Đã bóc xong trọn bộ học & phản biện!');
    } catch (err) {
      if (!userCancelledFetch) setAiStatus(`❌ Lỗi: ${err.message}`, 'err');
    } finally {
      clearInterval(elapsedTimer);
      activeAbortController = null;
      btn.disabled = false;
      cancelBtn.classList.add('hidden');
      btn.innerHTML = `<span>✨ Lấy Transcript, Mindmap & Từ vựng</span>`;
    }
  };

  // --- Add / Edit YouTube Modal ---
  window.openAddModal = function () {
    editingLessonId = null;
    pendingAiData = null;
    document.getElementById('modal-title').textContent = 'Thêm video YouTube bất kỳ';
    document.getElementById('yt-form').reset();
    document.getElementById('m-category').value = 'YouTube Study';
    document.getElementById('m-preview').classList.add('hidden');
    document.getElementById('ai-fetch-status').classList.add('hidden');
    document.getElementById('manual-details').open = false;
    updateParsePreview();
    document.getElementById('yt-modal').classList.remove('hidden');
    toggleSidebar(false);
  };

  window.openEditModal = function () {
    const lesson = customLessons.find(l => l.id === currentLessonId);
    if (!lesson) return;
    editingLessonId = lesson.id;
    pendingAiData = (lesson.mindmap?.length || lesson.vocab?.length || lesson.analysis || lesson.translation)
      ? {
          mindmap: lesson.mindmap || [],
          mindmapTakeaway: lesson.mindmapTakeaway || '',
          vocab: lesson.vocab || [],
          translation: lesson.translation || '',
          analysis: lesson.analysis || null,
          lineTranslations: (lesson.lines || []).map(l => l.vi || ''),
          aiGenerated: !!lesson.aiGenerated
        }
      : null;
    document.getElementById('modal-title').textContent = 'Chỉnh sửa bài học YouTube';
    document.getElementById('m-url').value = lesson.sourceUrl || lesson.videoId;
    document.getElementById('m-title').value = lesson.title;
    document.getElementById('m-category').value = lesson.category || 'YouTube Study';
    document.getElementById('m-transcript').value = lesson.rawTranscript || formatLinesToRaw(lesson.lines);
    document.getElementById('ai-fetch-status').classList.add('hidden');
    document.getElementById('manual-details').open = true;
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
      showToast(`✓ Đã nạp "${file.name}"`);
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  window.updateParsePreview = function () {
    const raw = document.getElementById('m-transcript').value;
    const parsed = parseTranscript(raw);
    const badge = document.getElementById('parse-badge');
    const status = document.getElementById('parse-status');
    badge.textContent = `${parsed.length} dòng`;
    if (!raw.trim()) {
      status.textContent = 'Chưa có transcript (có thể bấm nút Gemini ở trên để tự kéo).';
      return;
    }
    const withTs = parsed.filter(p => p.time !== null).length;
    status.textContent = withTs > 0
      ? `✓ Nhận diện ${parsed.length} câu (${withTs} câu có timestamp click-to-seek).`
      : `✓ Nhận diện ${parsed.length} đoạn văn bản.`;
  };

  window.saveYouTubeLesson = async function (e) {
    e.preventDefault();
    const videoId = extractYouTubeId(document.getElementById('m-url').value.trim());
    if (!videoId) return showToast('⚠️ Link YouTube chưa hợp lệ!');

    let title = document.getElementById('m-title').value.trim();
    if (!title) {
      try {
        const o = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`).then(r => r.json());
        title = o.title || `YouTube Lesson (${videoId})`;
      } catch {
        title = `YouTube Lesson (${videoId})`;
      }
    }

    const category = document.getElementById('m-category').value.trim() || 'YouTube Study';
    const rawTranscript = document.getElementById('m-transcript').value;
    const rawParsedLines = parseTranscript(rawTranscript);
    const lineVi = pendingAiData?.lineTranslations || [];
    const lines = rawParsedLines.map((l, i) => ({
      ...l,
      vi: (lineVi.length === rawParsedLines.length ? lineVi[i] : (l.vi || ''))
    }));
    const id = editingLessonId || `yt-${videoId}-${Date.now()}`;

    const lessonObj = {
      id,
      builtIn: false,
      mediaType: 'youtube',
      videoId,
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      title,
      subtitle: `${lines.length} câu • ${pendingAiData?.aiGenerated ? 'Gemini AI Parsed' : 'YouTube Embedded'}`,
      category,
      rawTranscript,
      lines,
      plainText: lines.map(l => l.text).join(' '),
      translation: pendingAiData?.translation || '',
      analysis: pendingAiData?.analysis || null,
      mindmap: pendingAiData?.mindmap || [],
      mindmapTakeaway: pendingAiData?.mindmapTakeaway || '',
      vocab: pendingAiData?.vocab || [],
      aiGenerated: Boolean(pendingAiData?.aiGenerated)
    };

    if (editingLessonId) {
      const idx = customLessons.findIndex(l => l.id === editingLessonId);
      if (idx !== -1) customLessons[idx] = lessonObj;
      if (typeof window.invalidateLessonQuiz === 'function') window.invalidateLessonQuiz(editingLessonId);
    } else {
      customLessons.unshift(lessonObj);
    }

    saveJSON(STORAGE_KEYS.customLessons, customLessons);
    pendingAiData = null;
    closeModal();
    currentTab = 'transcript';
    selectLesson(id);
    showToast(editingLessonId ? '✓ Đã cập nhật bài học!' : '🎉 Đã lưu bài học YouTube mới!');
  };

  window.deleteCurrentLesson = function () {
    const lesson = customLessons.find(l => l.id === currentLessonId);
    if (!lesson) return;
    if (!confirm(`Xóa "${lesson.title}" khỏi thư viện?`)) return;
    customLessons = customLessons.filter(l => l.id !== currentLessonId);
    if (typeof window.invalidateLessonQuiz === 'function') window.invalidateLessonQuiz(currentLessonId);
    saveJSON(STORAGE_KEYS.customLessons, customLessons);
    selectLesson(customLessons[0]?.id || '');
    showToast('Đã xóa bài học.');
  };

  // --- Export / Import JSON ---
  window.exportData = function () {
    const payload = {
      version: 2,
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
    showToast('✓ Đã xuất file backup JSON!');
  };

  window.importData = function (e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (data.videoId && data.title) {
          const id = data.id || `yt-${data.videoId}-${Date.now()}`;
          customLessons.unshift({
            ...data,
            id,
            builtIn: false,
            mediaType: 'youtube',
            sourceUrl: data.sourceUrl || `https://www.youtube.com/watch?v=${data.videoId}`,
            subtitle: `${(data.lines || []).length} câu • Imported`,
            plainText: (data.lines || []).map(l => l.text).join(' ')
          });
          saveJSON(STORAGE_KEYS.customLessons, customLessons);
          selectLesson(id);
          showToast(`✓ Đã import "${data.title}"!`);
        } else if (data.customLessons || data.userVocab || data.lessonNotes) {
          if (Array.isArray(data.customLessons)) {
            const ids = new Set(customLessons.map(l => l.id));
            data.customLessons.forEach(l => { if (!ids.has(l.id)) customLessons.push(l); });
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
          showToast('✓ Đã khôi phục backup JSON!');
        } else {
          showToast('⚠️ File JSON không đúng định dạng.');
        }
      } catch {
        showToast('⚠️ Lỗi đọc file JSON!');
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

  // --- Global Events & Keyboard Shortcuts ---
  document.getElementById('audio-speed-control').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    audioEl.playbackRate = val;
    document.getElementById('audio-speed-display').textContent = val.toFixed(2) + 'x';
  });

  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (e.code === 'Escape') {
      closeModal();
      closeSettingsModal();
      closeVocabBankModal();
      closeCoachModal();
      closeUsageModal();
      toggleChatDrawer(false);
      closeLightbox();
      tooltip.style.display = 'none';
      return;
    }
    if (['input', 'textarea', 'select'].includes(tag)) return;
    const lesson = getLessonById(currentLessonId);
    if (e.code === 'Space' && tag !== 'button') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      seekRelative(-5);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      seekRelative(5);
    } else if (e.key.toLowerCase() === 'r' && lesson.mediaType === 'youtube') {
      replayActiveLine();
    } else if (e.key.toLowerCase() === 'l' && lesson.mediaType === 'youtube') {
      toggleLoopLine(activeLineIdx >= 0 ? activeLineIdx : 0);
    }
  });

  // --- Master Vocabulary Notebook (Global Vocab Bank) ---
  let vbFilter = 'all';

  function getMasterVocabList() {
    const items = [];
    // 1. ALL user-saved words across every lesson ID (including old removed built-in IDs!)
    Object.entries(userVocab || {}).forEach(([lessonKey, arr]) => {
      const lesson = getAllLessons().find(l => l.id === lessonKey);
      const sourceLabel = lesson ? lesson.title : (lessonKey === 'global' ? 'Ghi chú riêng' : `Đã lưu (${lessonKey})`);
      (arr || []).forEach((v, idx) => {
        items.push({ ...v, origin: 'saved', lessonKey, idx, source: sourceLabel });
      });
    });
    // 2. Vocab extracted from user's YouTube lessons
    (customLessons || []).forEach(l => {
      (l.vocab || []).forEach(v => {
        items.push({ ...v, origin: 'youtube', source: l.title });
      });
    });
    // 3. Restored Macro Economics Vocabulary Bank (37 curated terms)
    (window.DEFAULT_VOCAB_BANK || []).forEach(v => {
      items.push({ ...v, origin: 'macro', source: v.source || 'Macro Economics' });
    });
    return items;
  }

  window.openVocabBankModal = function () {
    document.getElementById('vocab-bank-modal').classList.remove('hidden');
    renderVocabBank();
  };

  window.closeVocabBankModal = function () {
    document.getElementById('vocab-bank-modal').classList.add('hidden');
  };

  window.setVbFilter = function (f) {
    vbFilter = f;
    renderVocabBank();
  };

  window.renderVocabBank = function () {
    const q = (document.getElementById('vb-search').value || '').toLowerCase().trim();
    const all = getMasterVocabList();

    ['all', 'saved', 'macro', 'youtube'].forEach(k => {
      const btn = document.getElementById(`vbf-${k}`);
      if (!btn) return;
      btn.className = k === vbFilter
        ? 'vbf-btn px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap bg-slate-900 dark:bg-indigo-600 text-white'
        : 'vbf-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300';
    });

    const filtered = all.filter(item => {
      if (vbFilter !== 'all' && item.origin !== vbFilter) return false;
      if (!q) return true;
      return (item.term || '').toLowerCase().includes(q)
        || (item.meaning || '').toLowerCase().includes(q)
        || (item.context || '').toLowerCase().includes(q)
        || (item.source || '').toLowerCase().includes(q);
    });

    document.getElementById('vb-total-count').textContent = filtered.length;
    const tbody = document.getElementById('vb-tbody');

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="py-10 text-center text-xs text-slate-400">Không tìm thấy từ vựng phù hợp.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map(item => `
      <tr class="hover:bg-indigo-50/40 dark:hover:bg-slate-800/60 transition-colors">
        <td class="py-2.5 px-3 font-semibold text-indigo-700 dark:text-indigo-300">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span>${escapeHtml(item.term)}</span>
            <button data-word="${escapeHtml(item.term)}" onclick="speakWord(this.dataset.word)" class="text-slate-400 hover:text-indigo-600 p-0.5" title="Nghe đọc">🔊</button>
            ${item.origin === 'saved' ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 font-bold">Saved</span>` : ''}
            ${item.origin === 'macro' ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-bold">Macro</span>` : ''}
          </div>
        </td>
        <td class="py-2.5 px-3 font-mono text-xs text-slate-500 dark:text-slate-400">${escapeHtml(item.ipa || '—')}</td>
        <td class="py-2.5 px-3 text-emerald-700 dark:text-emerald-400 font-medium">${escapeHtml(item.meaning)}</td>
        <td class="py-2.5 px-3 text-xs text-slate-500 dark:text-slate-400 hidden md:table-cell">
          <p class="italic">${escapeHtml(item.context || '—')}</p>
          <p class="text-[10px] text-slate-400 mt-0.5">${escapeHtml(item.source || '')}</p>
        </td>
        <td class="py-2.5 px-2 text-right">
          ${item.origin === 'saved' ? `<button onclick="removeGlobalVocab('${escapeHtml(item.lessonKey)}', ${item.idx})" class="text-slate-400 hover:text-rose-500 text-xs" title="Xóa">✕</button>` : ''}
        </td>
      </tr>
    `).join('');
  };

  window.submitGlobalVocab = function (e) {
    e.preventDefault();
    const term = document.getElementById('gv-term').value.trim();
    const ipa = document.getElementById('gv-ipa').value.trim();
    const meaning = document.getElementById('gv-meaning').value.trim();
    const context = document.getElementById('gv-context').value.trim();
    if (!term || !meaning) return;
    if (!userVocab.global) userVocab.global = [];
    userVocab.global.unshift({ term, ipa, meaning, context });
    saveJSON(STORAGE_KEYS.userVocab, userVocab);
    e.target.reset();
    renderVocabBank();
    showToast(`✓ Đã thêm "${term}" vào Sổ từ vựng!`);
  };

  window.removeGlobalVocab = function (lessonKey, idx) {
    if (!userVocab[lessonKey]) return;
    userVocab[lessonKey].splice(idx, 1);
    saveJSON(STORAGE_KEYS.userVocab, userVocab);
    renderVocabBank();
    if (currentLessonId === lessonKey) renderVocab(getLessonById(currentLessonId));
  };

  // --- Speaking & Body Language AI Coach (v3.2) ---
  const COACH_HISTORY_KEY = 'sh_coach_history_v1';
  let coachMode = 'video';
  let coachStream = null;
  let coachRecorder = null;
  let coachChunks = [];
  let coachBlob = null;
  let coachObjectUrl = null;
  let coachTimerInt = null;
  let coachStartTs = 0;
  let coachAbort = null;
  let coachCancelled = false;
  let coachHistory = loadJSON(COACH_HISTORY_KEY, []);

  function setCoachStatus(msg, tone = 'info') {
    const el = document.getElementById('coach-status');
    el.classList.remove('hidden');
    el.textContent = msg;
    const map = {
      info: 'text-[11px] font-medium px-3 py-2 rounded-lg bg-indigo-100/80 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200',
      ok: 'text-[11px] font-semibold px-3 py-2 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300',
      err: 'text-[11px] font-medium px-3 py-2 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
    };
    el.className = map[tone] || map.info;
  }

  function stopCoachTracks() {
    if (coachStream) {
      coachStream.getTracks().forEach(t => t.stop());
      coachStream = null;
    }
    const lv = document.getElementById('coach-live-video');
    lv.srcObject = null;
    lv.classList.add('hidden');
  }

  function clearCoachMediaUrl() {
    if (coachObjectUrl) {
      URL.revokeObjectURL(coachObjectUrl);
      coachObjectUrl = null;
    }
  }

  function pickSupportedMime(isVideo) {
    const candidates = isVideo
      ? ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4']
      : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
    if (typeof MediaRecorder === 'undefined') return '';
    return candidates.find(m => MediaRecorder.isTypeSupported(m)) || '';
  }

  function formatCoachTimer(ms) {
    const s = Math.floor(ms / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  // --- 5-Question Topic Packs for Speaking Coach ---
  const COACH_QUESTION_PACKS = [
    {
      id: 'vn-boom',
      label: '🇻🇳 Vietnam Boom (5)',
      questions: [
        { en: 'Why is Vietnam called the prime beneficiary of the China Plus One strategy?', vi: 'Tại sao VN là bên hưởng lợi số 1 từ China Plus One?' },
        { en: 'Foreigners see Vietnam as booming, but growth is concentrated in manufacturing. Is the average consumer actually benefiting?', vi: 'Dân thường có thực sự hưởng lợi từ tăng trưởng sản xuất?' },
        { en: 'What is the difference between FDI and FII, and why does it matter for the stock market?', vi: 'Phân biệt FDI và FII, tác động lên chứng khoán ra sao?' },
        { en: 'Can Vietnam move beyond cheap assembly into high-value semiconductors? What are the biggest bottlenecks?', vi: 'VN có vượt khỏi gia công giá rẻ sang bán dẫn được không?' },
        { en: 'If infrastructure like Long Thanh Airport finishes on time, how will it change Vietnam’s competitiveness?', vi: 'Hạ tầng như sân bay Long Thành giúp VN cạnh tranh thế nào?' }
      ]
    },
    {
      id: 'property',
      label: '🏠 Property (5)',
      questions: [
        { en: 'Is it a good time for young people in Vietnam to get on the property ladder without family support?', vi: 'Người trẻ có nên mua nhà lần đầu khi thiếu hỗ trợ gia đình?' },
        { en: 'Should the government strictly regulate real estate speculators to protect genuine buyers?', vi: 'Có nên siết chặt đầu cơ BĐS để bảo vệ người mua ở thực?' },
        { en: 'Do you prefer renting long-term and investing the difference in stocks, or taking on a mortgage?', vi: 'Bạn chọn thuê nhà + đầu tư cổ phiếu hay vay mua nhà?' },
        { en: 'How do wildly fluctuating interest rates affect your personal housing plan?', vi: 'Lãi suất biến động mạnh ảnh hưởng kế hoạch mua nhà thế nào?' },
        { en: 'Why do Vietnamese families traditionally trust real estate and gold over stocks?', vi: 'Vì sao người Việt chuộng nhà đất & vàng hơn cổ phiếu?' }
      ]
    },
    {
      id: 'stocks-macro',
      label: '📈 Stocks & USD (5)',
      questions: [
        { en: 'When valuations drop to crisis levels due to foreign selling, is it a buying opportunity or a warning sign?', vi: 'Định giá rẻ vì khối ngoại bán ròng là cơ hội hay cảnh báo?' },
        { en: 'Why can a booming economy diverge from a flat stock market?', vi: 'Vì sao kinh tế tăng mạnh nhưng chứng khoán đi ngang?' },
        { en: 'If the US dollar stays strong, how should a Vietnamese investor allocate capital across asset classes?', vi: 'USD mạnh thì nhà đầu tư VN nên phân bổ tài sản ra sao?' },
        { en: 'Do retail investors stand a chance against massive foreign funds, or should they just buy index funds?', vi: 'Nhỏ lẻ đấu lại quỹ ngoại nổi không hay nên mua quỹ chỉ số?' },
        { en: 'What does "never put all your eggs in one basket" look like in your real portfolio?', vi: 'Đa dạng hóa danh mục thực tế của bạn gồm những gì?' }
      ]
    },
    {
      id: 'career-ai',
      label: '💼 Career & AI (5)',
      questions: [
        { en: 'Which parts of your daily job can AI automate right now, and where do humans still win?', vi: 'Phần việc nào AI làm được ngay và phần nào con người vẫn thắng?' },
        { en: 'Should young professionals chase a higher salary today or invest time learning rare skills for 5 years later?', vi: 'Nên tối ưu lương cao ngay hay học kỹ năng hiếm cho 5 năm tới?' },
        { en: 'What is one financial mistake people earning 20–30 million VND often fall into?', vi: 'Sai lầm tài chính phổ biến của người lương 20–30 triệu?' },
        { en: 'How do you define Financial Independence (FIRE) for yourself in Vietnam?', vi: 'Bạn định nghĩa tự do tài chính (FIRE) tại VN như thế nào?' },
        { en: 'In a layoff risk environment, what is your smartest backup plan?', vi: 'Khi rủi ro mất việc cao, kế hoạch dự phòng thông minh nhất là gì?' }
      ]
    }
  ];

  let activeCoachPackId = 'vn-boom';
  let selectedCoachQuestion = '';

  function getCoachPacks() {
    const packs = [...COACH_QUESTION_PACKS];
    const lesson = getLessonById(currentLessonId);
    if (lesson) {
      const lessonQs = [];
      if (Array.isArray(lesson.coachQuestions) && lesson.coachQuestions.length) {
        lesson.coachQuestions.forEach(q => lessonQs.push(q));
      } else if (Array.isArray(lesson.analysis?.criticalQuestions) && lesson.analysis.criticalQuestions.length) {
        lesson.analysis.criticalQuestions.forEach(q => {
          lessonQs.push({
            en: typeof q === 'string' ? q : (q.questionEn || q.questionVi || ''),
            vi: typeof q === 'string' ? '' : (q.questionVi || '')
          });
        });
      }
      if (lessonQs.length) {
        packs.unshift({
          id: 'current-lesson',
          label: `🎬 Video hiện tại (${lessonQs.length})`,
          questions: lessonQs
        });
      }
    }
    return packs;
  }

  window.selectCoachPack = function (packId) {
    activeCoachPackId = packId;
    renderCoachQuestions();
  };

  window.pickCoachQuestion = function (enText) {
    selectedCoachQuestion = enText;
    document.getElementById('coach-topic').value = enText;
    renderCoachQuestions();
    showToast('✓ Đã chọn câu hỏi — bấm Bắt đầu quay / ghi âm nha!');
  };

  function renderCoachQuestions() {
    const packs = getCoachPacks();
    if (!packs.some(p => p.id === activeCoachPackId)) {
      activeCoachPackId = packs[0].id;
    }
    const activePack = packs.find(p => p.id === activeCoachPackId) || packs[0];

    document.getElementById('coach-topic-pills').innerHTML = packs.map(p => `
      <button type="button" onclick="selectCoachPack('${escapeHtml(p.id)}')"
        class="px-2.5 py-1 rounded-lg text-[10px] font-bold whitespace-nowrap transition-all ${
          p.id === activePack.id
            ? 'bg-indigo-600 text-white shadow-sm'
            : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
        }">${escapeHtml(p.label)}</button>
    `).join('');

    document.getElementById('coach-questions-list').innerHTML = activePack.questions.map((q, i) => {
      const selected = selectedCoachQuestion === q.en;
      return `
        <div class="flex items-start gap-1.5 p-2 rounded-lg border transition-all ${
          selected
            ? 'bg-indigo-100/90 dark:bg-indigo-900/50 border-indigo-400 dark:border-indigo-600'
            : 'bg-white dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 hover:border-indigo-300'
        }">
          <button type="button" data-q="${escapeHtml(q.en)}" onclick="pickCoachQuestion(this.dataset.q)" class="flex-1 text-left">
            <p class="text-[11px] font-semibold text-slate-800 dark:text-slate-100 leading-snug">${i + 1}. ${escapeHtml(q.en)}</p>
            ${q.vi ? `<p class="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">${escapeHtml(q.vi)}</p>` : ''}
          </button>
          <button type="button" data-word="${escapeHtml(q.en)}" onclick="speakWord(this.dataset.word)" class="flex-none text-xs text-slate-400 hover:text-indigo-600 p-0.5" title="Nghe câu hỏi">🔊</button>
        </div>
      `;
    }).join('');
  }

  window.generate5QuestionsForLesson = async function () {
    const lesson = customLessons.find(l => l.id === currentLessonId);
    if (!lesson) return showToast('Hãy mở 1 video YouTube của bạn trước để tạo 5 câu hỏi riêng!');
    const text = lesson.plainText || (lesson.lines || []).map(l => l.text).join(' ');
    if (!text.trim()) return showToast('Video này chưa có transcript!');
    const apiKey = getGeminiKey();
    if (!apiKey) { openSettingsModal(); return showToast('Hãy cài Gemini API Key trước!'); }

    const btn = document.getElementById('gen-5q-btn');
    btn.disabled = true;
    btn.textContent = '⏳ Đang tạo...';
    try {
      const schema = {
        type: 'OBJECT',
        required: ['questions'],
        properties: {
          questions: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: ['en', 'vi'],
              properties: { en: { type: 'STRING' }, vi: { type: 'STRING' } }
            }
          }
        }
      };
      const prompt = `Create EXACTLY 5 engaging IELTS/Debate speaking questions based on this video "${lesson.title}" for a Vietnamese learner.
Mix: 1 summary question, 1 opinion question, 1 Vietnam-context application, 1 critical challenge/counter-argument, 1 takeaway question.
Transcript: ${text.slice(0, 6000)}`;
      const models = [...new Set([getGeminiModel(), 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.5-flash'])];
      let resData = null;
      for (const m of models) {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.4 }
          })
        });
        if (res.ok) { resData = await res.json(); recordTokenUsage('Tạo 5 câu Debate', m, resData?.usageMetadata); break; }
      }
      if (!resData) throw new Error('Model đang quá tải.');
      const parsed = extractJsonFromText(resData.candidates[0].content.parts.map(p => p.text || '').join(''));
      lesson.coachQuestions = (parsed.questions || []).slice(0, 5);
      saveJSON(STORAGE_KEYS.customLessons, customLessons);
      activeCoachPackId = 'current-lesson';
      renderCoachQuestions();
      showToast('✓ Đã tạo xong 5 câu hỏi Debate cho video này!');
    } catch (err) {
      showToast(`❌ ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ Tạo 5 câu cho video này';
    }
  };

  window.openCoachModal = function () {
    const lesson = getLessonById(currentLessonId);
    const topicEl = document.getElementById('coach-topic');
    if (lesson && lesson.coachQuestions?.length) {
      activeCoachPackId = 'current-lesson';
    } else if (lesson && lesson.analysis?.criticalQuestions?.length) {
      activeCoachPackId = 'current-lesson';
    }
    if (lesson && !topicEl.value.trim()) {
      topicEl.value = lesson.title;
    }
    renderCoachQuestions();
    setCoachMode(coachMode);
    renderCoachHistory();
    document.getElementById('coach-modal').classList.remove('hidden');
  };

  window.closeCoachModal = function () {
    if (coachRecorder && coachRecorder.state !== 'inactive') {
      coachRecorder.stop();
    }
    clearInterval(coachTimerInt);
    stopCoachTracks();
    document.getElementById('coach-rec-badge').classList.add('hidden');
    document.getElementById('coach-modal').classList.add('hidden');
  };

  window.setCoachMode = function (mode) {
    if (coachRecorder && coachRecorder.state === 'recording') {
      return showToast('Hãy dừng ghi hiện tại trước khi đổi chế độ!');
    }
    coachMode = mode;
    const vBtn = document.getElementById('coach-mode-video');
    const aBtn = document.getElementById('coach-mode-audio');
    vBtn.className = mode === 'video'
      ? 'py-2 rounded-lg text-xs font-bold transition-all bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 shadow-sm'
      : 'py-2 rounded-lg text-xs font-semibold transition-all text-slate-500 dark:text-slate-400';
    aBtn.className = mode === 'audio'
      ? 'py-2 rounded-lg text-xs font-bold transition-all bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
      : 'py-2 rounded-lg text-xs font-semibold transition-all text-slate-500 dark:text-slate-400';

    document.getElementById('coach-ph-icon').textContent = mode === 'video' ? '🎥' : '🎙️';
    document.getElementById('coach-ph-text').textContent = mode === 'video'
      ? 'Bấm "Bắt đầu quay" hoặc tải lên file video có sẵn'
      : 'Bấm "Bắt đầu ghi âm" hoặc tải lên file audio có sẵn';
    document.getElementById('coach-rec-btn').textContent = mode === 'video'
      ? '● Bắt đầu quay video'
      : '● Bắt đầu ghi âm';
    const camRow = document.getElementById('coach-cam-row');
    if (camRow) camRow.classList.toggle('hidden', mode !== 'video');
  };

  function pickPreferredRealCamera(cams) {
    if (!cams.length) return null;
    const isVirtualOrPhone = (label) => /phone|mobile|virtual|link to windows|droid|iriun|camo|obs|continuity|pixel|iphone|galaxy|samsung/i.test(label || '');
    const real = cams.find(c => /integrated|webcam|hd camera|facetime|built-in|usb/i.test(c.label || '') && !isVirtualOrPhone(c.label));
    if (real) return real;
    return cams.find(c => !isVirtualOrPhone(c.label)) || cams[0];
  }

  async function refreshCameraList(autoPickReal = false) {
    const sel = document.getElementById('coach-cam-select');
    if (!sel || !navigator.mediaDevices?.enumerateDevices) return null;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter(d => d.kind === 'videoinput');
      if (!cams.length) return null;
      const prev = sel.value;
      sel.innerHTML = cams.map((c, idx) =>
        `<option value="${escapeHtml(c.deviceId)}">📷 ${escapeHtml(c.label || `Camera ${idx + 1}`)}</option>`
      ).join('');
      const chosen = (prev && cams.some(c => c.deviceId === prev) && !autoPickReal)
        ? cams.find(c => c.deviceId === prev)
        : pickPreferredRealCamera(cams);
      if (chosen) sel.value = chosen.deviceId;
      return chosen || null;
    } catch { return null; }
  }

  function isVideoFrameBlack(videoEl) {
    try {
      if (!videoEl.videoWidth || !videoEl.videoHeight) return true;
      const cv = document.createElement('canvas');
      cv.width = 32; cv.height = 18;
      const ctx = cv.getContext('2d');
      ctx.drawImage(videoEl, 0, 0, 32, 18);
      const px = ctx.getImageData(0, 0, 32, 18).data;
      let total = 0;
      for (let i = 0; i < px.length; i += 4) total += px[i] + px[i+1] + px[i+2];
      const avg = total / (32 * 18 * 3);
      return avg < 3.5;
    } catch {
      return false;
    }
  }

  window.testCoachCamera = async function () {
    if (coachRecorder && coachRecorder.state === 'recording') return;
    if (!navigator.mediaDevices?.getUserMedia) {
      return setCoachStatus('⚠️ Trình duyệt không hỗ trợ camera — hãy mở bằng link https://!', 'err');
    }
    const selCamId = document.getElementById('coach-cam-select')?.value || '';
    const vConstraint = selCamId ? { deviceId: { exact: selCamId } } : true;
    try {
      stopCoachTracks();
      document.getElementById('coach-playback-video').classList.add('hidden');
      coachStream = await navigator.mediaDevices.getUserMedia({ video: vConstraint, audio: false });
      await refreshCameraList();
      const lv = document.getElementById('coach-live-video');
      lv.srcObject = coachStream;
      lv.muted = true;
      lv.classList.remove('hidden');
      document.getElementById('coach-placeholder').classList.add('hidden');
      await lv.play().catch(() => {});

      const vt = coachStream.getVideoTracks()[0];
      const label = vt?.label || 'Camera';
      setCoachStatus(`📷 Đang mở: ${label} — chờ 1 giây để kiểm tra khung hình...`, 'info');
      setTimeout(() => {
        if (!lv.srcObject) return;
        const w = lv.videoWidth, h = lv.videoHeight;
        if (!w || !h) {
          setCoachStatus(`⚠️ ${label}: chưa nhận được khung hình (0×0). Hãy kiểm tra nắp che cam hoặc phím tắt tắt camera trên bàn phím laptop (F8/Fn)!`, 'err');
        } else if (isVideoFrameBlack(lv)) {
          setCoachStatus(`⚠️ ${label} (${w}×${h}): hình đang ĐEN XÌ! Kiểm tra nắp gạt vật lý trên webcam hoặc nút tắt camera trên laptop nhé.`, 'err');
        } else {
          setCoachStatus(`✅ Camera OK! Đang thấy hình rõ (${label} • ${w}×${h}). Bấm "● Bắt đầu quay video" được luôn!`, 'ok');
        }
      }, 1200);
    } catch (err) {
      stopCoachTracks();
      setCoachStatus(`❌ Không mở được camera: ${err.name} — ${err.message}`, 'err');
    }
  };

  window.toggleCoachRecording = async function () {
    const recBtn = document.getElementById('coach-rec-btn');
    if (coachRecorder && coachRecorder.state === 'recording') {
      coachRecorder.stop();
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const insecureHint = location.protocol === 'file:'
        ? 'Bạn đang mở file trực tiếp (file://). Hãy mở bằng link https://louisldt311-ctrl.github.io/english-shadowing-hub/ mới bật được camera!'
        : 'Trình duyệt không hỗ trợ ghi trực tiếp — hãy dùng nút "📱 Cam máy" hoặc "📤 Upload file"!';
      return setCoachStatus(`⚠️ ${insecureHint}`, 'err');
    }

    const isVideo = coachMode === 'video';
    try {
      stopCoachTracks();
      clearCoachMediaUrl();
      coachBlob = null;
      document.getElementById('coach-playback-video').classList.add('hidden');
      document.getElementById('coach-playback-audio').classList.add('hidden');
      document.getElementById('coach-dl-btn').classList.add('hidden');
      document.getElementById('coach-analyze-btn').disabled = true;

      // Progressive getUserMedia fallback + AUTO-AVOID Phone Link / Virtual Camera!
      if (isVideo) {
        let selCamId = document.getElementById('coach-cam-select')?.value || '';
        // If user hasn't picked a specific camera yet, try discovering & selecting real Integrated Webcam
        if (!selCamId) {
          const detected = await refreshCameraList(true);
          if (detected && detected.label && !/phone|mobile|virtual|link to windows/i.test(detected.label)) {
            selCamId = detected.deviceId;
          }
        }
        const baseVid = selCamId ? { deviceId: { exact: selCamId } } : { facingMode: 'user' };
        const attempts = [
          { audio: { echoCancellation: true, noiseSuppression: true }, video: { ...baseVid, width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 18 } } },
          { audio: true, video: baseVid },
          { audio: true, video: true },
          { audio: false, video: true }
        ];
        let lastMediaErr = null;
        for (const c of attempts) {
          try {
            coachStream = await navigator.mediaDevices.getUserMedia(c);
            if (!c.audio) showToast('⚠️ Không mở được mic — đang quay video không tiếng.');
            break;
          } catch (e) {
            lastMediaErr = e;
            if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError') throw e;
          }
        }
        if (!coachStream) throw lastMediaErr || new Error('Không khởi tạo được camera.');

        // If labels were hidden before permission and Chrome picked a Phone Link / Virtual camera, auto-switch to real webcam!
        const firstTrackLabel = coachStream.getVideoTracks()[0]?.label || '';
        const bestCam = await refreshCameraList(!selCamId);
        if (!selCamId && bestCam && bestCam.deviceId && /phone|mobile|virtual|link to windows/i.test(firstTrackLabel) && bestCam.label !== firstTrackLabel) {
          coachStream.getVideoTracks().forEach(t => t.stop());
          try {
            coachStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { deviceId: { exact: bestCam.deviceId } } });
            showToast(`📷 Đã tự chuyển từ camera điện thoại sang ${bestCam.label}!`);
          } catch { /* keep fallback */ }
        }
      } else {
        try {
          coachStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
        } catch (e) {
          if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError') throw e;
          coachStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        }
      }

      if (isVideo) {
        const lv = document.getElementById('coach-live-video');
        lv.srcObject = coachStream;
        lv.muted = true;
        lv.classList.remove('hidden');
        document.getElementById('coach-placeholder').classList.add('hidden');
        await lv.play().catch(() => {});

        const vt = coachStream.getVideoTracks()[0];
        if (!vt || vt.readyState !== 'live') {
          setCoachStatus('⚠️ Không có luồng hình ảnh từ camera — chỉ thu được tiếng!', 'err');
        } else {
          setCoachStatus(`🔴 Đang quay: ${vt.label || 'Camera'} • Mic: ${coachStream.getAudioTracks().length ? 'OK' : 'Không'}`, 'info');
          setTimeout(() => {
            if (coachRecorder && coachRecorder.state === 'recording' && isVideoFrameBlack(lv)) {
              setCoachStatus('⚠️ Hình ảnh từ camera đang ĐEN XÌ! Kiểm tra nắp gạt webcam, phím tắt camera laptop (F8/Fn), hoặc đổi camera ở menu bên trên nhé!', 'err');
            }
          }, 1500);
        }
      } else {
        document.getElementById('coach-placeholder').classList.remove('hidden');
        document.getElementById('coach-ph-icon').textContent = '🎙️';
        document.getElementById('coach-ph-text').textContent = 'Đang ghi âm... nói rõ ràng vào mic nha!';
      }

      // Safe MediaRecorder constructor fallback across Chrome / Edge / Safari iOS
      const mimeType = pickSupportedMime(isVideo);
      coachChunks = [];
      let recorderErr = null;
      const optionTries = [];
      if (mimeType) {
        optionTries.push(isVideo ? { mimeType, videoBitsPerSecond: 380000, audioBitsPerSecond: 48000 } : { mimeType, audioBitsPerSecond: 48000 });
        optionTries.push({ mimeType });
      }
      optionTries.push(undefined);

      coachRecorder = null;
      for (const opts of optionTries) {
        try {
          coachRecorder = opts ? new MediaRecorder(coachStream, opts) : new MediaRecorder(coachStream);
          break;
        } catch (re) {
          recorderErr = re;
        }
      }
      if (!coachRecorder) throw recorderErr || new Error('Trình duyệt không hỗ trợ MediaRecorder.');

      coachRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) coachChunks.push(ev.data);
      };
      coachRecorder.onstop = () => {
        clearInterval(coachTimerInt);
        document.getElementById('coach-rec-badge').classList.add('hidden');
        stopCoachTracks();

        const rawMime = coachRecorder.mimeType || mimeType || (isVideo ? 'video/webm' : 'audio/webm');
        coachBlob = new Blob(coachChunks, { type: rawMime.split(';')[0] });
        loadCoachBlobPreview(coachBlob);

        recBtn.textContent = isVideo ? '● Quay lại' : '● Ghi lại';
        recBtn.className = 'flex-1 py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm transition-all';
      };

      try {
        coachRecorder.start(500);
      } catch {
        coachRecorder.start();
      }
      coachStartTs = Date.now();
      document.getElementById('coach-rec-badge').classList.remove('hidden');
      document.getElementById('coach-timer').textContent = '00:00';
      coachTimerInt = setInterval(() => {
        document.getElementById('coach-timer').textContent = formatCoachTimer(Date.now() - coachStartTs);
      }, 250);

      recBtn.textContent = '⏹ Dừng & Xem lại';
      recBtn.className = 'flex-1 py-2.5 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-sm transition-all';
      if (!isVideo) document.getElementById('coach-status').classList.add('hidden');
    } catch (err) {
      stopCoachTracks();
      let friendly = err.message || String(err);
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        friendly = 'Trình duyệt đang chặn quyền Camera/Mic! Bấm biểu tượng ổ khóa 🔒 cạnh thanh địa chỉ → Cho phép Camera & Micro → tải lại trang.';
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        friendly = 'Không tìm thấy Camera/Micro trên thiết bị! Bạn có thể chuyển sang "🎙️ Ghi âm" hoặc bấm "📤 Upload file".';
      } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
        friendly = 'Camera đang bị ứng dụng khác (Zoom, Teams, Zalo, tab khác...) chiếm dụng! Hãy tắt app đó rồi thử lại.';
      }
      setCoachStatus(`❌ Không quay được: ${friendly}`, 'err');
    }
  };

  function loadCoachBlobPreview(blob) {
    clearCoachMediaUrl();
    coachObjectUrl = URL.createObjectURL(blob);
    const isVid = (blob.type || '').startsWith('video/');
    const pv = document.getElementById('coach-playback-video');
    const pa = document.getElementById('coach-playback-audio');
    const ph = document.getElementById('coach-placeholder');

    if (isVid) {
      pv.src = coachObjectUrl;
      pv.load();
      pv.classList.remove('hidden');
      pa.classList.add('hidden');
      ph.classList.add('hidden');
    } else {
      pa.src = coachObjectUrl;
      pa.classList.remove('hidden');
      pv.classList.add('hidden');
      ph.classList.remove('hidden');
      document.getElementById('coach-ph-icon').textContent = '🎧';
      document.getElementById('coach-ph-text').textContent = 'Đã thu xong audio! Nghe lại bên dưới hoặc bấm Phân tích.';
    }

    const sizeMb = (blob.size / (1024 * 1024)).toFixed(2);
    document.getElementById('coach-dl-btn').classList.remove('hidden');
    document.getElementById('coach-analyze-btn').disabled = false;
    if (blob.size > 18 * 1024 * 1024) {
      setCoachStatus(`⚠️ File hơi nặng (${sizeMb} MB > 18 MB). Nên quay ngắn hơn (≤ 2 phút) hoặc dùng chế độ Ghi âm để tránh lỗi vượt giới hạn API!`, 'err');
    } else {
      setCoachStatus(`✓ Sẵn sàng phân tích (${sizeMb} MB • ${isVid ? 'Video + Body Language' : 'Audio Speaking'}).`, 'ok');
    }
  }

  window.handleCoachFileUpload = function (e) {
    const file = e.target.files[0];
    if (!file) return;
    stopCoachTracks();
    const isVid = (file.type || '').startsWith('video/');
    setCoachMode(isVid ? 'video' : 'audio');
    coachBlob = file;
    loadCoachBlobPreview(file);
    e.target.value = '';
  };

  window.downloadCoachMedia = function () {
    if (!coachBlob || !coachObjectUrl) return;
    const ext = (coachBlob.type || '').includes('mp4') ? 'mp4' : ((coachBlob.type || '').includes('mpeg') ? 'mp3' : 'webm');
    const a = document.createElement('a');
    a.href = coachObjectUrl;
    a.download = `speaking-practice-${new Date().toISOString().slice(0, 10)}.${ext}`;
    a.click();
  };

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error('Không đọc được dữ liệu file.'));
      reader.readAsDataURL(blob);
    });
  }

  window.cancelCoachAnalysis = function () {
    coachCancelled = true;
    if (coachAbort) coachAbort.abort();
    document.getElementById('coach-cancel-btn').classList.add('hidden');
    setCoachStatus('⏹ Đã hủy phân tích.', 'info');
  };

  window.analyzeCoachRecording = async function () {
    if (!coachBlob) return showToast('Hãy quay video, ghi âm hoặc tải file trước!');
    if (coachBlob.size > 19 * 1024 * 1024) {
      return setCoachStatus('⚠️ File lớn hơn 19 MB — vượt giới hạn gửi trực tiếp của trình duyệt. Hãy cắt ngắn ≤ 2 phút hoặc chuyển sang Ghi âm!', 'err');
    }
    const apiKey = getGeminiKey();
    if (!apiKey) {
      openSettingsModal();
      showToast('Hãy dán Gemini API Key trước nha!');
      return;
    }

    const isVideo = (coachBlob.type || '').startsWith('video/');
    const cleanMime = (coachBlob.type || (isVideo ? 'video/webm' : 'audio/webm')).split(';')[0];
    const topic = document.getElementById('coach-topic').value.trim();

    const btn = document.getElementById('coach-analyze-btn');
    const cancelBtn = document.getElementById('coach-cancel-btn');
    btn.disabled = true;
    cancelBtn.classList.remove('hidden');
    coachCancelled = false;
    setCoachStatus('⏳ Đang mã hóa file và gửi tới Gemini...', 'info');

    try {
      const b64 = await blobToBase64(coachBlob);
      const bodyPrompt = `You are a strict yet encouraging IELTS 9.0 Speaking Coach & Body Language Expert helping a Vietnamese learner.
${topic ? `Practice topic/question: "${topic}"` : 'Analyze the speaker honestly based on what they say.'}
${isVideo ? 'Analyze BOTH spoken English AND on-camera Body Language (eye contact with camera, posture, hand gestures, facial expression, confidence).' : 'Audio-only recording: analyze spoken English thoroughly. Set bodyLanguage.score to 0 and explain briefly that it is audio-only.'}

Be super specific: quote actual mispronounced words, actual grammar mistakes, real filler words, and write a natural polished "improvedVersion" (Pro Version) that preserves the learner's original ideas.
Explain feedback in natural Vietnamese while keeping English examples accurate.`;

      const schema = {
        type: 'OBJECT',
        required: ['overallBand', 'summary', 'transcript', 'pronunciation', 'grammar', 'vocabulary', 'structure', 'bodyLanguage'],
        properties: {
          overallBand: { type: 'STRING' },
          summary: { type: 'STRING' },
          transcript: { type: 'STRING' },
          pronunciation: {
            type: 'OBJECT',
            required: ['score', 'strengths', 'issues'],
            properties: {
              score: { type: 'STRING' },
              strengths: { type: 'STRING' },
              issues: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  required: ['word', 'heard', 'fix', 'tip'],
                  properties: {
                    word: { type: 'STRING' },
                    heard: { type: 'STRING' },
                    fix: { type: 'STRING' },
                    tip: { type: 'STRING' }
                  }
                }
              }
            }
          },
          grammar: {
            type: 'OBJECT',
            required: ['score', 'strengths', 'corrections'],
            properties: {
              score: { type: 'STRING' },
              strengths: { type: 'STRING' },
              corrections: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  required: ['original', 'corrected', 'reason'],
                  properties: {
                    original: { type: 'STRING' },
                    corrected: { type: 'STRING' },
                    reason: { type: 'STRING' }
                  }
                }
              }
            }
          },
          vocabulary: {
            type: 'OBJECT',
            required: ['score', 'strengths', 'upgrades'],
            properties: {
              score: { type: 'STRING' },
              strengths: { type: 'STRING' },
              upgrades: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  required: ['original', 'better', 'meaning'],
                  properties: {
                    original: { type: 'STRING' },
                    better: { type: 'STRING' },
                    meaning: { type: 'STRING' }
                  }
                }
              }
            }
          },
          structure: {
            type: 'OBJECT',
            required: ['score', 'feedback', 'fillers', 'improvedVersion'],
            properties: {
              score: { type: 'STRING' },
              feedback: { type: 'STRING' },
              fillers: { type: 'STRING' },
              improvedVersion: { type: 'STRING' }
            }
          },
          bodyLanguage: {
            type: 'OBJECT',
            required: ['score', 'eyeContact', 'posture', 'gestures', 'expression', 'tips'],
            properties: {
              score: { type: 'STRING' },
              eyeContact: { type: 'STRING' },
              posture: { type: 'STRING' },
              gestures: { type: 'STRING' },
              expression: { type: 'STRING' },
              tips: { type: 'ARRAY', items: { type: 'STRING' } }
            }
          }
        }
      };

      const requestBody = JSON.stringify({
        contents: [{
          parts: [
            { inlineData: { mimeType: cleanMime, data: b64 } },
            { text: bodyPrompt }
          ]
        }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: schema,
          temperature: 0.25
        }
      });

      const candidates = [...new Set([getGeminiModel(), 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'])];
      let resData = null;
      let lastErr = null;
      let usedModel = '';

      for (let i = 0; i < Math.min(candidates.length, 4) && !coachCancelled; i++) {
        const model = candidates[i];
        usedModel = model;
        btn.innerHTML = `<span class="spinner"></span><span>Đang chấm (${escapeHtml(model)})...</span>`;
        if (i > 0) setCoachStatus(`🔄 Chuyển sang ${model}...`, 'info');

        coachAbort = new AbortController();
        const tid = setTimeout(() => coachAbort && coachAbort.abort(), 75000);
        try {
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: requestBody,
            signal: coachAbort.signal
          });
          clearTimeout(tid);
          const j = await res.json().catch(() => ({}));
          if (res.ok) { resData = j; recordTokenUsage(isVideo ? 'Chấm Video+Body' : 'Chấm Audio', model, j?.usageMetadata); break; }
          lastErr = new Error(j?.error?.message || `HTTP ${res.status}`);
          if (res.status === 401 || res.status === 403) throw lastErr;
        } catch (fe) {
          clearTimeout(tid);
          if (coachCancelled) return;
          lastErr = new Error(fe.name === 'AbortError' ? 'Quá 75 giây chưa phản hồi' : fe.message);
        }
      }

      if (coachCancelled) return;
      if (!resData) throw lastErr || new Error('Không phân tích được bản ghi.');

      const raw = resData?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      const result = extractJsonFromText(raw);

      renderCoachResults(result, isVideo);
      coachHistory.unshift({
        id: Date.now(),
        date: new Date().toLocaleString('vi-VN'),
        topic: topic || 'Free Practice',
        isVideo,
        result
      });
      coachHistory = coachHistory.slice(0, 15);
      saveJSON(COACH_HISTORY_KEY, coachHistory);
      renderCoachHistory();
      setCoachStatus(`✅ Đã chấm xong (${usedModel})! Kết quả đã lưu vào lịch sử.`, 'ok');
      showToast('🎉 Đã chấm xong Speaking & Body Language!');
    } catch (err) {
      if (!coachCancelled) setCoachStatus(`❌ Lỗi: ${err.message}`, 'err');
    } finally {
      coachAbort = null;
      btn.disabled = false;
      cancelBtn.classList.add('hidden');
      btn.innerHTML = `<span>✨ Phân tích Speaking & Body Language</span>`;
    }
  };

  function renderCoachResults(r, isVideo) {
    const box = document.getElementById('coach-results');
    const pron = r.pronunciation || {};
    const gram = r.grammar || {};
    const voc = r.vocabulary || {};
    const str = r.structure || {};
    const bl = r.bodyLanguage || {};

    box.className = 'space-y-3.5 text-left';
    box.innerHTML = `
      <!-- Summary Score Header -->
      <div class="bg-gradient-to-br from-indigo-600 to-violet-700 text-white rounded-2xl p-4 sm:p-5 space-y-2 shadow-sm">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-bold uppercase tracking-wider bg-white/20 px-2.5 py-0.5 rounded-full">IELTS Estimate</span>
          <span class="text-xl sm:text-2xl font-extrabold">${escapeHtml(r.overallBand || '—')}</span>
        </div>
        <p class="text-xs sm:text-sm leading-relaxed text-indigo-50">${escapeHtml(r.summary || '')}</p>
      </div>

      <!-- Pillar Scores Grid -->
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
        ${[
          ['🎙️ Phát âm', pron.score],
          ['📝 Ngữ pháp', gram.score],
          ['💎 Từ vựng', voc.score],
          ['🧠 Cấu trúc', str.score],
          ['🎥 Body Lang.', isVideo ? bl.score : '—']
        ].map(([label, score]) => `
          <div class="bg-white dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 p-2.5">
            <p class="text-[10px] font-semibold text-slate-500 dark:text-slate-400">${label}</p>
            <p class="text-sm font-extrabold text-indigo-700 dark:text-indigo-300 mt-0.5">${escapeHtml(score || '—')}</p>
          </div>
        `).join('')}
      </div>

      <!-- Transcript -->
      ${r.transcript ? `
        <div class="bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-1">
          <p class="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wide">Lời bạn đã nói (Transcript)</p>
          <p class="text-xs sm:text-sm italic text-slate-700 dark:text-slate-200 leading-relaxed">"${escapeHtml(r.transcript)}"</p>
        </div>
      ` : ''}

      <!-- Body Language Card (Video mode) -->
      ${isVideo ? `
        <div class="bg-rose-50/70 dark:bg-rose-950/25 rounded-2xl border border-rose-200 dark:border-rose-900/60 p-4 space-y-2.5">
          <h4 class="font-bold text-rose-800 dark:text-rose-300 text-sm">🎥 5. Body Language & Phong thái (${escapeHtml(bl.score || '—')})</h4>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            <div class="bg-white dark:bg-slate-900/70 p-2.5 rounded-lg border border-rose-100 dark:border-rose-900/40"><strong>👁️ Eye Contact:</strong> ${escapeHtml(bl.eyeContact || '—')}</div>
            <div class="bg-white dark:bg-slate-900/70 p-2.5 rounded-lg border border-rose-100 dark:border-rose-900/40"><strong>🧍 Posture:</strong> ${escapeHtml(bl.posture || '—')}</div>
            <div class="bg-white dark:bg-slate-900/70 p-2.5 rounded-lg border border-rose-100 dark:border-rose-900/40"><strong>🙌 Cử chỉ tay:</strong> ${escapeHtml(bl.gestures || '—')}</div>
            <div class="bg-white dark:bg-slate-900/70 p-2.5 rounded-lg border border-rose-100 dark:border-rose-900/40"><strong>😊 Biểu cảm:</strong> ${escapeHtml(bl.expression || '—')}</div>
          </div>
          ${(bl.tips || []).length ? `<ul class="list-disc pl-5 text-xs text-rose-900 dark:text-rose-200 space-y-1">${bl.tips.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ul>` : ''}
        </div>
      ` : ''}

      <!-- 1. Pronunciation -->
      <div class="bg-white dark:bg-slate-800/40 rounded-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-2">
        <h4 class="font-bold text-slate-900 dark:text-white text-sm">🎙️ 1. Phát âm (${escapeHtml(pron.score || '—')})</h4>
        <p class="text-xs text-emerald-700 dark:text-emerald-400"><strong>Điểm tốt:</strong> ${escapeHtml(pron.strengths || '—')}</p>
        ${(pron.issues || []).length ? `
          <div class="space-y-1.5">
            ${pron.issues.map(it => `
              <div class="text-xs p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 flex items-start justify-between gap-2">
                <div>
                  <span class="font-bold text-rose-600 dark:text-rose-400">${escapeHtml(it.word)}</span>
                  <span class="text-slate-400"> (bạn đọc: "${escapeHtml(it.heard)}")</span> →
                  <span class="font-mono font-semibold text-indigo-600 dark:text-indigo-300">${escapeHtml(it.fix)}</span>
                  <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">${escapeHtml(it.tip)}</p>
                </div>
                <button data-word="${escapeHtml(it.word)}" onclick="speakWord(this.dataset.word)" class="flex-none text-sm hover:scale-110 transition-transform" title="Nghe phát âm chuẩn">🔊</button>
              </div>
            `).join('')}
          </div>
        ` : `<p class="text-xs text-slate-400 italic">Không phát hiện lỗi phát âm nghiêm trọng.</p>`}
      </div>

      <!-- 2. Grammar -->
      <div class="bg-white dark:bg-slate-800/40 rounded-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-2">
        <h4 class="font-bold text-slate-900 dark:text-white text-sm">📝 2. Ngữ pháp (${escapeHtml(gram.score || '—')})</h4>
        <p class="text-xs text-emerald-700 dark:text-emerald-400"><strong>Điểm tốt:</strong> ${escapeHtml(gram.strengths || '—')}</p>
        ${(gram.corrections || []).length ? gram.corrections.map(c => `
          <div class="text-xs p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 space-y-0.5">
            <p><span class="line-through text-rose-500">${escapeHtml(c.original)}</span> → <strong class="text-emerald-600 dark:text-emerald-400">${escapeHtml(c.corrected)}</strong></p>
            <p class="text-[11px] text-slate-500 dark:text-slate-400">${escapeHtml(c.reason)}</p>
          </div>
        `).join('') : `<p class="text-xs text-slate-400 italic">Ngữ pháp sạch, tự nhiên!</p>`}
      </div>

      <!-- 3. Vocabulary -->
      <div class="bg-white dark:bg-slate-800/40 rounded-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-2">
        <h4 class="font-bold text-slate-900 dark:text-white text-sm">💎 3. Từ vựng (${escapeHtml(voc.score || '—')})</h4>
        <p class="text-xs text-emerald-700 dark:text-emerald-400"><strong>Điểm tốt:</strong> ${escapeHtml(voc.strengths || '—')}</p>
        ${(voc.upgrades || []).length ? voc.upgrades.map(u => `
          <div class="text-xs p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 flex items-start justify-between gap-2">
            <div>
              <span class="text-slate-500">${escapeHtml(u.original)}</span> → <strong class="text-indigo-700 dark:text-indigo-300">${escapeHtml(u.better)}</strong>
              <p class="text-[11px] text-slate-500 dark:text-slate-400">${escapeHtml(u.meaning)}</p>
            </div>
            <button data-word="${escapeHtml(u.better)}" onclick="speakWord(this.dataset.word)" class="flex-none text-sm hover:scale-110 transition-transform" title="Nghe cụm từ">🔊</button>
          </div>
        `).join('') : ''}
      </div>

      <!-- 4. Structure & Pro Version -->
      <div class="bg-white dark:bg-slate-800/40 rounded-2xl border border-indigo-200 dark:border-indigo-900/60 p-4 space-y-2.5">
        <h4 class="font-bold text-indigo-900 dark:text-indigo-300 text-sm">🧠 4. Cấu trúc & Bản Pro Version (${escapeHtml(str.score || '—')})</h4>
        <p class="text-xs text-slate-600 dark:text-slate-300">${escapeHtml(str.feedback || '')}</p>
        ${str.fillers ? `<p class="text-[11px] text-amber-600 dark:text-amber-400"><strong>Từ thừa (fillers):</strong> ${escapeHtml(str.fillers)}</p>` : ''}
        ${str.improvedVersion ? `
          <div class="p-3 rounded-xl bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[10px] font-bold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">✨ Pro Version để bạn nhại lại</span>
              <div class="flex items-center gap-1.5">
                <button data-word="${escapeHtml(str.improvedVersion)}" onclick="speakWord(this.dataset.word)" class="text-[11px] font-semibold px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700">🔊 Nghe mẫu</button>
                <button data-word="${escapeHtml(str.improvedVersion)}" onclick="copyText(this.dataset.word)" class="text-[11px] font-semibold px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700">📋 Copy</button>
              </div>
            </div>
            <p class="text-xs sm:text-sm leading-relaxed text-slate-800 dark:text-slate-100">${escapeHtml(str.improvedVersion)}</p>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderCoachHistory() {
    const list = document.getElementById('coach-history-list');
    if (!coachHistory.length) {
      list.innerHTML = `<p class="text-[11px] text-slate-400 italic">Chưa có bài chấm nào.</p>`;
      return;
    }
    list.innerHTML = coachHistory.map((h, i) => `
      <button type="button" onclick="loadCoachHistoryItem(${i})" class="w-full text-left px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 hover:bg-indigo-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs">
        <div class="min-w-0">
          <p class="font-semibold text-slate-800 dark:text-slate-200 truncate">${h.isVideo ? '🎥' : '🎙️'} ${escapeHtml(h.topic)}</p>
          <p class="text-[10px] text-slate-400">${escapeHtml(h.date)}</p>
        </div>
        <span class="font-extrabold text-indigo-600 dark:text-indigo-400 flex-none">${escapeHtml(h.result?.overallBand || '—')}</span>
      </button>
    `).join('');
  }

  window.loadCoachHistoryItem = function (idx) {
    const h = coachHistory[idx];
    if (!h) return;
    renderCoachResults(h.result, h.isVideo);
  };

  window.clearCoachHistory = function () {
    if (!coachHistory.length) return;
    coachHistory = [];
    saveJSON(COACH_HISTORY_KEY, coachHistory);
    renderCoachHistory();
  };

  // --- Gemini Token & Quota Tracker (v3.4) ---
  const USAGE_KEY = 'sh_token_usage_v1';
  const USAGE_CAPS_KEY = 'sh_token_caps_v1';
  let usageLog = loadJSON(USAGE_KEY, []);
  let usageCaps = loadJSON(USAGE_CAPS_KEY, { tokensPerDay: 250000, reqsPerDay: 20 });

  function fmtTok(n) {
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
    if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
    return String(n || 0);
  }

  function todayIso() {
    return new Date().toISOString().slice(0, 10);
  }

  function recordTokenUsage(action, model, meta) {
    const promptTokens = Number(meta?.promptTokenCount || 0);
    const outputTokens = Number(meta?.candidatesTokenCount || 0);
    const totalTokens = Number(meta?.totalTokenCount || (promptTokens + outputTokens));
    usageLog.unshift({
      ts: new Date().toISOString(),
      day: todayIso(),
      month: todayIso().slice(0, 7),
      action,
      model,
      promptTokens,
      outputTokens,
      totalTokens
    });
    usageLog = usageLog.slice(0, 200);
    saveJSON(USAGE_KEY, usageLog);
    updateUsageBar();
  }

  function getUsageStats() {
    const day = todayIso();
    const month = day.slice(0, 7);
    const tRows = usageLog.filter(r => r.day === day);
    const mRows = usageLog.filter(r => r.month === month);
    const sum = (rows, key) => rows.reduce((a, r) => a + Number(r[key] || 0), 0);
    return {
      todayTok: sum(tRows, 'totalTokens'),
      todayIn: sum(tRows, 'promptTokens'),
      todayOut: sum(tRows, 'outputTokens'),
      todayReq: tRows.length,
      monthTok: sum(mRows, 'totalTokens'),
      monthReq: mRows.length
    };
  }

  function updateUsageBar() {
    const s = getUsageStats();
    const pct = Math.min(100, Math.round((s.todayTok / Math.max(1, usageCaps.tokensPerDay)) * 100));
    const txt = document.getElementById('usage-bar-text');
    const fill = document.getElementById('usage-bar-fill');
    if (txt) txt.textContent = `${fmtTok(s.todayTok)} tok`;
    if (fill) {
      fill.style.width = `${pct}%`;
      fill.className = pct >= 90 ? 'block h-full bg-rose-500 transition-all'
        : pct >= 65 ? 'block h-full bg-amber-500 transition-all'
        : 'block h-full bg-emerald-500 transition-all';
    }
  }

  window.openUsageModal = function () {
    renderUsageModal();
    document.getElementById('usage-modal').classList.remove('hidden');
  };

  window.closeUsageModal = function () {
    document.getElementById('usage-modal').classList.add('hidden');
  };

  function renderUsageModal() {
    const s = getUsageStats();
    const tokPct = Math.min(100, Math.round((s.todayTok / Math.max(1, usageCaps.tokensPerDay)) * 100));
    const reqPct = Math.min(100, Math.round((s.todayReq / Math.max(1, usageCaps.reqsPerDay)) * 100));
    document.getElementById('u-tok-pct').textContent = `${tokPct}%`;
    document.getElementById('u-req-pct').textContent = `${reqPct}%`;
    document.getElementById('u-today-tok').textContent = `${fmtTok(s.todayTok)} / ${fmtTok(usageCaps.tokensPerDay)}`;
    document.getElementById('u-today-req').textContent = `${s.todayReq} / ${usageCaps.reqsPerDay}`;
    document.getElementById('u-today-io').textContent = `In: ${fmtTok(s.todayIn)} • Out: ${fmtTok(s.todayOut)}`;
    document.getElementById('u-month-summary').textContent = `Tháng này: ${fmtTok(s.monthTok)} tok (${s.monthReq} req)`;
    document.getElementById('u-tok-fill').style.width = `${tokPct}%`;
    document.getElementById('u-tok-fill').className = tokPct >= 90 ? 'h-full bg-rose-500 transition-all' : tokPct >= 65 ? 'h-full bg-amber-500 transition-all' : 'h-full bg-emerald-500 transition-all';
    document.getElementById('u-req-fill').style.width = `${reqPct}%`;
    document.getElementById('u-cap-tok').value = usageCaps.tokensPerDay;
    document.getElementById('u-cap-req').value = usageCaps.reqsPerDay;

    const list = document.getElementById('u-log-list');
    if (!usageLog.length) {
      list.innerHTML = `<p class="text-[11px] text-slate-400 italic py-3 text-center">Chưa ghi nhận lần gọi Gemini nào từ trình duyệt này.</p>`;
      return;
    }
    list.innerHTML = usageLog.slice(0, 15).map(r => `
      <div class="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs">
        <div class="min-w-0">
          <p class="font-semibold text-slate-800 dark:text-slate-100 truncate">${escapeHtml(r.action)} <span class="text-[10px] font-mono text-slate-400">(${escapeHtml(r.model)})</span></p>
          <p class="text-[10px] text-slate-400">${new Date(r.ts).toLocaleString('vi-VN')} • In ${fmtTok(r.promptTokens)} / Out ${fmtTok(r.outputTokens)}</p>
        </div>
        <span class="font-mono font-bold text-indigo-600 dark:text-indigo-400 flex-none">${fmtTok(r.totalTokens)}</span>
      </div>
    `).join('');
  }

  window.saveUsageCaps = function () {
    const t = Math.max(10000, Number(document.getElementById('u-cap-tok').value || 250000));
    const r = Math.max(5, Number(document.getElementById('u-cap-req').value || 20));
    usageCaps = { tokensPerDay: t, reqsPerDay: r };
    saveJSON(USAGE_CAPS_KEY, usageCaps);
    updateUsageBar();
    renderUsageModal();
    showToast('✓ Đã lưu mức cảnh báo token/ngày!');
  };

  window.resetUsageStats = function () {
    if (!confirm('Reset toàn bộ bộ đếm token trên trình duyệt này?')) return;
    usageLog = [];
    saveJSON(USAGE_KEY, usageLog);
    updateUsageBar();
    renderUsageModal();
    showToast('Đã reset bộ đếm.');
  };

  // --- Little Prince Starfield Atmosphere ---
  function spawnPrinceAtmosphere() {
    if (!document.querySelector('.starfield')) {
      const field = document.createElement('div');
      field.className = 'starfield';
      const count = window.innerWidth < 640 ? 32 : 60;
      for (let i = 0; i < count; i++) {
        const s = document.createElement('span');
        s.className = 'star';
        const size = (i % 8 === 0) ? 2.8 : (i % 3 === 0 ? 1.9 : 1.3);
        s.style.width = size + 'px';
        s.style.height = size + 'px';
        s.style.left = (Math.random() * 100).toFixed(2) + '%';
        s.style.top = (Math.random() * 100).toFixed(2) + '%';
        s.style.setProperty('--dur', (3 + Math.random() * 4.2).toFixed(2) + 's');
        s.style.setProperty('--delay', (Math.random() * 4).toFixed(2) + 's');
        field.appendChild(s);
      }
      document.body.prepend(field);
    }
    if (!document.querySelector('.paper-grain')) {
      const grain = document.createElement('div');
      grain.className = 'paper-grain';
      document.body.prepend(grain);
    }
  }

  // --- Persistent English Chat Tutor (v3.9) ---
  const CHAT_KEY = 'sh_english_chat_v1';
  const CHAT_MODE_KEY = 'sh_english_chat_mode_v1';
  let chatMessages = loadJSON(CHAT_KEY, []);
  let chatMode = localStorage.getItem(CHAT_MODE_KEY) || 'en';
  let chatSending = false;

  function updateChatFabCount() {
    const el = document.getElementById('chat-fab-count');
    if (!el) return;
    if (chatMessages.length > 0) {
      el.textContent = chatMessages.length;
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  }

  window.toggleChatDrawer = function (force) {
    const d = document.getElementById('chat-drawer');
    if (!d) return;
    const willOpen = force !== undefined ? force : d.classList.contains('hidden');
    d.classList.toggle('hidden', !willOpen);
    if (willOpen) {
      setChatMode(chatMode);
      renderChatMessages();
      const inp = document.getElementById('chat-input');
      if (inp) setTimeout(() => inp.focus(), 80);
    }
  };

  window.setChatMode = function (mode) {
    chatMode = mode;
    localStorage.setItem(CHAT_MODE_KEY, mode);
    const enBtn = document.getElementById('cmode-en');
    const biBtn = document.getElementById('cmode-bi');
    if (enBtn) enBtn.className = mode === 'en' ? 'px-2.5 py-1 rounded-md text-[11px] font-bold transition-all bg-white dark:bg-slate-900 text-indigo-700 dark:text-amber-300 shadow-sm' : 'px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all text-slate-500';
    if (biBtn) biBtn.className = mode === 'bi' ? 'px-2.5 py-1 rounded-md text-[11px] font-bold transition-all bg-white dark:bg-slate-900 text-indigo-700 dark:text-amber-300 shadow-sm' : 'px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all text-slate-500';
  };

  window.fillChatPrompt = function (text) {
    const inp = document.getElementById('chat-input');
    if (!inp) return;
    inp.value = text;
    inp.focus();
  };

  window.askTutorFromTooltip = function () {
    const term = lastTooltipData?.term;
    if (!term) return;
    tooltip.style.display = 'none';
    toggleChatDrawer(true);
    fillChatPrompt(`Explain "${term}" in simple terms, give its IPA, 3 natural daily examples, and any common mistake to avoid.`);
  };

  function formatChatText(txt) {
    return escapeHtml(txt)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code class="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10 font-mono text-[11px]">$1</code>')
      .replace(/\n/g, '<br>');
  }

  window.renderChatMessages = function () {
    const box = document.getElementById('chat-messages');
    if (!box) return;
    updateChatFabCount();

    const q = (document.getElementById('chat-search')?.value || '').toLowerCase().trim();
    const list = q ? chatMessages.filter(m => (m.text || '').toLowerCase().includes(q)) : chatMessages;

    if (!list.length) {
      box.innerHTML = chatMessages.length
        ? `<p class="text-center text-xs text-slate-400 py-8 italic">Không tìm thấy tin nhắn chứa "${escapeHtml(q)}".</p>`
        : `<div class="text-center py-8 px-4 space-y-2.5">
            <p class="text-3xl">🌹💬</p>
            <p class="font-display font-bold text-sm text-slate-800 dark:text-amber-100">Chào bạn! Hỏi bất kỳ từ nào nhé</p>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">Mọi cuộc trò chuyện ở đây đều <strong>tự động lưu lại trong trình duyệt</strong> để lần sau mở lên bạn tìm & ôn lại dễ dàng!</p>
          </div>`;
      return;
    }

    box.innerHTML = list.map((m, idx) => {
      const isUser = m.role === 'user';
      const timeStr = m.ts ? new Date(m.ts).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';
      return `
        <div class="flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-1">
          <div class="max-w-[88%] rounded-2xl px-3.5 py-2.5 leading-relaxed ${
            isUser
              ? 'bg-amber-400/90 text-indigo-950 font-medium rounded-br-sm'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200/70 dark:border-amber-300/15 rounded-bl-sm'
          }">
            <div>${formatChatText(m.text)}</div>
          </div>
          <div class="flex items-center gap-2 px-1 text-[10px] text-slate-400">
            <span>${escapeHtml(timeStr)}</span>
            ${!isUser ? `<button data-word="${escapeHtml(m.text.slice(0, 400))}" onclick="speakWord(this.dataset.word)" class="hover:text-amber-400" title="Nghe đọc">🔊</button>` : ''}
            <button data-word="${escapeHtml(m.text)}" onclick="copyText(this.dataset.word)" class="hover:text-amber-400" title="Copy">📋</button>
          </div>
        </div>
      `;
    }).join('');

    if (!q) box.scrollTop = box.scrollHeight;
  };

  window.sendChatMessage = async function (e) {
    e.preventDefault();
    if (chatSending) return;
    const inp = document.getElementById('chat-input');
    const text = (inp?.value || '').trim();
    if (!text) return;

    const apiKey = getGeminiKey();
    if (!apiKey) {
      openSettingsModal();
      showToast('Hãy cài Gemini API Key trước để chat với English Tutor!');
      return;
    }

    chatMessages.push({ role: 'user', text, ts: new Date().toISOString() });
    saveJSON(CHAT_KEY, chatMessages);
    inp.value = '';
    renderChatMessages();

    // Add temporary typing indicator
    const box = document.getElementById('chat-messages');
    const typingEl = document.createElement('div');
    typingEl.className = 'text-[11px] text-amber-500 italic px-2';
    typingEl.textContent = '✨ Tutor đang trả lời...';
    box.appendChild(typingEl);
    box.scrollTop = box.scrollHeight;

    chatSending = true;
    const sendBtn = document.getElementById('chat-send-btn');
    if (sendBtn) sendBtn.disabled = true;

    try {
      const useCtx = document.getElementById('chat-use-ctx')?.checked;
      const lesson = useCtx ? getLessonById(currentLessonId) : null;
      const lessonCtx = lesson
        ? `\nCurrently open lesson: "${lesson.title}". Excerpt: "${(lesson.plainText || '').slice(0, 1200)}"`
        : '';

      const langRule = chatMode === 'en'
        ? 'Respond ONLY in clear, natural English (CEFR B2-C1). If the user makes a grammar mistake, add a brief friendly "Quick fix:" line.'
        : 'Answer in English for examples/pronunciation, and explain nuances clearly in natural Vietnamese so a Vietnamese learner understands deeply.';

      const systemPrompt = `You are a warm, sharp English speaking & vocabulary tutor inside the user's personal B-612 Little Prince learning app.
${langRule}
Keep replies concise, well-formatted with bullet points, bold key terms, IPA when discussing words, and practical everyday examples.${lessonCtx}`;

      // Send last 12 turns for smooth multi-turn memory without bloating tokens
      const recent = chatMessages.slice(-12).map(m => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: m.text }]
      }));

      const body = JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: recent,
        generationConfig: { temperature: 0.45 }
      });

      const candidates = [...new Set([getGeminiModel(), 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.5-flash'])];
      let resData = null, lastErr = null;
      for (const m of candidates) {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body
        });
        const j = await res.json().catch(() => ({}));
        if (res.ok) { resData = j; recordTokenUsage('English Chat Tutor', m, j?.usageMetadata); break; }
        lastErr = new Error(j?.error?.message || `HTTP ${res.status}`);
        if (res.status === 401 || res.status === 403) throw lastErr;
      }
      if (!resData) throw lastErr || new Error('Không kết nối được Gemini.');

      const reply = resData?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
      if (!reply) throw new Error('Model không trả về nội dung.');

      chatMessages.push({ role: 'model', text: reply, ts: new Date().toISOString() });
      saveJSON(CHAT_KEY, chatMessages);
      renderChatMessages();
    } catch (err) {
      typingEl.remove();
      showToast(`❌ Lỗi chat: ${err.message}`);
    } finally {
      chatSending = false;
      if (sendBtn) sendBtn.disabled = false;
      if (typingEl.isConnected) typingEl.remove();
    }
  };

  window.clearChatHistory = function () {
    if (!chatMessages.length) return;
    if (!confirm('Xóa toàn bộ lịch sử English Chat? (Nên bấm ⬇️ xuất Markdown trước để lưu kỷ niệm!)')) return;
    chatMessages = [];
    saveJSON(CHAT_KEY, chatMessages);
    renderChatMessages();
    showToast('Đã xóa lịch sử chat.');
  };

  window.exportChatHistory = function () {
    if (!chatMessages.length) return showToast('Chưa có lịch sử chat để xuất!');
    const md = chatMessages.map(m => {
      const who = m.role === 'user' ? '### 🙋 You' : '### 🌹 Tutor';
      const ts = m.ts ? ` (${new Date(m.ts).toLocaleString('vi-VN')})` : '';
      return `${who}${ts}\n${m.text}\n`;
    }).join('\n---\n\n');
    const blob = new Blob([`# English Tutor Chat Log\n\n${md}`], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `english-chat-log-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('✓ Đã xuất lịch sử chat (.md)!');
  };

  // Allow Enter to send (Shift+Enter for new line) inside chat composer
  document.getElementById('chat-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      document.getElementById('chat-send-btn')?.click();
    }
  });

  // --- Boot ---
  initThemeAndStatus();
  spawnPrinceAtmosphere();
  updateUsageBar();
  updateChatFabCount();
  const initialLesson = getLessonById(currentLessonId);
  if (initialLesson) selectLesson(initialLesson.id);
  else showEmptyState();
})();
