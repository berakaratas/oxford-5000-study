(() => {
  "use strict";

  const STORAGE_KEY = "oxford5000_studio_v1";
  const CUSTOM_KEY = "oxford5000_custom_words_v1";
  const SETTINGS_KEY = "oxford5000_settings_v1";
  const LIST_PAGE_SIZE = 60;

  // Helpers
  const $ = (id) => document.getElementById(id);
  const escapeHtml = (s) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  // Clean word core for speech / blanks (e.g. "counter (surface)" -> "counter")
  function coreWord(raw) {
    return raw.replace(/\s*\([^)]*\)\s*/g, "").trim();
  }

  function normalizeText(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9'\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // Highlight target word (or simple inflections) inside example sentence
  function highlightWordInSentence(sentence, rawWord) {
    const w = coreWord(rawWord);
    if (!sentence || !w) return escapeHtml(sentence);
    const stem = w.length > 4 ? w.replace(/(e|y)$/i, "") : w;
    const regex = new RegExp(`\\b(${escapeRegExp(w)}|${escapeRegExp(stem)}[a-z]{0,4})\\b`, "gi");
    const safe = escapeHtml(sentence);
    return safe.replace(regex, (m) => `<mark>${m}</mark>`);
  }

  // Replace target word in sentence with blank for cloze mode
  function blankWordInSentence(sentence, rawWord) {
    const w = coreWord(rawWord);
    if (!sentence || !w) return { html: escapeHtml(sentence), matched: w };
    const exact = new RegExp(`\\b(${escapeRegExp(w)})\\b`, "i");
    let matched = w;
    if (exact.test(sentence)) {
      const m = sentence.match(exact);
      matched = m[0];
      return {
        html: escapeHtml(sentence).replace(exact, `<span class="cloze-blank">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>`),
        matched
      };
    }
    const stem = w.length > 4 ? w.replace(/(e|y)$/i, "") : w;
    const inflect = new RegExp(`\\b(${escapeRegExp(stem)}[a-z]{0,4})\\b`, "i");
    if (inflect.test(sentence)) {
      const m = sentence.match(inflect);
      matched = m[0];
      return {
        html: escapeHtml(sentence).replace(inflect, `<span class="cloze-blank">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>`),
        matched
      };
    }
    return {
      html: `${escapeHtml(sentence)} <span class="cloze-blank">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>`,
      matched: w
    };
  }

  // Check if a sentence contains the word or common English inflection
  function sentenceContainsWord(sentence, rawWord) {
    const w = normalizeText(coreWord(rawWord));
    const normSent = normalizeText(sentence);
    if (!w || !normSent) return false;
    const tokens = normSent.split(/\s+/);
    const stem = w.length >= 4 ? w.replace(/(e|y)$/i, "") : w;
    return tokens.some((t) => {
      if (t === w) return true;
      if (t === w + "s" || t === w + "es" || t === w + "ed" || t === w + "d" || t === w + "ing") return true;
      if (w.endsWith("y") && (t === stem + "ies" || t === stem + "ied")) return true;
      if (w.endsWith("e") && t === stem + "ing") return true;
      if (w.length >= 4 && t.startsWith(w) && t.length <= w.length + 4) return true;
      if (stem.length >= 4 && t.startsWith(stem) && t.length <= w.length + 3) return true;
      return false;
    });
  }

  // Levenshtein distance for speech similarity
  function similarity(a, b) {
    a = normalizeText(a);
    b = normalizeText(b);
    if (!a || !b) return 0;
    if (a === b) return 1;
    const matrix = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        matrix[i][j] = Math.min(
          matrix[i - 1][j] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j - 1] + cost
        );
      }
    }
    return 1 - matrix[a.length][b.length] / Math.max(a.length, b.length);
  }

  // Build initial word list
  const rawOxford = Array.isArray(window.OXFORD_WORDS) ? window.OXFORD_WORDS : [];
  const baseWords = rawOxford.map((item, idx) => ({
    id: `ox_${idx}_${item[0]}`,
    word: item[0],
    pos: item[1],
    level: item[2],
    tr: item[3],
    ex: item[4],
    custom: false
  }));

  function loadJson(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  }

  let customWords = loadJson(CUSTOM_KEY, []);
  let progress = loadJson(STORAGE_KEY, {
    learned: {},   // id -> true
    review: {},    // id -> timestamp
    favorite: {},  // id -> true
    sentences: {}, // id -> string
    seen: {},      // id -> count
    daily: {}      // yyyy-mm-dd -> count
  });
  let settings = Object.assign(
    { theme: "light", voiceURI: "", rate: 0.95, autoSpeak: false, autoAdvance: true },
    loadJson(SETTINGS_KEY, {})
  );

  // Ensure nested maps exist
  progress.learned = progress.learned || {};
  progress.review = progress.review || {};
  progress.favorite = progress.favorite || {};
  progress.sentences = progress.sentences || {};
  progress.seen = progress.seen || {};
  progress.daily = progress.daily || {};

  function saveProgress() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  }
  function saveCustomWords() {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(customWords));
  }
  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }

  function allWords() {
    return customWords.concat(baseWords);
  }

  // App state
  let mode = "flashcard";
  let deck = [];
  let deckIndex = 0;
  let fillType = "letters";
  let fillResolved = false;
  let fillBlanks = []; // { index, char, revealed }
  let fillClozeTarget = "";
  let speakType = "word";
  let isListening = false;
  let recognition = null;
  let listFilter = "all";
  let listShown = LIST_PAGE_SIZE;
  let shuffledIds = null;
  let toastTimer = null;

  // Apply theme
  function applyTheme() {
    document.documentElement.setAttribute("data-theme", settings.theme);
    const isDark = settings.theme === "dark";
    $("themeIconSun").classList.toggle("hidden", isDark);
    $("themeIconMoon").classList.toggle("hidden", !isDark);
  }

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2200);
  }

  // Speech Synthesis
  let cachedVoices = [];
  function populateVoices() {
    if (!("speechSynthesis" in window)) return;
    cachedVoices = window.speechSynthesis.getVoices() || [];
    const english = cachedVoices.filter((v) => /^en(-|_)/i.test(v.lang));
    const sel = $("voiceSelect");
    const prev = settings.voiceURI;
    sel.innerHTML = `<option value="">Varsayılan İngilizce Ses (en-US)</option>`;
    english
      .sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name))
      .forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v.voiceURI;
        opt.textContent = `${v.name} (${v.lang})`;
        sel.appendChild(opt);
      });
    sel.value = prev;
  }

  if ("speechSynthesis" in window) {
    populateVoices();
    window.speechSynthesis.onvoiceschanged = populateVoices;
  }

  function speakText(text, customRate) {
    if (!("speechSynthesis" in window)) {
      showToast("Tarayıcın sesli okumayı desteklemiyor.");
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const chosen = cachedVoices.find((v) => v.voiceURI === settings.voiceURI);
    if (chosen) {
      utter.voice = chosen;
      utter.lang = chosen.lang;
    } else {
      const enUS = cachedVoices.find((v) => v.lang === "en-US") || cachedVoices.find((v) => /^en/i.test(v.lang));
      if (enUS) utter.voice = enUS;
      utter.lang = "en-US";
    }
    utter.rate = customRate ?? settings.rate ?? 0.95;
    window.speechSynthesis.speak(utter);
  }

  function bumpDaily() {
    const k = todayKey();
    progress.daily[k] = (progress.daily[k] || 0) + 1;
    saveProgress();
    $("todayBadge").textContent = `Bugün: ${progress.daily[k]}`;
  }

  function markSeen(id) {
    if (!progress.seen[id]) {
      progress.seen[id] = 1;
      bumpDaily();
    } else {
      progress.seen[id] += 1;
      saveProgress();
    }
  }

  // Stats
  function updateStats() {
    const words = allWords();
    const total = words.length;
    const learnedCount = words.filter((w) => progress.learned[w.id]).length;
    const reviewCount = words.filter((w) => progress.review[w.id]).length;
    const favCount = words.filter((w) => progress.favorite[w.id]).length;
    const unseenCount = words.filter((w) => !progress.learned[w.id] && !progress.review[w.id]).length;
    const sentCount = words.filter((w) => progress.sentences[w.id]).length;

    $("subtitleStats").textContent = `B2–C1 • ${total.toLocaleString("tr-TR")} kelime`;
    $("statTotal").textContent = total.toLocaleString("tr-TR");
    $("statLearned").textContent = learnedCount.toLocaleString("tr-TR");
    $("statReview").textContent = reviewCount.toLocaleString("tr-TR");
    $("statFav").textContent = favCount.toLocaleString("tr-TR");

    const pct = total ? Math.round((learnedCount / total) * 100) : 0;
    $("progressFill").style.width = `${pct}%`;
    $("progressPct").textContent = `%${pct}`;
    $("todayBadge").textContent = `Bugün: ${progress.daily[todayKey()] || 0}`;

    // List filter counts
    $("lcAll").textContent = total;
    $("lcFav").textContent = favCount;
    $("lcRev").textContent = reviewCount;
    $("lcLearned").textContent = learnedCount;
    $("lcUnseen").textContent = unseenCount;
    $("lcSent").textContent = sentCount;
  }

  // Filtering & Sorting
  function filterWords(group, level, query) {
    const q = (query || "").trim().toLowerCase();
    return allWords().filter((w) => {
      if (level !== "all" && w.level !== level) return false;
      if (group === "favorite" && !progress.favorite[w.id]) return false;
      if (group === "learned" && !progress.learned[w.id]) return false;
      if (group === "review" && !progress.review[w.id]) return false;
      if (group === "unseen" && (progress.learned[w.id] || progress.review[w.id])) return false;
      if (group === "sentences" && !progress.sentences[w.id]) return false;
      if (q) {
        const hay = `${w.word} ${w.tr} ${w.ex}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function rebuildDeck(keepWordId) {
    const group = $("filterSelect").value;
    const level = $("levelSelect").value;
    const sort = $("sortSelect").value;
    let items = filterWords(group, level, "");

    if (sort === "shuffle") {
      if (!shuffledIds || shuffledIds.length !== items.length) {
        shuffledIds = shuffleArray(items.map((w) => w.id));
      }
      const order = new Map(shuffledIds.map((id, i) => [id, i]));
      items.sort((a, b) => (order.get(a.id) ?? 999999) - (order.get(b.id) ?? 999999));
    } else if (sort === "reviewFirst") {
      items.sort((a, b) => {
        const ar = progress.review[a.id] ? 0 : progress.learned[a.id] ? 2 : 1;
        const br = progress.review[b.id] ? 0 : progress.learned[b.id] ? 2 : 1;
        if (ar !== br) return ar - br;
        return a.word.localeCompare(b.word);
      });
    } else {
      items.sort((a, b) => a.word.localeCompare(b.word));
    }

    deck = items;
    if (keepWordId) {
      const idx = deck.findIndex((w) => w.id === keepWordId);
      deckIndex = idx >= 0 ? idx : 0;
    } else if (deckIndex >= deck.length) {
      deckIndex = 0;
    }
    renderCurrent();
  }

  function currentWord() {
    return deck[deckIndex] || null;
  }

  function setLevelBadge(el, level) {
    el.textContent = level;
    el.className = "badge badge-level";
    if (level === "C1") el.classList.add("level-c1");
    if (level === "B1") el.classList.add("level-b1");
  }

  // Mini status row helper (used in Fill, Speak, Sentence modes)
  function renderMiniStatusRow(container, w) {
    if (!w) {
      container.innerHTML = "";
      return;
    }
    const isRev = !!progress.review[w.id];
    const isFav = !!progress.favorite[w.id];
    const isLearned = !!progress.learned[w.id];
    container.innerHTML = `
      <button class="mini-pill-btn review ${isRev ? "active" : ""}" data-act="review">🔄 ${isRev ? "Tekrar Listesinde" : "Tekrar Çıkart"}</button>
      <button class="mini-pill-btn fav ${isFav ? "active" : ""}" data-act="fav">${isFav ? "★ Favorilerde" : "☆ Favoriye Ekle"}</button>
      <button class="mini-pill-btn learned ${isLearned ? "active" : ""}" data-act="learned">✓ ${isLearned ? "Öğrenildi" : "Öğrenildi İşaretle"}</button>
    `;
    container.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act;
        if (act === "review") toggleReview(w, false);
        if (act === "fav") toggleFavorite(w);
        if (act === "learned") toggleLearned(w, false);
        renderMiniStatusRow(container, w);
      });
    });
  }

  // Toggle status helpers
  function toggleFavorite(w) {
    if (!w) return;
    if (progress.favorite[w.id]) {
      delete progress.favorite[w.id];
      showToast("Favorilerden çıkarıldı");
    } else {
      progress.favorite[w.id] = true;
      showToast("Favorilere eklendi ★");
    }
    saveProgress();
    updateStats();
    syncCardActionStates();
  }

  function toggleLearned(w, allowAdvance = true) {
    if (!w) return;
    if (progress.learned[w.id]) {
      delete progress.learned[w.id];
      showToast("Öğrenildi işareti kaldırıldı");
    } else {
      progress.learned[w.id] = true;
      delete progress.review[w.id];
      markSeen(w.id);
      showToast("Öğrenildi olarak kaydedildi ✓");
      if (allowAdvance && settings.autoAdvance && mode === "flashcard" && deck.length > 1) {
        setTimeout(() => goNext(), 360);
      }
    }
    saveProgress();
    updateStats();
    syncCardActionStates();
  }

  function toggleReview(w, reQueue = true) {
    if (!w) return;
    if (progress.review[w.id]) {
      delete progress.review[w.id];
      showToast("Tekrar listesinden çıkarıldı");
    } else {
      progress.review[w.id] = Date.now();
      delete progress.learned[w.id];
      markSeen(w.id);
      // Real spaced re-queue: also push word 3-5 cards ahead in current deck if not already nearby
      if (reQueue && mode === "flashcard" && deck.length > 3) {
        const insertAt = Math.min(deckIndex + 4, deck.length);
        deck.splice(insertAt, 0, w);
      }
      showToast("Tekrar karşına çıkartılacak 🔄");
    }
    saveProgress();
    updateStats();
    syncCardActionStates();
  }

  function syncCardActionStates() {
    const w = currentWord();
    if (!w) return;
    const isFav = !!progress.favorite[w.id];
    const isLearned = !!progress.learned[w.id];
    const isReview = !!progress.review[w.id];

    $("fcFavBtnTop").classList.toggle("active", isFav);
    $("btnMarkFav").classList.toggle("active", isFav);
    $("btnMarkFavText").textContent = isFav ? "Favorilerde" : "Favorilere Ekle";
    $("btnMarkLearned").classList.toggle("active", isLearned);
    $("btnMarkReview").classList.toggle("active", isReview);

    const statusBadge = $("fcStatusBadge");
    if (isLearned) {
      statusBadge.textContent = "Öğrenildi";
      statusBadge.className = "badge badge-status is-learned";
    } else if (isReview) {
      statusBadge.textContent = "Tekrar";
      statusBadge.className = "badge badge-status is-review";
    } else {
      statusBadge.className = "badge badge-status hidden";
    }
  }

  // Navigation
  function goNext() {
    if (!deck.length) return;
    stopListening();
    deckIndex = (deckIndex + 1) % deck.length;
    renderCurrent();
  }

  function goPrev() {
    if (!deck.length) return;
    stopListening();
    deckIndex = (deckIndex - 1 + deck.length) % deck.length;
    renderCurrent();
  }

  // Switch Modes
  function switchMode(newMode) {
    stopListening();
    mode = newMode;
    document.querySelectorAll(".mode-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.mode === newMode);
    });
    const isList = newMode === "list";
    $("deckBar").classList.toggle("hidden", isList);
    $("viewFlashcard").classList.toggle("hidden", newMode !== "flashcard");
    $("viewFill").classList.toggle("hidden", newMode !== "fill");
    $("viewSpeak").classList.toggle("hidden", newMode !== "speak");
    $("viewSentence").classList.toggle("hidden", newMode !== "sentence");
    $("viewList").classList.toggle("hidden", newMode !== "list");

    if (isList) {
      $("emptyState").classList.add("hidden");
      renderList();
    } else {
      renderCurrent();
    }
  }

  function renderCurrent() {
    updateStats();
    if (mode === "list") {
      renderList();
      return;
    }

    const w = currentWord();
    const empty = !w;
    $("emptyState").classList.toggle("hidden", !empty);
    $("viewFlashcard").classList.toggle("hidden", empty || mode !== "flashcard");
    $("viewFill").classList.toggle("hidden", empty || mode !== "fill");
    $("viewSpeak").classList.toggle("hidden", empty || mode !== "speak");
    $("viewSentence").classList.toggle("hidden", empty || mode !== "sentence");
    $("deckPosition").textContent = empty ? "0 / 0" : `${deckIndex + 1} / ${deck.length}`;
    if (empty) return;

    if (mode === "flashcard") renderFlashcard(w);
    if (mode === "fill") renderFill(w);
    if (mode === "speak") renderSpeak(w);
    if (mode === "sentence") renderSentence(w);

    if (settings.autoSpeak && mode === "flashcard") {
      speakText(coreWord(w.word));
    }
  }

  // 1. FLASHCARD RENDER
  function renderFlashcard(w) {
    $("flashcard").classList.remove("flipped");
    $("fcWord").textContent = w.word;
    $("fcWordBack").textContent = w.word;
    $("fcPos").textContent = w.pos;
    $("fcPosBack").textContent = w.pos;
    setLevelBadge($("fcLevel"), w.level);
    setLevelBadge($("fcLevelBack"), w.level);
    $("fcMeaning").textContent = w.tr;
    $("fcExample").innerHTML = highlightWordInSentence(w.ex, w.word);

    const userEx = progress.sentences[w.id];
    $("fcUserSentenceWrap").classList.toggle("hidden", !userEx);
    if (userEx) $("fcUserSentence").textContent = userEx;

    syncCardActionStates();
  }

  // 2. FILL-IN-THE-BLANK RENDER
  function renderFill(w) {
    fillResolved = false;
    $("fillPos").textContent = w.pos;
    setLevelBadge($("fillLevel"), w.level);
    $("fillMeaning").textContent = w.tr;
    $("fillFeedback").classList.add("hidden");
    $("fillCheckBtn").classList.remove("hidden");
    $("fillShowAnswerBtn").classList.remove("hidden");
    $("fillNextBtn").classList.add("hidden");
    $("fillDifficultyWrap").classList.toggle("hidden", fillType !== "letters");
    $("fillLettersArea").classList.toggle("hidden", fillType !== "letters");
    $("fillClozeArea").classList.toggle("hidden", fillType !== "cloze");
    $("fillHintBtn").classList.toggle("hidden", fillType !== "letters");

    if (fillType === "letters") {
      buildLetterSlots(w);
    } else {
      const cloze = blankWordInSentence(w.ex, w.word);
      fillClozeTarget = cloze.matched;
      $("clozeSentence").innerHTML = cloze.html;
      const inp = $("clozeInput");
      inp.value = "";
      inp.disabled = false;
      setTimeout(() => inp.focus(), 60);
    }
    renderMiniStatusRow($("fillStatusRow"), w);
  }

  function buildLetterSlots(w) {
    const clean = coreWord(w.word);
    const ratio = parseFloat($("fillDifficulty").value) || 0.55;
    const lettersOnlyIndices = [];
    for (let i = 0; i < clean.length; i++) {
      if (/[a-zA-Z]/.test(clean[i])) lettersOnlyIndices.push(i);
    }

    // Decide how many letters to hide (keep at least 1 visible for very easy start on long words)
    const countToHide = Math.max(1, Math.min(lettersOnlyIndices.length - (clean.length > 3 && ratio < 0.7 ? 1 : 0), Math.round(lettersOnlyIndices.length * ratio)));
    // Always prefer keeping first letter visible on easy/medium
    let pool = lettersOnlyIndices.slice();
    if (ratio <= 0.55 && pool.length > 2) pool = pool.slice(1);
    const hiddenSet = new Set(shuffleArray(pool).slice(0, countToHide));
    if (!hiddenSet.size && lettersOnlyIndices.length) {
      hiddenSet.add(lettersOnlyIndices[lettersOnlyIndices.length - 1]);
    }

    fillBlanks = [];
    const container = $("letterSlots");
    container.innerHTML = "";
    const blankInputs = [];

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (!/[a-zA-Z]/.test(ch)) {
        const span = document.createElement("span");
        span.className = "letter-tile punct";
        span.textContent = ch;
        container.appendChild(span);
      } else if (hiddenSet.has(i)) {
        const inp = document.createElement("input");
        inp.type = "text";
        inp.maxLength = 1;
        inp.autocomplete = "off";
        inp.autocapitalize = "none";
        inp.spellcheck = false;
        inp.className = "letter-tile blank";
        inp.dataset.expected = ch.toLowerCase();
        inp.dataset.blankPos = String(fillBlanks.length);
        inp.setAttribute("aria-label", `${i + 1}. harf`);
        fillBlanks.push({ el: inp, expected: ch.toLowerCase(), revealed: false });
        blankInputs.push(inp);
        container.appendChild(inp);
      } else {
        const box = document.createElement("span");
        box.className = "letter-tile fixed";
        box.textContent = ch.toLowerCase();
        container.appendChild(box);
      }
    }

    blankInputs.forEach((inp, idx) => {
      inp.addEventListener("input", () => {
        inp.value = inp.value.replace(/[^a-zA-Z]/g, "").slice(0, 1).toLowerCase();
        inp.classList.remove("wrong", "correct");
        if (inp.value && idx < blankInputs.length - 1) {
          for (let n = idx + 1; n < blankInputs.length; n++) {
            if (!blankInputs[n].disabled) {
              blankInputs[n].focus();
              break;
            }
          }
        }
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Backspace" && !inp.value && idx > 0) {
          for (let p = idx - 1; p >= 0; p--) {
            if (!blankInputs[p].disabled) {
              blankInputs[p].focus();
              break;
            }
          }
        } else if (e.key === "Enter") {
          if (fillResolved) goNext();
          else checkFill();
        }
      });
    });

    setTimeout(() => {
      if (blankInputs[0]) blankInputs[0].focus();
    }, 60);
  }

  function revealOneHint() {
    if (fillType !== "letters" || fillResolved) return;
    const candidate = fillBlanks.find((b) => !b.revealed && b.el.value.toLowerCase() !== b.expected);
    if (!candidate) return;
    candidate.el.value = candidate.expected;
    candidate.el.classList.add("revealed");
    candidate.el.disabled = true;
    candidate.revealed = true;
    showToast("1 harf açıldı");
    const next = fillBlanks.find((b) => !b.el.disabled && !b.el.value);
    if (next) next.el.focus();
  }

  function showFillFeedback(type, html) {
    const fb = $("fillFeedback");
    fb.className = `feedback-banner ${type}`;
    fb.innerHTML = html;
    fb.classList.remove("hidden");
  }

  function checkFill() {
    const w = currentWord();
    if (!w) return;
    if (fillType === "letters") {
      let allCorrect = true;
      let filledCount = 0;
      fillBlanks.forEach((b) => {
        const val = b.el.value.trim().toLowerCase();
        if (val) filledCount++;
        if (val === b.expected) {
          if (!b.revealed) b.el.classList.add("correct");
          b.el.classList.remove("wrong");
        } else {
          b.el.classList.add("wrong");
          b.el.classList.remove("correct");
          allCorrect = false;
        }
      });
      if (!filledCount) {
        showFillFeedback("info", "Önce boş kutulara harf yaz 🙂");
        return;
      }
      if (allCorrect) {
        fillResolved = true;
        fillBlanks.forEach((b) => (b.el.disabled = true));
        markSeen(w.id);
        speakText(coreWord(w.word));
        showFillFeedback("ok", `Harika! <strong>${escapeHtml(w.word)}</strong> — doğru tamamladın.<br><span style="font-weight:400">${highlightWordInSentence(w.ex, w.word)}</span>`);
        $("fillCheckBtn").classList.add("hidden");
        $("fillShowAnswerBtn").classList.add("hidden");
        $("fillNextBtn").classList.remove("hidden");
      } else {
        showFillFeedback("err", "Bazı harfler yanlış görünüyor. Kırmızı kutuları tekrar dene veya ipucu al.");
      }
    } else {
      const val = normalizeText($("clozeInput").value);
      const expectedCore = normalizeText(coreWord(w.word));
      const expectedMatch = normalizeText(fillClozeTarget);
      if (!val) {
        showFillFeedback("info", "Önce boşluğa gelecek kelimeyi yaz.");
        return;
      }
      if (val === expectedMatch || val === expectedCore) {
        fillResolved = true;
        $("clozeInput").disabled = true;
        markSeen(w.id);
        speakText(w.ex);
        showFillFeedback("ok", `Tebrikler! Doğru cevap: <strong>${escapeHtml(fillClozeTarget)}</strong><br><span style="font-weight:400">${highlightWordInSentence(w.ex, w.word)}</span>`);
        $("fillCheckBtn").classList.add("hidden");
        $("fillShowAnswerBtn").classList.add("hidden");
        $("fillNextBtn").classList.remove("hidden");
      } else {
        showFillFeedback("err", `Tam uymadı. İpucu: "${escapeHtml(expectedCore[0])}..." ile başlıyor (${expectedCore.length} harf).`);
      }
    }
  }

  function revealFillAnswer() {
    const w = currentWord();
    if (!w) return;
    fillResolved = true;
    if (fillType === "letters") {
      fillBlanks.forEach((b) => {
        b.el.value = b.expected;
        b.el.disabled = true;
        if (!b.el.classList.contains("correct")) b.el.classList.add("revealed");
      });
    } else {
      $("clozeInput").value = fillClozeTarget;
      $("clozeInput").disabled = true;
    }
    speakText(coreWord(w.word));
    showFillFeedback("info", `Doğru cevap: <strong>${escapeHtml(w.word)}</strong><br><span style="font-weight:400">${highlightWordInSentence(w.ex, w.word)}</span>`);
    $("fillCheckBtn").classList.add("hidden");
    $("fillShowAnswerBtn").classList.add("hidden");
    $("fillNextBtn").classList.remove("hidden");
  }

  // 3. SPEAKING / VOICE MODE
  const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;

  function renderSpeak(w) {
    stopListening();
    $("speakPos").textContent = w.pos;
    setLevelBadge($("speakLevel"), w.level);
    $("transcriptBox").classList.add("hidden");
    $("speakFeedback").classList.add("hidden");
    $("speechUnsupported").classList.toggle("hidden", !!SpeechRecognitionAPI);
    $("micState").textContent = "Konuşmak için mikrofona bas";

    if (speakType === "word") {
      $("speakTarget").textContent = w.word;
      $("speakMeaning").textContent = w.tr;
      $("speakInstruction").textContent = "Mikrofona bas ve kelimeyi İngilizce olarak sesli söyle.";
      $("speakRevealBtn").classList.add("hidden");
    } else if (speakType === "recall") {
      $("speakTarget").textContent = "???";
      $("speakMeaning").textContent = w.tr;
      $("speakInstruction").textContent = "Bu anlama gelen İngilizce kelimeyi hatırla ve mikrofona söyle.";
      $("speakRevealBtn").classList.remove("hidden");
    } else {
      $("speakTarget").textContent = w.word;
      $("speakMeaning").textContent = w.tr;
      $("speakInstruction").textContent = `"${coreWord(w.word)}" kelimesini içeren kendi İngilizce cümleni sesli söyle.`;
      $("speakRevealBtn").classList.add("hidden");
    }
    renderMiniStatusRow($("speakStatusRow"), w);
  }

  function stopListening() {
    if (recognition && isListening) {
      try { recognition.stop(); } catch {}
    }
    isListening = false;
    $("micBtn").classList.remove("listening");
  }

  function startListening() {
    const w = currentWord();
    if (!w) return;
    if (!SpeechRecognitionAPI) {
      $("speechUnsupported").classList.remove("hidden");
      showToast("Bu tarayıcıda mikrofon tanıma desteklenmiyor.");
      return;
    }
    if (isListening) {
      stopListening();
      $("micState").textContent = "Dinleme durduruldu";
      return;
    }

    window.speechSynthesis && window.speechSynthesis.cancel();
    recognition = new SpeechRecognitionAPI();
    const chosenVoice = cachedVoices.find((v) => v.voiceURI === settings.voiceURI);
    recognition.lang = chosenVoice ? chosenVoice.lang : "en-US";
    recognition.interimResults = true;
    recognition.maxAlternatives = 3;

    isListening = true;
    $("micBtn").classList.add("listening");
    $("micState").textContent = "Dinliyorum... Şimdi konuş";
    $("transcriptBox").classList.add("hidden");
    $("speakFeedback").classList.add("hidden");

    let finalText = "";
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) finalText += res[0].transcript + " ";
        else interim += res[0].transcript;
      }
      const shown = (finalText + interim).trim();
      if (shown) {
        $("transcriptText").textContent = shown;
        $("transcriptBox").classList.remove("hidden");
      }
      if (event.results[event.results.length - 1].isFinal) {
        evaluateSpeech(event.results[event.results.length - 1], w);
      }
    };

    recognition.onerror = (e) => {
      stopListening();
      if (e.error === "not-allowed") {
        $("micState").textContent = "Mikrofon izni verilmedi. Tarayıcı ayarlarından izin ver.";
      } else if (e.error === "no-speech") {
        $("micState").textContent = "Ses algılanamadı, tekrar deneyebilirsin.";
      } else {
        $("micState").textContent = "Tekrar denemek için mikrofona bas.";
      }
    };

    recognition.onend = () => {
      isListening = false;
      $("micBtn").classList.remove("listening");
      if ($("micState").textContent.startsWith("Dinliyorum")) {
        $("micState").textContent = "Tekrar konuşmak için mikrofona bas";
      }
    };

    try {
      recognition.start();
    } catch {
      stopListening();
    }
  }

  function evaluateSpeech(resultList, w) {
    const target = coreWord(w.word);
    const alts = [];
    for (let i = 0; i < resultList.length; i++) alts.push(resultList[i].transcript);
    const spokenBest = alts[0] || "";
    const fb = $("speakFeedback");

    if (speakType === "inSentence") {
      const matched = alts.some((a) => sentenceContainsWord(a, target));
      if (matched) {
        markSeen(w.id);
        fb.className = "feedback-banner ok";
        fb.innerHTML = `Süper! <strong>${escapeHtml(target)}</strong> kelimesini cümle içinde doğru kullandın ve söyledin.`;
      } else {
        fb.className = "feedback-banner err";
        fb.innerHTML = `Cümlende <strong>${escapeHtml(target)}</strong> net algılanmadı. Tekrar deneyebilir veya "Doğrusunu Dinle"ye basabilirsin.`;
      }
      fb.classList.remove("hidden");
      $("micState").textContent = "Tekrar denemek için mikrofona bas";
      return;
    }

    let bestScore = 0;
    alts.forEach((a) => {
      const s = similarity(a, target);
      if (s > bestScore) bestScore = s;
      // Also check individual spoken words in case user added "to ..." or "a ..."
      normalizeText(a).split(/\s+/).forEach((tok) => {
        const ts = similarity(tok, target);
        if (ts > bestScore) bestScore = ts;
      });
    });

    const pct = Math.round(bestScore * 100);
    if (speakType === "recall") $("speakTarget").textContent = w.word;

    if (pct >= 80) {
      markSeen(w.id);
      fb.className = "feedback-banner ok";
      fb.innerHTML = `Harika telaffuz! Benzerlik: <strong>%${pct}</strong> — Hedef: <strong>${escapeHtml(target)}</strong>`;
    } else if (pct >= 55) {
      fb.className = "feedback-banner info";
      fb.innerHTML = `Çok yaklaştın! (%${pct}) Doğrusu: <strong>${escapeHtml(target)}</strong>. Önce dinleyip bir kez daha söylemeyi dene.`;
    } else {
      fb.className = "feedback-banner err";
      fb.innerHTML = `Algılanan: "<em>${escapeHtml(spokenBest)}</em>" (%${pct}). Doğrusu: <strong>${escapeHtml(target)}</strong>.`;
    }
    fb.classList.remove("hidden");
    $("micState").textContent = "Tekrar denemek için mikrofona bas";
  }

  // 4. SENTENCE PRACTICE MODE
  function renderSentence(w) {
    $("sentPos").textContent = w.pos;
    setLevelBadge($("sentLevel"), w.level);
    $("sentWord").textContent = w.word;
    $("sentMeaning").textContent = w.tr;
    $("sentExampleText").innerHTML = highlightWordInSentence(w.ex, w.word);
    $("sentExampleBox").classList.add("hidden");
    $("sentToggleExampleBtn").textContent = "Örnek Cümleyi Göster";
    $("sentFeedback").classList.add("hidden");

    const saved = progress.sentences[w.id] || "";
    $("sentInput").value = saved;
    $("savedSentencesBox").classList.toggle("hidden", !saved);
    if (saved) $("savedSentenceText").textContent = saved;

    renderMiniStatusRow($("sentStatusRow"), w);
  }

  function validateAndSaveSentence() {
    const w = currentWord();
    if (!w) return;
    const text = $("sentInput").value.trim();
    const fb = $("sentFeedback");
    if (!text) {
      fb.className = "feedback-banner info";
      fb.textContent = "Önce yukarıdaki kutuya bir İngilizce cümle yaz 🙂";
      fb.classList.remove("hidden");
      return;
    }

    const hasWord = sentenceContainsWord(text, w.word);
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    const tips = [];
    if (!/^[A-Z]/.test(text)) tips.push("Cümleye büyük harfle başlaman güzel olur.");
    if (!/[.!?]$/.test(text)) tips.push("Sonuna nokta, soru veya ünlem işareti eklemeyi unutma.");
    if (wordCount < 4) tips.push("Biraz daha uzun bir cümle kurarsan kelime daha iyi yerleşir.");

    progress.sentences[w.id] = text;
    markSeen(w.id);
    saveProgress();
    updateStats();
    $("savedSentencesBox").classList.remove("hidden");
    $("savedSentenceText").textContent = text;

    if (hasWord) {
      fb.className = "feedback-banner ok";
      fb.innerHTML = `Cümlen kaydedildi! <strong>${escapeHtml(coreWord(w.word))}</strong> kelimesini güzelce kullanmışsın.` + (tips.length ? `<br><span style="font-weight:400; font-size:13px;">Küçük not: ${tips.join(" ")}</span>` : "");
    } else {
      fb.className = "feedback-banner err";
      fb.innerHTML = `Cümlen kaydedildi ama içinde <strong>${escapeHtml(coreWord(w.word))}</strong> kelimesini (veya çekimini) göremedim. İstersen ekleyip tekrar kaydet!`;
    }
    fb.classList.remove("hidden");
  }

  // 5. WORD LIST VIEW
  function renderList() {
    const q = $("listSearchInput").value;
    const level = $("listLevelSelect").value;
    const items = filterWords(listFilter, level, q);
    const total = items.length;
    $("listSummary").textContent = `${total.toLocaleString("tr-TR")} kelime gösteriliyor` + (total > listShown ? ` (ilk ${listShown} tanesi)` : "");

    const container = $("wordListContainer");
    const slice = items.slice(0, listShown);
    if (!slice.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div><h2>Kelime bulunamadı</h2><p>Arama metnini veya filtreyi değiştirmeyi dene.</p></div>`;
      $("loadMoreBtn").classList.add("hidden");
      return;
    }

    container.innerHTML = slice
      .map((w) => {
        const isFav = !!progress.favorite[w.id];
        const isRev = !!progress.review[w.id];
        const isLearned = !!progress.learned[w.id];
        const userSent = progress.sentences[w.id];
        const levelCls = w.level === "C1" ? "level-c1" : w.level === "B1" ? "level-b1" : "";
        return `
          <div class="word-row" data-id="${escapeHtml(w.id)}">
            <div class="word-row-main" data-open-id="${escapeHtml(w.id)}">
              <div class="word-row-top">
                <span class="word-row-en">${escapeHtml(w.word)}</span>
                <span class="badge badge-pos">${escapeHtml(w.pos)}</span>
                <span class="badge badge-level ${levelCls}">${escapeHtml(w.level)}</span>
                ${w.custom ? `<span class="badge" style="background:var(--fav-soft);color:var(--fav);">Özel</span>` : ""}
              </div>
              <div class="word-row-tr">${escapeHtml(w.tr)}</div>
              ${w.ex ? `<div class="word-row-ex">${escapeHtml(w.ex)}</div>` : ""}
              ${userSent ? `<div class="word-row-custom-sent">✎ ${escapeHtml(userSent)}</div>` : ""}
            </div>
            <div class="word-row-actions">
              <button class="row-icon-btn speak" data-act="speak" title="Dinle" aria-label="Dinle">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
              </button>
              <button class="row-icon-btn fav ${isFav ? "active" : ""}" data-act="fav" title="Favorilere ekle" aria-label="Favorilere ekle">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
              </button>
              <button class="row-icon-btn review ${isRev ? "active" : ""}" data-act="review" title="Tekrar karşıma çıkart" aria-label="Tekrar">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>
              </button>
              <button class="row-icon-btn learned ${isLearned ? "active" : ""}" data-act="learned" title="Öğrenildi" aria-label="Öğrenildi">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
              </button>
              ${w.custom ? `
              <button class="row-icon-btn del" data-act="delete" title="Sil" aria-label="Sil">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
              </button>` : ""}
            </div>
          </div>`;
      })
      .join("");

    $("loadMoreBtn").classList.toggle("hidden", total <= listShown);
  }

  // Event Wiring
  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchMode(tab.dataset.mode));
  });

  document.querySelectorAll(".stat-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const f = pill.dataset.quickFilter;
      $("filterSelect").value = f;
      listFilter = f;
      shuffledIds = null;
      rebuildDeck();
      if (mode === "list") {
        document.querySelectorAll(".list-pill").forEach((p) => p.classList.toggle("active", p.dataset.listFilter === f));
        renderList();
      }
    });
  });

  $("filterSelect").addEventListener("change", () => { shuffledIds = null; rebuildDeck(); });
  $("levelSelect").addEventListener("change", () => { shuffledIds = null; rebuildDeck(); });
  $("sortSelect").addEventListener("change", () => {
    shuffledIds = $("sortSelect").value === "shuffle" ? null : shuffledIds;
    rebuildDeck();
  });
  $("reshuffleBtn").addEventListener("click", () => {
    $("sortSelect").value = "shuffle";
    shuffledIds = null;
    rebuildDeck();
    showToast("Kelimeler karıştırıldı");
  });
  $("resetFilterBtn").addEventListener("click", () => {
    $("filterSelect").value = "all";
    $("levelSelect").value = "all";
    rebuildDeck();
  });

  // Flashcard interactions
  $("flashcard").addEventListener("click", (e) => {
    if (e.target.closest("button")) return;
    $("flashcard").classList.toggle("flipped");
  });
  $("flashcard").addEventListener("keydown", (e) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      $("flashcard").classList.toggle("flipped");
    }
  });
  $("fcSpeakBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    const w = currentWord();
    if (w) speakText(coreWord(w.word));
  });
  $("fcSpeakSlowBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    const w = currentWord();
    if (w) speakText(coreWord(w.word), 0.62);
  });
  $("fcSpeakBackBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    const w = currentWord();
    if (w) speakText(coreWord(w.word));
  });
  $("fcSpeakExampleBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    const w = currentWord();
    if (w) speakText(w.ex);
  });
  $("fcSpeakUserExBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    const w = currentWord();
    if (w && progress.sentences[w.id]) speakText(progress.sentences[w.id]);
  });
  $("fcFavBtnTop").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleFavorite(currentWord());
  });

  $("btnMarkFav").addEventListener("click", () => toggleFavorite(currentWord()));
  $("btnMarkLearned").addEventListener("click", () => toggleLearned(currentWord(), true));
  $("btnMarkReview").addEventListener("click", () => toggleReview(currentWord(), true));
  $("fcNextBtn").addEventListener("click", goNext);
  $("fcPrevBtn").addEventListener("click", goPrev);
  $("jumpFillBtn").addEventListener("click", () => switchMode("fill"));
  $("jumpSpeakBtn").addEventListener("click", () => switchMode("speak"));
  $("jumpSentenceBtn").addEventListener("click", () => switchMode("sentence"));

  // Fill mode events
  document.querySelectorAll("[data-fill-type]").forEach((btn) => {
    btn.addEventListener("click", () => {
      fillType = btn.dataset.fillType;
      document.querySelectorAll("[data-fill-type]").forEach((b) => b.classList.toggle("active", b === btn));
      const w = currentWord();
      if (w) renderFill(w);
    });
  });
  $("fillDifficulty").addEventListener("change", () => {
    const w = currentWord();
    if (w) renderFill(w);
  });
  $("fillSpeakBtn").addEventListener("click", () => {
    const w = currentWord();
    if (w) speakText(coreWord(w.word));
  });
  $("fillHintBtn").addEventListener("click", revealOneHint);
  $("fillCheckBtn").addEventListener("click", checkFill);
  $("fillShowAnswerBtn").addEventListener("click", revealFillAnswer);
  $("fillSkipBtn").addEventListener("click", goNext);
  $("fillNextBtn").addEventListener("click", goNext);
  $("clozeInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      if (fillResolved) goNext();
      else checkFill();
    }
  });

  // Speak mode events
  document.querySelectorAll("[data-speak-type]").forEach((btn) => {
    btn.addEventListener("click", () => {
      speakType = btn.dataset.speakType;
      document.querySelectorAll("[data-speak-type]").forEach((b) => b.classList.toggle("active", b === btn));
      const w = currentWord();
      if (w) renderSpeak(w);
    });
  });
  $("micBtn").addEventListener("click", startListening);
  $("speakListenBtn").addEventListener("click", () => {
    const w = currentWord();
    if (w) speakText(coreWord(w.word));
  });
  $("speakSlowBtn").addEventListener("click", () => {
    const w = currentWord();
    if (w) speakText(coreWord(w.word), 0.62);
  });
  $("speakRevealBtn").addEventListener("click", () => {
    const w = currentWord();
    if (w) $("speakTarget").textContent = w.word;
  });
  $("speakSelfCheckBtn").addEventListener("click", () => {
    const w = currentWord();
    if (!w) return;
    markSeen(w.id);
    const fb = $("speakFeedback");
    fb.className = "feedback-banner ok";
    fb.innerHTML = `Kaydedildi! <strong>${escapeHtml(w.word)}</strong> kelimesini sesli tekrar ettin.`;
    fb.classList.remove("hidden");
  });
  $("speakPrevBtn").addEventListener("click", goPrev);
  $("speakNextBtn").addEventListener("click", goNext);

  // Sentence mode events
  $("sentListenWordBtn").addEventListener("click", () => {
    const w = currentWord();
    if (w) speakText(coreWord(w.word));
  });
  $("sentToggleExampleBtn").addEventListener("click", () => {
    const box = $("sentExampleBox");
    const isHidden = box.classList.toggle("hidden");
    $("sentToggleExampleBtn").textContent = isHidden ? "Örnek Cümleyi Göster" : "Örnek Cümleyi Gizle";
  });
  $("sentListenExampleBtn").addEventListener("click", () => {
    const w = currentWord();
    if (w) speakText(w.ex);
  });
  $("sentReadMineBtn").addEventListener("click", () => {
    const txt = $("sentInput").value.trim();
    if (txt) speakText(txt);
    else showToast("Önce bir cümle yaz.");
  });
  $("sentSaveBtn").addEventListener("click", validateAndSaveSentence);
  $("sentDeleteSavedBtn").addEventListener("click", () => {
    const w = currentWord();
    if (!w) return;
    delete progress.sentences[w.id];
    saveProgress();
    updateStats();
    $("savedSentencesBox").classList.add("hidden");
    $("sentInput").value = "";
    showToast("Cümle silindi");
  });
  $("sentPrevBtn").addEventListener("click", goPrev);
  $("sentNextBtn").addEventListener("click", goNext);

  // List events
  $("listSearchInput").addEventListener("input", () => {
    listShown = LIST_PAGE_SIZE;
    renderList();
  });
  $("listLevelSelect").addEventListener("change", () => {
    listShown = LIST_PAGE_SIZE;
    renderList();
  });
  document.querySelectorAll(".list-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      listFilter = pill.dataset.listFilter;
      listShown = LIST_PAGE_SIZE;
      document.querySelectorAll(".list-pill").forEach((p) => p.classList.toggle("active", p === pill));
      renderList();
    });
  });
  $("loadMoreBtn").addEventListener("click", () => {
    listShown += LIST_PAGE_SIZE;
    renderList();
  });
  $("studyThisListBtn").addEventListener("click", () => {
    $("filterSelect").value = listFilter;
    $("levelSelect").value = $("listLevelSelect").value;
    shuffledIds = null;
    rebuildDeck();
    switchMode("flashcard");
  });
  $("wordListContainer").addEventListener("click", (e) => {
    const row = e.target.closest(".word-row");
    if (!row) return;
    const id = row.dataset.id;
    const w = allWords().find((x) => x.id === id);
    if (!w) return;
    const btn = e.target.closest("[data-act]");
    if (btn) {
      const act = btn.dataset.act;
      if (act === "speak") speakText(coreWord(w.word));
      if (act === "fav") { toggleFavorite(w); renderList(); }
      if (act === "review") { toggleReview(w, false); renderList(); }
      if (act === "learned") { toggleLearned(w, false); renderList(); }
      if (act === "delete") {
        if (confirm(`"${w.word}" kelimesini silmek istiyor musun?`)) {
          customWords = customWords.filter((x) => x.id !== id);
          delete progress.favorite[id];
          delete progress.learned[id];
          delete progress.review[id];
          delete progress.sentences[id];
          saveCustomWords();
          saveProgress();
          updateStats();
          renderList();
          showToast("Kelime silindi");
        }
      }
      return;
    }
    if (e.target.closest("[data-open-id]")) {
      $("filterSelect").value = listFilter;
      $("levelSelect").value = $("listLevelSelect").value;
      rebuildDeck(id);
      switchMode("flashcard");
    }
  });

  // Add Word Modal
  const openAddModal = () => {
    $("addWordModal").classList.remove("hidden");
    $("newWordEn").focus();
  };
  const closeAddModal = () => $("addWordModal").classList.add("hidden");
  $("openAddWordBtn").addEventListener("click", openAddModal);
  $("closeAddWordBtn").addEventListener("click", closeAddModal);
  $("cancelAddWordBtn").addEventListener("click", closeAddModal);
  $("addWordModal").addEventListener("click", (e) => {
    if (e.target === $("addWordModal")) closeAddModal();
  });
  $("addWordForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const en = $("newWordEn").value.trim();
    const tr = $("newWordTr").value.trim();
    if (!en || !tr) return;
    const pos = $("newWordPos").value.trim() || "n.";
    const level = $("newWordLevel").value;
    const ex = $("newWordEx").value.trim() || `I practiced using "${en}" in a sentence today.`;
    const newItem = { id: `custom_${Date.now()}`, word: en, pos, level, tr, ex, custom: true };
    customWords.unshift(newItem);
    saveCustomWords();
    $("addWordForm").reset();
    $("newWordPos").value = "adj.";
    closeAddModal();
    rebuildDeck(newItem.id);
    showToast(`"${en}" eklendi!`);
  });

  // Settings Modal
  const openSettings = () => {
    populateVoices();
    $("voiceSelect").value = settings.voiceURI || "";
    $("speechRateRange").value = settings.rate;
    $("speechRateVal").textContent = `${Number(settings.rate).toFixed(2)}x`;
    $("autoSpeakToggle").checked = !!settings.autoSpeak;
    $("autoAdvanceToggle").checked = !!settings.autoAdvance;
    $("settingsModal").classList.remove("hidden");
  };
  const closeSettings = () => $("settingsModal").classList.add("hidden");
  $("openSettingsBtn").addEventListener("click", openSettings);
  $("closeSettingsBtn").addEventListener("click", closeSettings);
  $("settingsModal").addEventListener("click", (e) => {
    if (e.target === $("settingsModal")) closeSettings();
  });
  $("voiceSelect").addEventListener("change", () => {
    settings.voiceURI = $("voiceSelect").value;
    saveSettings();
  });
  $("speechRateRange").addEventListener("input", () => {
    settings.rate = parseFloat($("speechRateRange").value);
    $("speechRateVal").textContent = `${settings.rate.toFixed(2)}x`;
    saveSettings();
  });
  $("autoSpeakToggle").addEventListener("change", () => {
    settings.autoSpeak = $("autoSpeakToggle").checked;
    saveSettings();
  });
  $("autoAdvanceToggle").addEventListener("change", () => {
    settings.autoAdvance = $("autoAdvanceToggle").checked;
    saveSettings();
  });
  $("testVoiceBtn").addEventListener("click", () => speakText("pronunciation"));
  $("resetProgressBtn").addEventListener("click", () => {
    if (confirm("Tüm favori, öğrenildi, tekrar ve yazdığın cümleleri silmek istediğine emin misin?")) {
      progress = { learned: {}, review: {}, favorite: {}, sentences: {}, seen: {}, daily: {} };
      saveProgress();
      updateStats();
      rebuildDeck();
      showToast("İlerleme sıfırlandı");
      closeSettings();
    }
  });

  // Theme toggle
  $("themeToggleBtn").addEventListener("click", () => {
    settings.theme = settings.theme === "dark" ? "light" : "dark";
    saveSettings();
    applyTheme();
  });

  // Global keyboard shortcuts (Flashcard mode)
  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (!$("addWordModal").classList.contains("hidden") || !$("settingsModal").classList.contains("hidden")) {
      if (e.key === "Escape") {
        closeAddModal();
        closeSettings();
      }
      return;
    }
    if (mode !== "flashcard") return;
    const w = currentWord();
    if (!w) return;
    if (e.key === " ") {
      e.preventDefault();
      $("flashcard").classList.toggle("flipped");
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      goNext();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      goPrev();
    } else if (e.key.toLowerCase() === "d") {
      speakText(coreWord(w.word));
    } else if (e.key.toLowerCase() === "f") {
      toggleFavorite(w);
    } else if (e.key.toLowerCase() === "r") {
      toggleReview(w, true);
    } else if (e.key.toLowerCase() === "o") {
      toggleLearned(w, true);
    }
  });

  // Boot
  applyTheme();
  updateStats();
  rebuildDeck();
})();
