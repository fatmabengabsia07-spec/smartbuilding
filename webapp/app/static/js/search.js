/* Page Recherche (SB-88) : filtres, redirection vers la page de résultats, historique */
(function () {
  "use strict";

  // Seuls ces paramètres de l'historique sont rejoués par « Relancer »
  const SEARCH_PARAMS = ["q", "sensor_id", "sensor_type", "zone", "level", "from", "to", "min_value", "max_value"];
  const $ = (id) => document.getElementById(id);

  /* ---------- utilitaires ---------- */
  function escapeHtml(v) {
    return String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function parseUtc(iso) {
    // MongoDB renvoie des dates UTC sans fuseau : on ajoute "Z" pour obtenir l'heure locale
    return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : iso + "Z");
  }
  function formatDateTime(iso) {
    const d = parseUtc(iso);
    return isNaN(d) ? "" : d.toLocaleString("fr-FR");
  }
  function formatDay(iso) {
    const d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleDateString("fr-FR");
  }
  function showAlert(message, kind) {
    $("alert-zone").innerHTML =
      `<div class="alert alert-${kind || "danger"} alert-dismissible fade show">` +
      `${escapeHtml(message)}<button type="button" class="btn-close" data-bs-dismiss="alert"></button></div>`;
  }
  function clearAlert() { $("alert-zone").innerHTML = ""; }

  /* ---------- formulaire ---------- */
  function buildParams() {
    const p = new URLSearchParams();
    const q = $("q").value.trim();
    if (q) p.set("q", q);
    if ($("level").value) p.set("level", $("level").value);
    if ($("zone").value) p.set("zone", $("zone").value);
    // Jours choisis en heure locale, convertis en UTC pour le serveur
    if ($("date-from").value) p.set("from", new Date($("date-from").value + "T00:00:00").toISOString());
    if ($("date-to").value) p.set("to", new Date($("date-to").value + "T23:59:59.999").toISOString());
    return p;
  }

  $("search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    clearAlert();
    const from = $("date-from").value;
    const to = $("date-to").value;
    if (from && to && to < from) {
      showAlert("La date de fin doit être postérieure à la date de début.");
      return;
    }
    const qs = buildParams().toString();
    window.location.href = "/resultats" + (qs ? "?" + qs : "");
  });
  $("search-form").addEventListener("reset", clearAlert);

  /* ---------- liste des zones (depuis les statistiques) ---------- */
  async function loadZones() {
    try {
      const res = await fetch("/api/v1/stats", { headers: { Accept: "application/json" } });
      const data = await res.json();
      (data.by_zone || []).forEach((z) => $("zone").add(new Option(z.name, z.name)));
    } catch (e) { /* la liste reste limitée à « Toutes » */ }
  }

  /* ---------- historique ---------- */
  function cleanParams(raw) {
    const out = {};
    SEARCH_PARAMS.forEach((k) => { if (raw[k] !== undefined && raw[k] !== "") out[k] = raw[k]; });
    return out;
  }

  function summarize(p) {
    const parts = [];
    if (p.q) parts.push("« " + p.q + " »");
    if (p.level) parts.push("Niveau " + p.level);
    if (p.zone) parts.push("Zone " + p.zone);
    if (p.sensor_id) parts.push("Capteur " + p.sensor_id);
    if (p.sensor_type) parts.push("Type " + p.sensor_type);
    if (p.from && p.to) parts.push("Du " + formatDay(p.from) + " au " + formatDay(p.to));
    else if (p.from) parts.push("Depuis le " + formatDay(p.from));
    else if (p.to) parts.push("Jusqu'au " + formatDay(p.to));
    if (p.min_value) parts.push("Valeur ≥ " + p.min_value);
    if (p.max_value) parts.push("Valeur ≤ " + p.max_value);
    return parts.length ? parts.join(" · ") : "Toutes les données";
  }

  async function loadHistory() {
    const list = $("history-list");
    try {
      const res = await fetch("/search/history?limit=50", { headers: { Accept: "application/json" } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.status);

      // On garde les 10 recherches les plus récentes, sans doublons
      const seen = new Set();
      const rows = [];
      for (const item of data.items || []) {
        const params = cleanParams(item.parameters || {});
        const key = JSON.stringify(params);
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ params, item });
        if (rows.length === 10) break;
      }

      if (!rows.length) {
        list.innerHTML = '<li class="list-group-item text-muted">Aucune recherche pour le moment.</li>';
        return;
      }
      list.innerHTML = rows.map(({ params, item }) => {
        const qs = new URLSearchParams(params).toString();
        return '<li class="list-group-item d-flex flex-wrap justify-content-between align-items-center gap-2">' +
          `<span>${escapeHtml(summarize(params))}` +
          `<span class="badge text-bg-light ms-2">${escapeHtml(item.result_count)} résultat(s)</span></span>` +
          `<span class="text-muted small">${escapeHtml(formatDateTime(item.searched_at))}</span>` +
          `<a href="/resultats${qs ? "?" + escapeHtml(qs) : ""}">Relancer</a></li>`;
      }).join("");
    } catch (e) {
      list.innerHTML = `<li class="list-group-item text-danger">Historique indisponible (${escapeHtml(e.message)}).</li>`;
    }
  }

  loadZones();
  loadHistory();
})();
