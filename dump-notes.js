/* Phase 7.15: Distraction Dump note rules (pure; no DOM).
   - Titles: the user's manual title, else the first 4 words of the note. No AI titles.
   - Lifetime: 48 hours from capture. When 12 hours or less remain, the user can extend by 48 hours, as often as needed. */
(function (root) {
    'use strict';
    const HOUR = 3600000;
    const TTL_MS = 48 * HOUR;
    const EXTEND_MS = 48 * HOUR;
    const EXTEND_WINDOW_MS = 12 * HOUR;
    const TITLE_WORDS = 4;

    function titleFor(note) {
        const manual = String(note?.title || '').trim();
        if (manual) return manual;
        const words = String(note?.text || '').trim().split(/\s+/).filter(Boolean);
        return words.slice(0, TITLE_WORDS).join(' ') || 'Untitled note';
    }

    function expiresAt(note) {
        const set = Number(note?.expires_at);
        if (Number.isFinite(set) && set > 0) return set;
        return Number(note?.created_at || 0) + TTL_MS;
    }

    function remaining(note, now = Date.now()) { return expiresAt(note) - now; }
    function alive(note, now = Date.now()) { return remaining(note, now) > 0; }
    function canExtend(note, now = Date.now()) {
        const left = remaining(note, now);
        return left > 0 && left <= EXTEND_WINDOW_MS;
    }
    // Returns a new note, or the same note when it cannot be extended yet.
    function extend(note, now = Date.now()) {
        if (!canExtend(note, now)) return note;
        return { ...note, expires_at: expiresAt(note) + EXTEND_MS };
    }
    function formatRemaining(note, now = Date.now()) {
        const diff = remaining(note, now);
        if (diff <= 0) return 'Expired';
        const hours = Math.floor(diff / HOUR);
        if (hours > 0) return `${hours}h remaining`;
        return `${Math.floor(diff / 60000)}m remaining`;
    }

    const api = { TTL_MS, EXTEND_MS, EXTEND_WINDOW_MS, TITLE_WORDS, titleFor, expiresAt, remaining, alive, canExtend, extend, formatRemaining };
    root.TaskitatorDumpNotes = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
