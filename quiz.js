/* B-612 English Shadowing Hub — TOEFL / TOEIC Exam Generator & Grader
 * Independent module hooked into #tab-quiz & #quiz-panel.
 * Reuses sh_gemini_api_key_v2, sh_gemini_model_v2, sh_token_usage_v1, sh_custom_lessons_v1, sh_last_lesson_v1.
 */
(() => {
  'use strict';

  const KEYS = {
    lessons: 'sh_custom_lessons_v1',
    lastId: 'sh_last_lesson_v1',
    geminiKey: 'sh_gemini_api_key_v2',
    geminiModel: 'sh_gemini_model_v2',
    usageLog: 'sh_token_usage_v1',
    accent: 'sh_accent_v1',
    quizBank: 'sh_quiz_bank_v1'
  };

  let quizBank = loadJSON(KEYS.quizBank, {});
  let answers = {};     // { [lessonId]: { cloze: {}, mcq: {}, part5: {} } }
  let gradedMap = {};   // { [lessonId]: true/false }
  let hintMap = {};     // { [lessonId]: { [idx]: true } }
  let slowMode = false;
  let blindCloze = false;
  let difficulty = localStorage.getItem('sh_quiz_diff_v1') || 'hard'; // 'std' | 'hard' | 'pro'
  let generating = false;

  function loadJSON(k, fb) {
    try { const r = localStorage.getItem(k); return r ? JSON.parse(r) : fb; } catch { return fb; }
  }
  function saveBank() {
    try { localStorage.setItem(KEYS.quizBank, JSON.stringify(quizBank)); } catch {}
  }
  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function norm(s) {
    return String(s ?? '').toLowerCase().replace(/[.,!?;:'"()\-—–]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function getKey() { return (localStorage.getItem(KEYS.geminiKey) || '').trim(); }
  function getModel() { return (localStorage.getItem(KEYS.geminiModel) || 'gemini-3.6-flash').trim(); }
  function getAccent() { return localStorage.getItem(KEYS.accent) || 'en-GB'; }

  function getActiveLesson() {
    const lastId = localStorage.getItem(KEYS.lastId) || '';
    const custom = loadJSON(KEYS.lessons, []);
    const defaults = Array.isArray(window.DEFAULT_LESSONS) ? window.DEFAULT_LESSONS : [];
    const all = [...custom, ...defaults];
    return all.find(l => l.id === lastId) || all[0] || null;
  }

  function getLessonTranscript(lesson) {
    if (!lesson) return '';
    if (Array.isArray(lesson.lines) && lesson.lines.length) {
      return lesson.lines.map(l => l.text || l.en || '').filter(Boolean).join(' ');
    }
    if (Array.isArray(lesson.transcript) && lesson.transcript.length) {
      return lesson.transcript.map(l => (typeof l === 'string' ? l : (l.text || l.en || ''))).filter(Boolean).join(' ');
    }
    if (typeof lesson.transcript === 'string') return lesson.transcript;
    return lesson.rawTranscript || '';
  }

  function recordUsage(action, model, meta) {
    const log = loadJSON(KEYS.usageLog, []);
    const day = new Date().toISOString().slice(0, 10);
    const p = Number(meta?.promptTokenCount || 0);
    const o = Number(meta?.candidatesTokenCount || 0);
    log.unshift({
      ts: new Date().toISOString(), day, month: day.slice(0, 7),
      action, model, promptTokens: p, outputTokens: o,
      totalTokens: Number(meta?.totalTokenCount || p + o)
    });
    try { localStorage.setItem(KEYS.usageLog, JSON.stringify(log.slice(0, 200))); } catch {}
  }

  function speakEn(text) {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const lang = getAccent();
    const u = new SpeechSynthesisUtterance(String(text || ''));
    u.lang = lang;
    const voices = synth.getVoices();
    const v = voices.find(x => x.lang && x.lang.toLowerCase().startsWith(lang.toLowerCase()) && /natural|neural|online|google/i.test(x.name))
      || voices.find(x => x.lang && x.lang.toLowerCase().startsWith('en') && /natural|neural|online|google/i.test(x.name))
      || voices.find(x => x.lang && x.lang.toLowerCase().startsWith('en'));
    if (v) u.voice = v;
    u.rate = slowMode ? 0.76 : 0.96;
    synth.speak(u);
  }

  const DIFF_LABELS = {
    std: 'B1–B2 (Khởi động)',
    hard: 'B2–C1 (Chuẩn TOEFL/TOEIC)',
    pro: 'C1–C2 (Hardcore 900+)'
  };

  async function callGeminiQuiz(transcript, title) {
    const key = getKey();
    if (!key) throw new Error('NO_KEY');

    const diffInstructions = difficulty === 'pro'
      ? `DIFFICULTY: C1-C2 HARDCORE (TOEIC 900+ / TOEFL iBT 105+).
- Make distractors VERY subtle and tempting (half-true statements, scope shifts, opposite nuance, extreme adverbs like "exclusively/merely/inevitably").
- NEVER copy verbatim phrases from the transcript into the correct MCQ option — always PARAPHRASE heavily.
- Include at least 1 "Which of the following is NOT supported..." or "Why does the speaker mention X?" (rhetorical purpose) question.
- For Listening Cloze: blank high-level collocations, idioms, adverbs, or precise business/academic terms (2 words allowed when meaningful).
- For TOEIC Part 5: test near-synonyms, subtle prepositions, word families, reduced clauses, or advanced grammar traps.`
      : difficulty === 'std'
      ? `DIFFICULTY: B1-B2 STANDARD (TOEIC 600-750). Clear comprehension questions with fair distractors and key everyday/business vocabulary blanks.`
      : `DIFFICULTY: B2-C1 REAL EXAM (TOEIC 800-880 / TOEFL iBT 90-100).
- Distractors MUST be plausible — avoid obvious joke/irrelevant options.
- Correct MCQ answers should PARAPHRASE the transcript rather than copying verbatim wording.
- Include 1 Inference / Attitude question and 1 Rhetorical Purpose or Vocabulary-in-context question (using synonyms).
- For Listening Cloze: blank non-trivial content words, phrasal verbs, or business/academic terms (never articles/pronouns/basic verbs).
- For TOEIC Part 5: use word-family / near-synonym / collocation distractors (e.g., all 4 look grammatically tempting).`;

    const prompt = `You are a strict senior TOEFL iBT & TOEIC exam writer. Based ONLY on the English video transcript below ("${title}"), design a rigorous English proficiency test in STRICT JSON format (no markdown fences, no commentary).

${diffInstructions}

Return EXACTLY this JSON schema:
{
  "difficulty": "${difficulty}",
  "cloze": [
    {
      "sentence": "Full original sentence with ____ replacing ONE challenging word or 2-word collocation.",
      "fullSentence": "The exact complete sentence for audio playback.",
      "answer": "the exact missing word/phrase",
      "viHint": "Short Vietnamese clue of meaning (never reveal English spelling)",
      "explain": "Short Vietnamese explanation of nuance/usage in this sentence."
    }
  ],
  "mcq": [
    {
      "skill": "Main Idea | Inference | Purpose | Detail | EXCEPT | Vocabulary",
      "question": "Rigorous TOEFL/TOEIC style question in English.",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "answer": 0,
      "explain": "Concise Vietnamese explanation: why the right option works AND why the trickiest distractor fails."
    }
  ],
  "part5": [
    {
      "sentence": "TOEIC Part 5 style sentence with ____ testing nuance, collocation, or grammar related to the video's language.",
      "options": ["word1", "word2", "word3", "word4"],
      "answer": 0,
      "explain": "Concise Vietnamese explanation distinguishing the correct option from the other 3."
    }
  ]
}

Requirements:
- "cloze": EXACTLY 4 items.
- "mcq": EXACTLY 4 items, randomize which index (0-3) holds the correct answer.
- "part5": EXACTLY 3 items, randomize which index (0-3) holds the correct answer.

TRANSCRIPT:
${transcript.slice(0, 14000)}`;

    const models = [...new Set([getModel(), 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'])].slice(0, 4);
    let lastErr = null;
    for (const m of models) {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 60000);
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.4, responseMimeType: 'application/json' }
          }),
          signal: ctrl.signal
        });
        clearTimeout(tid);
        const j = await res.json().catch(() => ({}));
        if (res.ok) {
          recordUsage('TOEFL/TOEIC Quiz', m, j?.usageMetadata);
          const raw = (j?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
          const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
          const parsed = JSON.parse(cleaned);
          if (parsed?.cloze?.length || parsed?.mcq?.length) return parsed;
          lastErr = new Error('JSON trả về thiếu câu hỏi.');
          continue;
        }
        const msg = j?.error?.message || `HTTP ${res.status}`;
        lastErr = new Error(msg);
        if (res.status === 401 || res.status === 403 || /api key not valid/i.test(msg)) throw lastErr;
      } catch (e) {
        clearTimeout(tid);
        if (/api key not valid/i.test(e.message || '')) throw e;
        lastErr = e.name === 'AbortError' ? new Error('Quá 60 giây chưa phản hồi') : e;
      }
    }
    throw lastErr || new Error('Không tạo được bài kiểm tra.');
  }

  function ensureAnswerBucket(id) {
    if (!answers[id]) answers[id] = { cloze: {}, mcq: {}, part5: {} };
    return answers[id];
  }

  function computeScore(lessonId, quiz) {
    const a = ensureAnswerBucket(lessonId);
    let right = 0, total = 0;
    (quiz.cloze || []).forEach((it, i) => {
      total++;
      if (norm(a.cloze[i]) && norm(a.cloze[i]) === norm(it.answer)) right++;
    });
    (quiz.mcq || []).forEach((it, i) => {
      total++;
      if (a.mcq[i] === it.answer) right++;
    });
    (quiz.part5 || []).forEach((it, i) => {
      total++;
      if (a.part5[i] === it.answer) right++;
    });
    return { right, total, pct: total ? Math.round((right / total) * 100) : 0 };
  }

  function bandLabel(pct, diff) {
    if (diff === 'pro') {
      if (pct >= 85) return { text: 'Đỉnh cao! (C1–C2 / TOEIC 900+)', cls: 'text-emerald-600 dark:text-emerald-300' };
      if (pct >= 65) return { text: 'Chắc tay (B2+ / TOEIC 800–880)', cls: 'text-amber-600 dark:text-amber-300' };
      return { text: 'Đề Hardcore khó thật — xem kỹ giải thích nhé!', cls: 'text-rose-600 dark:text-rose-300' };
    }
    if (diff === 'std') {
      if (pct >= 85) return { text: 'Nắm rất chắc mức khởi động (B1–B2) — thử nâng độ khó!', cls: 'text-emerald-600 dark:text-emerald-300' };
      if (pct >= 65) return { text: 'Ổn áp (B1+) — ôn thêm vài câu sai nhé', cls: 'text-amber-600 dark:text-amber-300' };
      return { text: 'Cần nghe & ôn lại bài này', cls: 'text-rose-600 dark:text-rose-300' };
    }
    if (pct >= 85) return { text: 'Rất vững (B2–C1) — sẵn sàng lên Hardcore 900+!', cls: 'text-emerald-600 dark:text-emerald-300' };
    if (pct >= 65) return { text: 'Khá tốt (B2 / TOEIC 700–800)', cls: 'text-amber-600 dark:text-amber-300' };
    return { text: 'Cần nghe & ôn lại bài này', cls: 'text-rose-600 dark:text-rose-300' };
  }

  function getTranscriptFp(lesson, transcript) {
    const s = `${lesson?.videoId || ''}|${transcript.length}|${transcript.slice(0, 240)}|${transcript.slice(-120)}`;
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function clearQuizForLesson(lessonId) {
    if (!lessonId) return;
    delete quizBank[lessonId];
    delete answers[lessonId];
    delete gradedMap[lessonId];
    delete hintMap[lessonId];
    saveBank();
  }

  function renderQuiz() {
    const panel = document.getElementById('quiz-panel');
    if (!panel) return;
    const lesson = getActiveLesson();

    if (!lesson) {
      panel.innerHTML = `
        <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
          <p class="text-3xl">🎯</p>
          <p class="font-bold text-slate-900 dark:text-white">Chưa có bài học nào</p>
          <p class="text-xs text-slate-500 dark:text-slate-400">Hãy thêm 1 video YouTube trước để tạo đề kiểm tra TOEFL/TOEIC nhé!</p>
        </div>`;
      return;
    }

    const transcript = getLessonTranscript(lesson);
    const curFp = getTranscriptFp(lesson, transcript);
    let quiz = quizBank[lesson.id];
    // Auto-invalidate stale quiz if lesson video/transcript changed!
    if (quiz && quiz._fp && quiz._fp !== curFp) {
      clearQuizForLesson(lesson.id);
      quiz = null;
    }
    // Also detect legacy quizzes (created before _fp existed) whose video/clip was updated
    if (quiz && !quiz._fp) {
      quiz._fp = curFp;
      saveBank();
    }

    if (generating) {
      panel.innerHTML = `
        <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-3">
          <div class="w-8 h-8 border-2 border-amber-400 border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p class="font-bold text-sm text-slate-900 dark:text-white">Đang thiết kế đề thi TOEFL / TOEIC từ bài học…</p>
          <p class="text-xs text-slate-500 dark:text-slate-400">Tạo 4 câu Nghe điền từ + 4 câu Đọc hiểu/Suy luận + 3 câu TOEIC Part 5.</p>
        </div>`;
      return;
    }

    if (!quiz) {
      panel.innerHTML = `
        <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 text-center space-y-4">
          <p class="text-4xl">🎯</p>
          <div class="space-y-1">
            <h3 class="text-lg font-extrabold text-slate-900 dark:text-white">Kiểm tra bài học chuẩn TOEFL / TOEIC</h3>
            <p class="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Từ clip <strong>“${esc(lesson.title || 'bài hiện tại')}”</strong>, Gemini sẽ tạo bộ đề <strong>11 câu</strong> gồm: Nghe điền chỗ trống, Trắc nghiệm hiểu ý/suy luận &amp; TOEIC Part 5 — lưu sẵn không tốn lại token!
            </p>
          </div>
          <div class="flex flex-wrap items-center justify-center gap-1.5">
            ${['std','hard','pro'].map(d => `<button data-diff="${d}" class="qz-diff px-3 py-1 rounded-full text-[11px] font-bold border transition-all ${difficulty === d ? 'border-amber-400 bg-amber-400/20 text-amber-800 dark:text-amber-200' : 'border-slate-200 dark:border-slate-700 text-slate-500'}">${DIFF_LABELS[d]}</button>`).join('')}
          </div>
          ${transcript ? `
            <button id="qz-gen-btn" class="btn-scarf px-6 py-2.5 rounded-full text-xs sm:text-sm font-bold">✨ Tạo bài kiểm tra ngay (11 câu)</button>
          ` : `
            <p class="text-xs text-rose-500 font-semibold">Bài này chưa có nội dung Transcript để tạo đề.</p>
          `}
        </div>`;
      panel.querySelectorAll('.qz-diff').forEach(b => b.addEventListener('click', () => {
        difficulty = b.dataset.diff;
        localStorage.setItem('sh_quiz_diff_v1', difficulty);
        renderQuiz();
      }));
      panel.querySelector('#qz-gen-btn')?.addEventListener('click', () => generateForLesson(lesson));
      return;
    }

    const ans = ensureAnswerBucket(lesson.id);
    const isGraded = Boolean(gradedMap[lesson.id]);
    const hints = hintMap[lesson.id] || {};
    const score = isGraded ? computeScore(lesson.id, quiz) : null;
    const band = score ? bandLabel(score.pct, quiz.difficulty || 'hard') : null;

    const clozeHtml = (quiz.cloze || []).map((it, i) => {
      const val = ans.cloze[i] || '';
      const ok = isGraded && norm(val) === norm(it.answer);
      const showHint = Boolean(hints[i]);
      const borderCls = !isGraded ? 'border-slate-200 dark:border-slate-700'
        : ok ? 'border-emerald-400 bg-emerald-50/40 dark:bg-emerald-950/20'
        : 'border-rose-400 bg-rose-50/40 dark:bg-rose-950/20';
      return `
        <div class="p-4 rounded-xl border ${borderCls} space-y-2">
          <div class="flex items-start justify-between gap-2">
            <p class="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 leading-relaxed">
              <span class="text-indigo-600 dark:text-amber-300 font-bold mr-1">${i + 1}.</span>${blindCloze && !isGraded ? '<em class="text-slate-400">(Đang bật Nghe mù — bấm 🔊 để nghe câu rồi gõ từ còn thiếu!)</em>' : esc(it.sentence)}
            </p>
            <button data-say="${esc(it.fullSentence || it.sentence)}" class="qz-say px-2.5 py-1 rounded-lg text-xs font-bold border border-indigo-200 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200 flex-none">🔊 Nghe</button>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <input data-cloze="${i}" value="${esc(val)}" ${isGraded ? 'disabled' : ''} placeholder="Gõ từ còn thiếu..."
              class="qz-cloze flex-1 min-w-[160px] px-3 py-1.5 text-xs sm:text-sm rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 outline-none focus:border-indigo-500">
            ${!isGraded ? `<button data-hint="${i}" class="qz-hint px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-amber-300/60 text-amber-700 dark:text-amber-300">💡 Gợi ý</button>` : ''}
          </div>
          ${showHint && !isGraded ? `<p class="text-[11px] text-amber-600 dark:text-amber-300">Gợi ý: <strong>${esc(it.answer.slice(0, 1))}…</strong> (${it.answer.length} ký tự) — ${esc(it.viHint || '')}</p>` : ''}
          ${isGraded ? `
            <p class="text-xs ${ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'} font-bold">
              ${ok ? '✅ Chính xác!' : `❌ Đáp án đúng: “${esc(it.answer)}”`}
            </p>
            <p class="text-[11px] text-slate-600 dark:text-slate-300">💡 ${esc(it.explain || '')}</p>
          ` : ''}
        </div>`;
    }).join('');

    const mcqBlock = (items, keyName, startNum) => (items || []).map((it, i) => {
      const pick = ans[keyName][i];
      const ok = isGraded && pick === it.answer;
      return `
        <div class="p-4 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2.5">
          <div class="flex items-start justify-between gap-2">
            <p class="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 leading-relaxed">
              <span class="text-indigo-600 dark:text-amber-300 font-bold mr-1">${startNum + i}.</span>
              ${it.skill ? `<span class="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 mr-1.5">${esc(it.skill)}</span>` : ''}
              ${esc(it.question || it.sentence)}
            </p>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            ${(it.options || []).map((opt, oi) => {
              const letter = String.fromCharCode(65 + oi);
              let cls = 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:border-indigo-400';
              if (isGraded) {
                if (oi === it.answer) cls = 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-bold';
                else if (pick === oi) cls = 'border-rose-500 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200';
              } else if (pick === oi) {
                cls = 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-200 font-bold';
              }
              return `<button type="button" data-sec="${keyName}" data-qi="${i}" data-oi="${oi}" class="qz-opt text-left px-3 py-2 rounded-lg border text-xs transition-all ${cls}"><strong class="mr-1.5">${letter}.</strong>${esc(opt)}</button>`;
            }).join('')}
          </div>
          ${isGraded ? `
            <p class="text-[11px] ${ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}">
              ${ok ? '✅ Đúng rồi! ' : `❌ Đáp án ${String.fromCharCode(65 + it.answer)}. `}💡 ${esc(it.explain || '')}
            </p>` : ''}
        </div>`;
    }).join('');

    panel.innerHTML = `
      <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 sm:p-6 space-y-6">
        <!-- Header & Controls -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h3 class="text-base font-extrabold text-slate-900 dark:text-white">🎯 Bài kiểm tra TOEFL / TOEIC</h3>
            <p class="text-[11px] text-slate-500 dark:text-slate-400">Nghe điền từ + Hiểu ý/Suy luận + TOEIC Part 5 • Đã lưu trên máy</p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <select id="qz-diff-sel" class="px-2 py-1 rounded-lg text-[11px] font-bold bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 outline-none">
              ${['std','hard','pro'].map(d => `<option value="${d}" ${difficulty === d ? 'selected' : ''}>${DIFF_LABELS[d]}</option>`).join('')}
            </select>
            <button id="qz-blind" class="px-2.5 py-1 rounded-lg text-[11px] font-bold border ${blindCloze ? 'border-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300' : 'border-slate-200 dark:border-slate-700'}">🙈 ${blindCloze ? 'Nghe mù: BẬT' : 'Nghe mù'}</button>
            <button id="qz-slow" class="px-2.5 py-1 rounded-lg text-[11px] font-bold border ${slowMode ? 'border-rose-400 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300' : 'border-slate-200 dark:border-slate-700'}">🐢 ${slowMode ? '0.76x' : '1x'}</button>
            <button id="qz-regen" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800">✨ Đề mới</button>
          </div>
        </div>

        ${isGraded ? `
          <div class="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p class="text-xs text-slate-500 dark:text-slate-400">Kết quả bài làm</p>
              <p class="text-xl font-extrabold text-slate-900 dark:text-white">${score.right} / ${score.total} <span class="text-sm font-mono text-indigo-600 dark:text-amber-300">(${score.pct}%)</span></p>
            </div>
            <p class="text-xs sm:text-sm font-bold ${band.cls}">${band.text}</p>
          </div>` : ''}

        <!-- Part A -->
        <div class="space-y-3">
          <h4 class="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-indigo-600 dark:text-amber-300">🎧 Part A — Listening Cloze (Nghe &amp; điền từ)</h4>
          ${clozeHtml}
        </div>

        <!-- Part B -->
        <div class="space-y-3">
          <h4 class="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-indigo-600 dark:text-amber-300">📖 Part B — Comprehension &amp; Inference (TOEFL / TOEIC Part 3–4 &amp; 7)</h4>
          ${mcqBlock(quiz.mcq, 'mcq', 1)}
        </div>

        <!-- Part C -->
        <div class="space-y-3">
          <h4 class="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-indigo-600 dark:text-amber-300">🧩 Part C — Vocabulary &amp; Grammar (TOEIC Part 5)</h4>
          ${mcqBlock(quiz.part5, 'part5', 1)}
        </div>

        <!-- Actions -->
        <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
          <button id="qz-reset" class="px-4 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800">🔄 Làm lại bài</button>
          <button id="qz-grade" class="btn-scarf px-6 py-2.5 rounded-full text-xs sm:text-sm font-bold">${isGraded ? '✓ Đã chấm điểm' : '📝 Chấm điểm bài thi'}</button>
        </div>
      </div>`;

    // Bind events
    panel.querySelectorAll('.qz-say').forEach(b => b.addEventListener('click', () => speakEn(b.dataset.say)));
    panel.querySelectorAll('.qz-cloze').forEach(inp => inp.addEventListener('input', e => {
      ensureAnswerBucket(lesson.id).cloze[Number(e.target.dataset.cloze)] = e.target.value;
    }));
    panel.querySelectorAll('.qz-hint').forEach(b => b.addEventListener('click', () => {
      hintMap[lesson.id] = { ...(hintMap[lesson.id] || {}), [Number(b.dataset.hint)]: true };
      renderQuiz();
    }));
    panel.querySelectorAll('.qz-opt').forEach(b => b.addEventListener('click', () => {
      if (gradedMap[lesson.id]) return;
      ensureAnswerBucket(lesson.id)[b.dataset.sec][Number(b.dataset.qi)] = Number(b.dataset.oi);
      renderQuiz();
    }));
    panel.querySelector('#qz-diff-sel')?.addEventListener('change', e => {
      difficulty = e.target.value;
      localStorage.setItem('sh_quiz_diff_v1', difficulty);
    });
    panel.querySelector('#qz-blind')?.addEventListener('click', () => { blindCloze = !blindCloze; renderQuiz(); });
    panel.querySelector('#qz-slow').addEventListener('click', () => { slowMode = !slowMode; renderQuiz(); });
    panel.querySelector('#qz-regen').addEventListener('click', () => generateForLesson(lesson));
    panel.querySelector('#qz-reset').addEventListener('click', () => {
      delete answers[lesson.id];
      delete gradedMap[lesson.id];
      delete hintMap[lesson.id];
      renderQuiz();
    });
    panel.querySelector('#qz-grade').addEventListener('click', () => {
      gradedMap[lesson.id] = true;
      renderQuiz();
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  async function generateForLesson(lesson) {
    const transcript = getLessonTranscript(lesson);
    if (!transcript) return;
    if (!getKey()) {
      if (typeof window.openSettingsModal === 'function') window.openSettingsModal();
      else alert('Hãy cài Gemini API Key trước nhé!');
      return;
    }
    generating = true;
    renderQuiz();
    try {
      const quiz = await callGeminiQuiz(transcript, lesson.title || 'English Clip');
      quiz._fp = getTranscriptFp(lesson, transcript);
      quizBank[lesson.id] = quiz;
      delete answers[lesson.id];
      delete gradedMap[lesson.id];
      delete hintMap[lesson.id];
      saveBank();
    } catch (e) {
      alert(`Không tạo được bài kiểm tra: ${e.message === 'NO_KEY' ? 'Chưa có Gemini API Key' : e.message}`);
    } finally {
      generating = false;
      renderQuiz();
    }
  }

  window.invalidateLessonQuiz = clearQuizForLesson;
  window.renderLessonQuiz = renderQuiz;
})();
