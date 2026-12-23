(() => {
  'use strict';

  const ACTIONS = Object.freeze(['familiar', 'vague', 'forget', 'wellFamiliar']);
  const MAX_WORD_DURATION_MS = 60000;

  function cleanText(value) {
    return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
  }

  function cleanInline(value) {
    return cleanText(value).replace(/\s+/g, ' ');
  }

  function escapeCsvCell(value) {
    const normalized = String(value ?? '').replace(/\r\n?/g, '\n');
    return `"${normalized.replace(/"/g, '""')}"`;
  }

  function formatAnkiBack(entry) {
    const head = [cleanInline(entry?.phonetic), cleanText(entry?.definition)].filter(Boolean).join('\n');
    const example = [cleanInline(entry?.example), cleanInline(entry?.exampleTranslation)].filter(Boolean).join('\n');
    return [head, example].filter(Boolean).join('\n\n');
  }

  function formatAnkiTags(entry) {
    const tags = ['maimemo'];
    if ((entry?.forgetCount ?? 0) > 0) tags.push('maimemo::forget');
    if ((entry?.typingErrorCount ?? 0) > 0) tags.push('maimemo::typing-error');
    return tags.join(' ');
  }

  function formatAnkiCsv(hardWords, options = {}) {
    const includeBom = options.bom !== false;
    const lines = [
      '#separator:Comma',
      '#html:false',
      '#columns:Front,Back,Tags',
      '#tags column:3'
    ];
    for (const entry of hardWords ?? []) {
      const word = cleanInline(entry?.word);
      if (!word) continue;
      lines.push([
        escapeCsvCell(word),
        escapeCsvCell(formatAnkiBack(entry)),
        escapeCsvCell(formatAnkiTags(entry))
      ].join(','));
    }
    return `${includeBom ? '\uFEFF' : ''}${lines.join('\n')}\n`;
  }

  function formatPlainText(hardWords) {
    return (hardWords ?? [])
      .map((entry) => cleanInline(entry?.word))
      .filter(Boolean)
      .join('\n');
  }

  function createSession(options = {}) {
    const maxWordDurationMs = Number.isFinite(options.maxWordDurationMs) && options.maxWordDurationMs > 0
      ? options.maxWordDurationMs
      : MAX_WORD_DURATION_MS;

    const reviewsByKey = new Map();
    const hardWordsById = new Map();
    const typingErrorKeys = new Set();
    const typingCompletionsByKey = new Map();
    const counts = { familiar: 0, vague: 0, forget: 0, wellFamiliar: 0 };
    let activeWordKey = '';
    let activeEnteredAt = null;
    let totalDurationMs = 0;
    let timedCount = 0;
    let sequence = 0;

    function wordId(word) {
      return cleanInline(word).toLowerCase();
    }

    function mergeMetadata(record, entry) {
      const phonetic = cleanInline(entry?.phonetic);
      const definition = cleanText(entry?.definition);
      const example = cleanInline(entry?.example);
      const exampleTranslation = cleanInline(entry?.exampleTranslation);
      if (phonetic) record.phonetic = phonetic;
      if (definition) record.definition = definition;
      if (example) record.example = example;
      if (exampleTranslation) record.exampleTranslation = exampleTranslation;
    }

    function ensureHardWord(entry, now) {
      const word = cleanInline(entry?.word);
      const id = wordId(word);
      if (!id) return null;
      let record = hardWordsById.get(id);
      if (!record) {
        record = {
          word,
          phonetic: '',
          definition: '',
          example: '',
          exampleTranslation: '',
          forgetCount: 0,
          typingErrorCount: 0,
          updatedAt: now,
          order: ++sequence
        };
        hardWordsById.set(id, record);
      } else {
        record.word = word;
        record.updatedAt = now;
        record.order = ++sequence;
      }
      mergeMetadata(record, entry);
      return record;
    }

    function onWordEnter(wordKey, now = Date.now()) {
      const key = typeof wordKey === 'string' ? wordKey : '';
      if (!key) {
        activeWordKey = '';
        activeEnteredAt = null;
        return;
      }
      if (key !== activeWordKey) {
        activeWordKey = key;
        activeEnteredAt = typeof now === 'number' ? now : Date.now();
      }
    }

    function recordFeedback(entry = {}) {
      const action = entry.action;
      const word = cleanInline(entry.word);
      if (!ACTIONS.includes(action) || !word) return false;
      const now = typeof entry.now === 'number' ? entry.now : Date.now();
      const key = typeof entry.wordKey === 'string' && entry.wordKey ? entry.wordKey : word;
      const id = wordId(word);
      const existing = reviewsByKey.get(key);

      if (existing) {
        if (existing.action !== action) {
          counts[existing.action] = Math.max(0, counts[existing.action] - 1);
          counts[action] += 1;
          if (existing.action === 'forget' && action !== 'forget') {
            const hard = hardWordsById.get(id);
            if (hard) {
              hard.forgetCount = Math.max(0, hard.forgetCount - 1);
              if (hard.forgetCount === 0 && hard.typingErrorCount === 0) {
                hardWordsById.delete(id);
              }
            }
          } else if (existing.action !== 'forget' && action === 'forget') {
            const hard = ensureHardWord(entry, now);
            if (hard) hard.forgetCount += 1;
          }
          existing.action = action;
        }
        const hard = hardWordsById.get(id);
        if (hard) mergeMetadata(hard, entry);
        return true;
      }

      let durationMs = null;
      if (activeWordKey === key && activeEnteredAt !== null) {
        const elapsed = now - activeEnteredAt;
        if (elapsed > 0 && elapsed <= maxWordDurationMs) {
          durationMs = elapsed;
          totalDurationMs += elapsed;
          timedCount += 1;
        }
      }

      reviewsByKey.set(key, { word, action, durationMs, timestamp: now });
      counts[action] += 1;

      if (action === 'forget') {
        const hard = ensureHardWord(entry, now);
        if (hard) hard.forgetCount += 1;
      } else {
        const hard = hardWordsById.get(id);
        if (hard) mergeMetadata(hard, entry);
      }

      if (activeWordKey === key) {
        activeWordKey = '';
        activeEnteredAt = null;
      }
      return true;
    }

    function rollbackFeedback(wordKey) {
      const key = typeof wordKey === 'string' ? wordKey : '';
      if (!key || !reviewsByKey.has(key)) return false;
      const existing = reviewsByKey.get(key);
      reviewsByKey.delete(key);
      counts[existing.action] = Math.max(0, counts[existing.action] - 1);
      if (typeof existing.durationMs === 'number' && existing.durationMs > 0) {
        totalDurationMs = Math.max(0, totalDurationMs - existing.durationMs);
        timedCount = Math.max(0, timedCount - 1);
      }
      if (existing.action === 'forget') {
        const id = wordId(existing.word);
        const hard = hardWordsById.get(id);
        if (hard) {
          hard.forgetCount = Math.max(0, hard.forgetCount - 1);
          if (hard.forgetCount === 0 && hard.typingErrorCount === 0) {
            hardWordsById.delete(id);
          }
        }
      }
      return true;
    }

    function recordTypingError(entry = {}) {
      const word = cleanInline(entry.word);
      if (!word) return false;
      const now = typeof entry.now === 'number' ? entry.now : Date.now();
      const key = typeof entry.wordKey === 'string' && entry.wordKey ? entry.wordKey : word;
      const hard = ensureHardWord(entry, now);
      if (!hard) return false;
      if (!typingErrorKeys.has(key)) {
        typingErrorKeys.add(key);
        hard.typingErrorCount += 1;
      }
      return true;
    }

    function recordTypingComplete(entry = {}) {
      const word = cleanInline(entry.word);
      if (!word) return false;
      const key = typeof entry.wordKey === 'string' && entry.wordKey ? entry.wordKey : word;
      const previous = typingCompletionsByKey.get(key);
      typingCompletionsByKey.set(key, { hadError: Boolean(previous?.hadError || entry.hadError) });
      const hard = hardWordsById.get(wordId(word));
      if (hard) mergeMetadata(hard, entry);
      return true;
    }

    function removeHardWord(word) {
      const id = wordId(word);
      if (!id) return false;
      return hardWordsById.delete(id);
    }

    function reset() {
      reviewsByKey.clear();
      hardWordsById.clear();
      typingErrorKeys.clear();
      typingCompletionsByKey.clear();
      for (const action of ACTIONS) counts[action] = 0;
      activeWordKey = '';
      activeEnteredAt = null;
      totalDurationMs = 0;
      timedCount = 0;
      sequence = 0;
    }

    function getSummary() {
      const totalReviews = reviewsByKey.size;
      const known = counts.familiar + counts.wellFamiliar;
      const knownRate = totalReviews > 0 ? Math.round((known / totalReviews) * 100) : null;
      const avgSeconds = timedCount > 0 ? Number((totalDurationMs / timedCount / 1000).toFixed(1)) : null;
      const typedTotal = typingCompletionsByKey.size;
      let typedClean = 0;
      for (const item of typingCompletionsByKey.values()) {
        if (!item.hadError) typedClean += 1;
      }
      const typedCleanRate = typedTotal > 0 ? Math.round((typedClean / typedTotal) * 100) : null;
      const hardWords = [...hardWordsById.values()]
        .sort((a, b) => b.order - a.order)
        .map((record) => {
          const reasons = [];
          if (record.forgetCount > 0) reasons.push('forget');
          if (record.typingErrorCount > 0) reasons.push('typing-error');
          return {
            word: record.word,
            phonetic: record.phonetic,
            definition: record.definition,
            example: record.example,
            exampleTranslation: record.exampleTranslation,
            forgetCount: record.forgetCount,
            typingErrorCount: record.typingErrorCount,
            reasons,
            updatedAt: record.updatedAt
          };
        });
      return {
        totalReviews,
        counts: { ...counts },
        knownRate,
        avgSeconds,
        typedTotal,
        typedCleanRate,
        hardWords,
        hardWordCount: hardWords.length
      };
    }

    return Object.freeze({
      onWordEnter,
      recordFeedback,
      rollbackFeedback,
      recordTypingError,
      recordTypingComplete,
      removeHardWord,
      reset,
      getSummary
    });
  }

  globalThis.MaimemoSessionTracker = Object.freeze({
    ACTIONS,
    MAX_WORD_DURATION_MS,
    escapeCsvCell,
    formatAnkiBack,
    formatAnkiTags,
    formatAnkiCsv,
    formatPlainText,
    createSession
  });
})();
