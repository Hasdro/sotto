// Human labels for raw keys (SS-401). The names live on the server (GET /api/owner/registry, from
// seed/registry.json); this file only looks them up and draws them: the name, its one-line
// description and the raw key as 12 px grey subtext. It also links decision and requirement codes
// (D-059, R1) to their entries on the glossary page.
// Classic script, loaded after shared.js (it calls its h and api) and before the page scripts:
// browser global window.Labels; node:test loads the pure helpers through module.exports.
(() => {
  const GLOSSARY_URL = "/owner/glossary.html";
  const CODE_RE = /\b(D-\d{3}|R\d{1,2}a?)\b/g;

  // "Meets R1 · p95" -> ["Meets ", { code: "R1" }, " · p95"].
  function splitCodes(text) {
    const s = String(text ?? "");
    const out = [];
    let at = 0;
    for (const m of s.matchAll(CODE_RE)) {
      if (m.index > at) out.push(s.slice(at, m.index));
      out.push({ code: m[1] });
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(s.slice(at));
    return out;
  }

  // The registry answer as lookups by raw key: featureEntry(id), promptEntry(id) and
  // engineEntry(key) give { id, name, description } or null. An engine key no entry names may
  // match a pattern (a company's own integration source): its name is the pattern's name plus
  // the rest of the key.
  function makeIndex(reg) {
    const byId = (list) => new Map((list || []).map((e) => [e.id, e]));
    const features = byId(reg?.features);
    const prompts = byId(reg?.prompts);
    const stages = byId(reg?.stages);
    const engine = byId(reg?.engine_settings);
    const patterns = reg?.engine_patterns || [];
    return {
      groups: [...(reg?.feature_groups || [])],
      featureEntry: (id) => features.get(id) || null,
      promptEntry: (id) => prompts.get(id) || null,
      stageEntry: (id) => stages.get(id) || null,
      engineEntry: (key) => {
        const hit = engine.get(key);
        if (hit) return hit;
        const p = patterns.find((x) => key.startsWith(x.prefix) && key.length > x.prefix.length);
        if (!p) return null;
        return {
          id: key,
          name: `${p.name}: ${key.slice(p.prefix.length)}`,
          description: p.description,
        };
      },
    };
  }

  // Audit actions whose detail starts with a registry key, and which lookup names that key.
  const AUDIT_KINDS = [
    [/^(owner\.)?features\./, "featureEntry"],
    [/^(owner\.)?engine\./, "engineEntry"],
    [/^(owner\.)?prompt\./, "promptEntry"],
    [/^(owner\.route\.|routing_job\.|owner\.stage\.)/, "stageEntry"],
  ];
  // "verdicts.skip=false" under owner.engine.platform.set ->
  // { name: "Allow staying silent", key: "verdicts.skip", rest: " = false" }; null otherwise.
  function auditSubject(index, action, detail) {
    const kind = AUDIT_KINDS.find(([re]) => re.test(action || ""))?.[1];
    const m = /^([A-Za-z0-9_.:-]+)([\s\S]*)$/.exec(String(detail ?? ""));
    if (!index || !kind || !m) return null;
    const entry = index[kind](m[1]);
    if (!entry) return null;
    const rest = m[2].startsWith("=") ? ` = ${m[2].slice(1)}` : m[2];
    return { name: entry.name, key: m[1], rest };
  }

  // A row label: the human name, then its description and the raw key on lines of their own.
  // With no name at all the raw key is all there is, so it stays the label (never blank).
  function labelNodes(entry, key) {
    if (!entry?.name || entry.name === key) return [h("span", { class: "label-name" }, key)];
    return [
      h("span", { class: "label-name" }, entry.name),
      entry.description ? h("span", { class: "label-desc" }, entry.description) : null,
      h("span", { class: "raw-key" }, key),
    ];
  }

  // Text with each decision or requirement code linked to its glossary entry.
  function codeLinks(text) {
    return splitCodes(text).map((p) =>
      typeof p === "string"
        ? p
        : h("a", { class: "code-link", href: `${GLOSSARY_URL}#${p.code}` }, p.code),
    );
  }
  // The same as one span, for a .status badge: it spaces its children apart, so the words and the
  // links in one sentence have to share a single child.
  const codeSpan = (text) => h("span", {}, codeLinks(text));

  // The registry, fetched once per page; a failed fetch is tried again on the next call.
  let loading = null;
  function load() {
    if (!loading)
      loading = api("/api/owner/registry").then(makeIndex, (err) => {
        loading = null;
        throw err;
      });
    return loading;
  }

  if (typeof window === "object")
    window.Labels = { load, labelNodes, codeLinks, codeSpan, auditSubject, GLOSSARY_URL };
  if (typeof module === "object" && module.exports)
    module.exports = { splitCodes, makeIndex, auditSubject, GLOSSARY_URL };
})();
