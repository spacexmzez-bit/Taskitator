/* Phase 7.16: one place for "what day is it?". Taskitator runs on Riyadh time (UTC+3, no daylight saving) everywhere,
   whatever the device's own timezone is. A calendar day is never taken from the UTC date (that is wrong from 00:00 to 03:00 Riyadh).
   Stored timestamps stay UTC instants; only the day they fall on is worked out here. Pure; no DOM. */
(function (root) {
    'use strict';
    const ZONE = 'Asia/Riyadh', OFFSET = 3 * 3600000, DAY = 86400000;
    const ISO = /^\d{4}-\d{2}-\d{2}$/;

    function toMs(value) {
        if (value instanceof Date) return value.getTime();
        if (typeof value === 'number') return value;
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : NaN;
    }
    // The Riyadh calendar day (YYYY-MM-DD) of an instant. `hour` is the "new day begins at" setting (0 to 4).
    function day(value = Date.now(), hour = 0) {
        const ms = toMs(value);
        if (!Number.isFinite(ms)) return '';
        const h = Number.isInteger(hour) && hour >= 0 && hour <= 4 ? hour : 0;
        return new Date(ms + OFFSET - h * 3600000).toISOString().slice(0, 10);
    }
    // Add whole days to a YYYY-MM-DD string.
    function shift(date, n) {
        if (!ISO.test(date)) return '';
        return new Date(Date.parse(date + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
    }
    // Riyadh wall-clock parts of an instant.
    function parts(value = Date.now()) {
        const ms = toMs(value);
        if (!Number.isFinite(ms)) return null;
        const d = new Date(ms + OFFSET);
        return { date: d.toISOString().slice(0, 10), year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
            hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), weekday: d.getUTCDay() };
    }
    // The Riyadh day setting from stored settings.
    function dayStartHour(settings) {
        const h = Number.parseInt(settings?.day_start_hour, 10);
        return Number.isInteger(h) && h >= 0 && h <= 4 ? h : 0;
    }
    const api = { ZONE, OFFSET, DAY, day, shift, parts, dayStartHour };
    root.TaskitatorTime = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
