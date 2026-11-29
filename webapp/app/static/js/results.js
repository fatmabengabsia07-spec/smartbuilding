/* Page Résultats (SB-89) : DataTables (pagination et tri côté serveur),
   détails d'un log, export CSV. Les données viennent de GET /search. */
(function () {
  "use strict";

  const $ = window.jQuery;
  const SEARCH_PARAMS = ["q", "sensor_id", "sensor_type", "zone", "level", "from", "to", "min_value", "max_value"];
  const PAGE_SIZE = 50;
  const EXPORT_LIMIT = 10000;
  const LEVEL_COLORS = { DEBUG: "secondary", INFO: "info", WARNING: "warning", ERROR: "danger", CRITICAL: "dark" };
  const DETAIL_ORDER = ["@timestamp", "level", "sensor_id", "sensor_type", "zone", "value", "unit",
                        "message", "source", "file_id", "event_id", "tags", "_index", "_id"];
  const HTTP_MESSAGES = {
    400: "Paramètres de recherche invalides.",
    429: "Trop de recherches : réessayez dans une minute.",
    503: "Elasticsearch est indisponible.",
  };

  // Filtres de la recherche, lus dans l'URL
  const urlParams = new URLSearchParams(window.location.search);
  const baseParams = new URLSearchParams();
  SEARCH_PARAMS.forEach((k) => { const v = urlParams.get(k); if (v) baseParams.set(k, v); });

  /* ---------- utilitaires ---------- */
  function escapeHtml(v) {
    return String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function parseUtc(iso) {
    // Date UTC sans fuseau : on ajoute "Z" pour obtenir l'heure locale
    return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : iso + "Z");
  }
  function formatDateTime(iso) {
    const d = parseUtc(iso);
    return isNaN(d) ? String(iso === null || iso === undefined ? "" : iso) : d.toLocaleString("fr-FR");
  }
  function formatDay(iso) {
    const d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleDateString("fr-FR");
  }
  function showAlert(message, kind) {
    document.getElementById("alert-zone").innerHTML =
      `<div class="alert alert-${kind || "danger"} alert-dismissible fade show">` +
      `${escapeHtml(message)}<button type="button" class="btn-close" data-bs-dismiss="alert"></button></div>`;
  }
  function clearAlert() { document.getElementById("alert-zone").innerHTML = ""; }

  function summarize(p) {
    const parts = [];
    if (p.get("q")) parts.push("« " + p.get("q") + " »");
    if (p.get("level")) parts.push("Niveau " + p.get("level"));
    if (p.get("zone")) parts.push("Zone " + p.get("zone"));
    if (p.get("sensor_id")) parts.push("Capteur " + p.get("sensor_id"));
    if (p.get("sensor_type")) parts.push("Type " + p.get("sensor_type"));
    if (p.get("from") && p.get("to")) parts.push("Du " + formatDay(p.get("from")) + " au " + formatDay(p.get("to")));
    else if (p.get("from")) parts.push("Depuis le " + formatDay(p.get("from")));
    else if (p.get("to")) parts.push("Jusqu'au " + formatDay(p.get("to")));
    if (p.get("min_value")) parts.push("Valeur ≥ " + p.get("min_value"));
    if (p.get("max_value")) parts.push("Valeur ≤ " + p.get("max_value"));
    return parts.length ? parts.join(" · ") : "Toutes les données";
  }

  /* ---------- en-tête : total et export ---------- */
  function updateTotal(total) {
    document.getElementById("results-title").textContent =
      total === 0 ? "Aucun résultat" : `${total.toLocaleString("fr-FR")} résultat${total > 1 ? "s" : ""}`;
  }
  function updateExport(sort, order, total) {
    const p = new URLSearchParams(baseParams);
    p.set("sort", sort);
    p.set("order", order);
    document.getElementById("export-btn").href = "/search/export?" + p.toString();
    document.getElementById("export-note").textContent = total > EXPORT_LIMIT
      ? `Export limité aux ${EXPORT_LIMIT.toLocaleString("fr-FR")} premiers résultats.` : "";
  }

  /* ---------- rendu des cellules ---------- */
  function levelBadge(v) {
    if (!v) return "—";
    return `<span class="badge text-bg-${LEVEL_COLORS[v] || "secondary"}">${escapeHtml(v)}</span>`;
  }
  function messageCell(v) {
    return `<span class="msg-cell" title="${escapeHtml(v)}">${escapeHtml(v)}</span>`;
  }

  /* ---------- fenêtre de détails ---------- */
  function detailValue(key, value) {
    if (value === null || value === undefined || value === "") return "—";
    if (key === "@timestamp") return `${formatDateTime(value)} (${value})`;
    if (Array.isArray(value)) return value.join(", ");
    if (typeof value === "object") return JSON.stringify(value);
    return value;
  }
  function showDetails(row) {
    const keys = DETAIL_ORDER.filter((k) => k in row)
      .concat(Object.keys(row).filter((k) => !DETAIL_ORDER.includes(k)));
    document.getElementById("detail-body").innerHTML = keys.map((k) =>
      `<tr><th scope="row" class="text-nowrap w-25">${escapeHtml(k)}</th>` +
      `<td class="detail-value">${escapeHtml(detailValue(k, row[k]))}</td></tr>`).join("");
    bootstrap.Modal.getOrCreateInstance(document.getElementById("detail-modal")).show();
  }

  /* ---------- tableau (pagination et tri côté serveur) ---------- */
  document.getElementById("results-filters").textContent = "Filtres : " + summarize(baseParams);
  updateExport("date", "desc", 0);

  const table = $("#results-table").DataTable({
    serverSide: true,
    processing: true,
    searching: false,
    lengthChange: false,
    pageLength: PAGE_SIZE,
    autoWidth: false,
    order: [[0, "desc"]],
    dom: "rt<'row mt-3 align-items-center'<'col-md-6'i><'col-md-6'p>>",
    language: {
      processing: '<div class="spinner-border spinner-border-sm text-primary me-2" role="status"></div>Chargement…',
      emptyTable: "Aucun log ne correspond à votre recherche.",
      zeroRecords: "Aucun log ne correspond à votre recherche.",
      info: "Affichage de _START_ à _END_ sur _TOTAL_ logs",
      infoEmpty: "",
      infoFiltered: "",
      paginate: { first: "«", previous: "Précédent", next: "Suivant", last: "»" },
    },
    columns: [
      { data: "@timestamp", name: "date", defaultContent: "",
        render: (v, type) => (type === "display" ? escapeHtml(formatDateTime(v)) : v) },
      { data: "level", name: "level", defaultContent: "",
        render: (v, type) => (type === "display" ? levelBadge(v) : v) },
      { data: "zone", name: "zone", defaultContent: "—",
        render: (v, type) => (type === "display" ? escapeHtml(v) : v) },
      { data: "message", orderable: false, defaultContent: "",
        render: (v, type) => (type === "display" ? messageCell(v) : v) },
      { data: null, orderable: false, className: "text-end", defaultContent: "",
        render: () => '<button type="button" class="btn btn-outline-secondary btn-sm btn-details">Détails</button>' },
    ],
    ajax: function (dt, callback) {
      clearAlert();
      const col = dt.columns[dt.order[0].column];
      const dir = dt.order[0].dir;
      const params = new URLSearchParams(baseParams);
      params.set("page", Math.floor(dt.start / dt.length) + 1);
      params.set("per_page", dt.length);
      params.set("sort", col.name);
      params.set("order", dir);
      if (dt.draw > 1) params.set("history", "0"); // seule la première recherche entre dans l'historique

      fetch("/search?" + params.toString(), { headers: { Accept: "application/json" } })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || HTTP_MESSAGES[res.status] || `Erreur ${res.status}.`);
          return data;
        })
        .then((json) => {
          updateTotal(json.total);
          updateExport(col.name, dir, json.total);
          callback({ draw: dt.draw, recordsTotal: json.total, recordsFiltered: json.total, data: json.items || [] });
        })
        .catch((err) => {
          showAlert(err.message);
          callback({ draw: dt.draw, recordsTotal: 0, recordsFiltered: 0, data: [] });
        });
    },
  });

  $("#results-table tbody").on("click", "button.btn-details", function () {
    const row = table.row($(this).closest("tr")).data();
    if (row) showDetails(row);
  });
})();
