// One timestamp format and one pluralisation helper for the owner console (SS-402, SS-403).
// Classic script (loaded after shared.js, before the page scripts); also loadable by node:test.

const GST_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const GST_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Dubai",
  year: "numeric",
  month: "numeric",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

// "04 Dec 2026, 21:40 GST" for an epoch-ms value; "—" when there is no time.
function fmtTime(ms) {
  if (!ms) return "—";
  const p = {};
  for (const { type, value } of GST_PARTS.formatToParts(new Date(ms))) p[type] = value;
  return `${p.day} ${GST_MONTHS[Number(p.month) - 1]} ${p.year}, ${p.hour}:${p.minute} GST`;
}

// "one" for exactly 1, otherwise "many" (default: one + "s"). Callers write the number themselves.
function plural(n, one, many) {
  return n === 1 ? one : (many ?? `${one}s`);
}

// The relative phrase ("9 days ago", "in 2 h"), only ever shown beside the absolute time.
function agoText(ms, now) {
  const d = now - ms;
  const abs = Math.abs(d);
  if (abs < 60000) return "just now";
  let n;
  let unit;
  if (abs < 3600000) {
    n = Math.round(abs / 60000);
    unit = "min";
  } else if (abs < 86400000) {
    n = Math.round(abs / 3600000);
    unit = "h";
  } else {
    n = Math.round(abs / 86400000);
    unit = plural(n, "day", "days");
  }
  return d < 0 ? `in ${n} ${unit}` : `${n} ${unit} ago`;
}

// "04 Dec 2026, 21:40 GST (9 days ago)"; "never" when there is no time.
function fmtTimeWithAgo(ms, now = Date.now()) {
  if (!ms) return "never";
  return `${fmtTime(ms)} (${agoText(ms, now)})`;
}

if (typeof module === "object" && module.exports)
  module.exports = { fmtTime, fmtTimeWithAgo, plural };
