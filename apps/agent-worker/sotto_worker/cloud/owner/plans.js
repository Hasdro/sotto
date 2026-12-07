// One plan list for the owner console (SS-308), ordered by size (seats, then minutes). Same
// figures as PLANS in cloud/store.py; tests/cloud/test_owner_company_page.py fails if they drift.
// team and custom stay listed: they have no Zoho billing path yet (owner decision Q1).
const OWNER_PLANS = [
  { id: "trial", seats: 3, minutes: 300, days: 14 },
  { id: "starter", seats: 3, minutes: 2000 },
  { id: "growth", seats: 10, minutes: 5000 },
  { id: "team", seats: 20, minutes: 10000 },
  { id: "custom", seats: 50, minutes: 50000 },
  { id: "scale", seats: 100, minutes: 20000 },
];

function planLabel(p) {
  const name = p.id.charAt(0).toUpperCase() + p.id.slice(1);
  const days = p.days ? ` · ${p.days} days` : "";
  return `${name}${days} · ${p.seats.toLocaleString()} ${plural(p.seats, "seat")} · ${p.minutes.toLocaleString()} min`;
}

// Fills a <select> with every plan; `selected` (default: the first) is the chosen one.
function fillPlanSelect(select, selected) {
  select.replaceChildren(
    ...OWNER_PLANS.map((p) => {
      const o = document.createElement("option");
      o.value = p.id;
      o.textContent = planLabel(p);
      return o;
    }),
  );
  select.value = selected || OWNER_PLANS[0].id;
}

if (typeof window === "object")
  window.OwnerPlans = { list: OWNER_PLANS, planLabel, fillPlanSelect };
