/**
 * Plan states (R3): trial (default 14 days, seat + minute limits, banner with days left),
 * active, expired/suspended (sign-in works, calls blocked, data kept 30 days). Sample data until
 * Phase 5 reads the company's plan from Supabase (P5.5); the banner rules below stay.
 */
export type PlanState = "trial" | "active" | "expired" | "suspended";

export type Plan = {
  state: PlanState;
  /** ISO date-time; trials only. */
  trialEndsAt: string | null;
  seats: { used: number; limit: number };
  minutes: { used: number; limit: number };
};

const DAY_MS = 86_400_000;
export const TRIAL_DAYS = 14;
export const REMIND_DAYS = 3; // R3: reminder 3 days before the trial ends

/** The demo company's plan: a trial that started 5 days ago (so it always shows 9 days left). */
export function samplePlan(now: number = Date.now()): Plan {
  return {
    state: "trial",
    trialEndsAt: new Date(now + (TRIAL_DAYS - 5) * DAY_MS).toISOString(),
    seats: { used: 3, limit: 5 },
    minutes: { used: 412, limit: 1000 },
  };
}

export type Banner =
  | { kind: "trial"; daysLeft: number; urgent: boolean }
  | { kind: "blocked"; reason: "expired" | "suspended" }
  | null;

/** What the banner says for a plan at `now`. Whole days, rounded up: "1 day left" until the end. */
export function bannerFor(plan: Plan, now: number = Date.now()): Banner {
  if (plan.state === "expired" || plan.state === "suspended") {
    return { kind: "blocked", reason: plan.state };
  }
  if (plan.state !== "trial" || plan.trialEndsAt === null) return null;
  const msLeft = Date.parse(plan.trialEndsAt) - now;
  if (msLeft <= 0) return { kind: "blocked", reason: "expired" };
  const daysLeft = Math.ceil(msLeft / DAY_MS);
  return { kind: "trial", daysLeft, urgent: daysLeft <= REMIND_DAYS };
}

/** UX2-10: the trial line stays quiet until this many days are left… */
export const TRIAL_QUIET_DAYS = 7;
/** …or until seats or minutes reach this share of the plan's limit. */
export const LIMIT_WARN_SHARE = 0.8;

/** Whether a seat or minute limit is at least 80 % used. */
export function nearLimit(plan: Plan): boolean {
  const share = (u: { used: number; limit: number }) => (u.limit > 0 ? u.used / u.limit : 0);
  return share(plan.seats) >= LIMIT_WARN_SHARE || share(plan.minutes) >= LIMIT_WARN_SHARE;
}

/** UX2-10: a trial banner shows only with ≤ 7 days left or a limit ≥ 80 % used; a blocked plan
 * always shows. */
export function bannerShown(banner: Banner, plan: Plan): boolean {
  if (!banner) return false;
  if (banner.kind === "blocked") return true;
  return banner.daysLeft <= TRIAL_QUIET_DAYS || nearLimit(plan);
}
