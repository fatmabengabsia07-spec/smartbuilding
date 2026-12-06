/* Accueil : section « Fichiers et historique » (métadonnées MongoDB).
   Données : GET /api/v1/metadata/stats, rafraîchies toutes les 30 s. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const REFRESH_MS = 30000;
  const GREEN = "#0f7355";
  const STATUS = {
    uploaded: ["Envoyé", "#6c757d"],
    validating: ["Validation", "#0dcaf0"],
    queued: ["En file", "#ffc107"],
    ingesting: ["Ingestion", "#0d6efd"],
    indexed: ["Indexé", "#198754"],
    error: ["Erreur", "#dc3545"],
  };
  let statusChart = null;
  let uploadsChart = null;

  /* ---------- utilitaires ---------- */
  function escapeHtml(v) {
    return String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function formatNumber(n) { return Number(n || 0).toLocaleString("fr-FR"); }
  function formatSize(b) {
    b = Number(b || 0);
    if (b < 1024) return b + " o";
    if (b < 1048576) return (b / 1024).toFixed(1).replace(".", ",") + " Ko";
    if (b < 1073741824) return (b / 1048576).toFixed(1).replace(".", ",") + " Mo";
    return (b / 1073741824).toFixed(2).replace(".", ",") + " Go";
  }
  function formatDate(iso) {
    // Dates UTC sans fuseau : on ajoute "Z" pour afficher l'heure locale
    const d = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : iso + "Z");
    return isNaN(d) ? "" : d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }
  function countOf(list, name) {
    const item = (list || []).find((x) => x.name === name);
    return item ? item.count : 0;
  }
  function last14Days() {
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() - i);
      days.push(d.toISOString().slice(0, 10)); // jours en UTC, comme le serveur
    }
    return days;
  }

  /* ---------- indicateurs ---------- */
  function renderKpis(data) {
    const f = data.files;
    const indexed = countOf(f.by_status, "indexed");
    const failed = countOf(f.by_status, "error");
    $("meta-size").textContent = formatSize(f.size_bytes);
    $("meta-avg").textContent = indexed ? formatNumber(Math.round(f.logs_total / indexed)) : "—";
    $("meta-success").textContent = indexed + failed ? Math.round((indexed / (indexed + failed)) * 100) + " %" : "—";

    const s = data.searches;
    $("meta-searches").textContent = formatNumber(s.total);
    $("meta-searches-sub").textContent = s.total
      ? `${Math.round((s.cached / s.total) * 100)} % depuis le cache · ${formatNumber(s.last_24h)} sur 24 h`
      : "Aucune recherche";
  }

  /* ---------- graphiques ---------- */
  function renderStatus(byStatus) {
    const labels = byStatus.map((x) => (STATUS[x.name] || [x.name])[0]);
    const values = byStatus.map((x) => x.count);
    const colors = byStatus.map((x) => (STATUS[x.name] || [null, "#adb5bd"])[1]);
    if (!statusChart) {
      statusChart = new Chart($("status-chart"), {
        type: "doughnut",
        data: { labels, datasets: [{ data: values, backgroundColor: colors }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } },
      });
    } else {
      statusChart.data.labels = labels;
      statusChart.data.datasets[0].data = values;
      statusChart.data.datasets[0].backgroundColor = colors;
      statusChart.update();
    }
  }

  function renderUploads(perDay) {
    const byDate = {};
    perDay.forEach((x) => { byDate[x.date] = x.files; });
    const days = last14Days();
    const labels = days.map((d) => d.slice(8, 10) + "/" + d.slice(5, 7));
    const values = days.map((d) => byDate[d] || 0);
    if (!uploadsChart) {
      uploadsChart = new Chart($("uploads-chart"), {
        type: "bar",
        data: { labels, datasets: [{ label: "Fichiers", data: values, backgroundColor: GREEN }] },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
        },
      });
    } else {
      uploadsChart.data.labels = labels;
      uploadsChart.data.datasets[0].data = values;
      uploadsChart.update();
    }
  }

  /* ---------- tableaux ---------- */
  function renderTop(items) {
    $("top-body").innerHTML = items.length
      ? items.map((f) =>
          `<tr><td class="text-break">${escapeHtml(f.original_name)}</td>` +
          `<td class="text-end">${formatNumber(f.logs_count)}</td>` +
          `<td class="text-end text-nowrap">${escapeHtml(formatSize(f.size_bytes))}</td></tr>`).join("")
      : '<tr><td colspan="3" class="text-muted">Aucun fichier indexé pour le moment.</td></tr>';
  }
  function renderErrors(items) {
    $("errors-body").innerHTML = items.length
      ? items.map((f) =>
          `<tr><td class="text-break">${escapeHtml(f.original_name)}</td>` +
          `<td class="small">${escapeHtml(f.error_message || "—")}</td>` +
          `<td class="text-nowrap small">${escapeHtml(formatDate(f.uploaded_at))}</td></tr>`).join("")
      : '<tr><td colspan="3" class="text-muted">Aucune erreur d\'ingestion.</td></tr>';
  }

  /* ---------- chargement ---------- */
  async function refresh() {
    try {
      const res = await fetch("/api/v1/metadata/stats", { headers: { Accept: "application/json" } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
      $("meta-error").textContent = "";
      renderKpis(data);
      renderStatus(data.files.by_status || []);
      renderUploads(data.files.per_day || []);
      renderTop(data.files.top_files || []);
      renderErrors(data.files.recent_errors || []);
    } catch (e) {
      $("meta-error").textContent = "Métadonnées indisponibles : " + e.message;
    }
  }

  function loop() {
    setTimeout(async () => {
      if (!document.hidden) await refresh();
      loop();
    }, REFRESH_MS);
  }

  refresh();
  loop();
})();
