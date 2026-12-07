/**
 * Pure helpers for the idle Call workspace's "Up next" section (extracted from HomeScreen, D-154):
 * today boundary, an agent's own open questions from local calls, and the formatted "Next: …" line.
 */
import type { DeviceCall } from "../../lib/deviceHistory";
import { daysFromToday, formatTime, formatWeekday } from "../../lib/format";
import type { Locale } from "../../lib/i18n";
import type { useI18n } from "../../lib/locale";
import type { MeetingCandidate } from "../crm/api";

export function startOfToday(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** UX-25: questions this agent sent to the manager, newest first, from calls on this device
 * (agents cannot list the company inbox, draft D-050 (backlog)). */
export function myQuestions(calls: readonly DeviceCall[], max = 3): string[] {
  const out: string[] = [];
  for (const c of calls) {
    for (const e of [...c.transcript].reverse()) {
      const q = e.kind === "escalation" ? e.text.trim() : "";
      if (q && !out.includes(q)) out.push(q);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** UX-43b: the next-meeting line, or a plain ready line. UX-002: a meeting on another day says
 * "tomorrow" or its weekday, so Monday's 11:00 never reads as today's. */
export function nextLine(
  t: ReturnType<typeof useI18n>["t"],
  locale: Locale,
  next: MeetingCandidate | null,
  now: Date = new Date(),
): string {
  if (!next || Number.isNaN(new Date(next.start).getTime())) return t("home.ready");
  // The title is often Latin inside an Arabic line: isolate its direction (FSI … PDI, UX-41).
  const title = `\u2068${next.title || t("meetings.untitled")}\u2069`;
  const time = formatTime(next.start, locale);
  const days = daysFromToday(next.start, now);
  if (days === 0) return t("home.next", { title, time });
  if (days === 1) return t("home.nextTomorrow", { title, time });
  return t("home.nextOn", { title, day: formatWeekday(next.start, locale), time });
}
