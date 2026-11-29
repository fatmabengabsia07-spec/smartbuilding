/* Page d'accueil (SB-86) : 4 KPI, graphiques Chart.js, derniers logs.
   Les données viennent de l'API REST et se rafraîchissent toutes les 30 s. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const REFRESH_MS = 30000;
  const GREEN = "#0f7355";
  const AMBER = "#e0a800";
  const LEVEL_COLORS = { DEBUG: "secondary", INFO: "info", WARNING: "warning", ERROR: "danger", CRITICAL: "dark" };
  const UNIT_NAMES = { s: "seconde", m: "minute", h: "heure", d: "jour", M: "mois", y: "an" };
  let timelineChart = null;
  let alertsChart = null;

  /* ---------- utilitaires ---------- */
  function escapeHtml(v) {
    return String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function formatNumber(n) { return Number(n || 0).toLocaleString("fr-FR"); }
  function parseUtc(iso) {
    return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : iso + "Z");
  }
  function formatDateTime(iso) {
    const d = parseUtc(iso);
    return isNaN(d) ? "" : d.toLocaleString("fr-FR");
  }
  function showAlert(message) {
    $("alert-zone").innerHTML =
      `<div class="alert alert-warning alert-dismissible fade show">${escapeHtml(message)}` +
      '<button type="button" class="btn-close" data-bs-dismiss="alert"></button></div>';
  }
  function clearAlert() { $("alert-zone").innerHTML = ""; }
  async function getJson(url) {
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
    return data;
  }
  function todayParams() {
    // Journée en cours en heure locale, convertie en UTC pour le serveur
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(); end.setHours(23, 59, 59, 999);
    return new URLSearchParams({ from: start.toISOString(), to: end.toISOString() });
  }
  function levelCount(stats, levels) {
    return (stats.by_level || [])
      .filter((b) => levels.includes(String(b.name).toUpperCase()))
      .reduce((sum, b) => sum + b.count, 0);
  }

  /* ---------- graphiques ---------- */
  function humanInterval(interval) {
    const m = /^(\d+)([smhdMy])$/.exec(interval || "");
    if (!m) return interval || "";
    const n = Number(m[1]);
    const name = UNIT_NAMES[m[2]];
    return `${n} ${name}${n > 1 && m[2] !== "M" ? "s" : ""}`;
  }
  function timelineLabels(buckets, interval) {
    const dates = buckets.map((b) => parseUtc(b.time));
    const unit = (/([smhdMy])$/.exec(interval || "") || [null, "h"])[1];
    const sameDay = dates.every((d) => d.toDateString() === dates[0].toDateString());
    return dates.map((d) => {
      if (["d", "M", "y"].includes(unit)) return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
      const time = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
      return sameDay ? time : d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }) + " " + time;
    });
  }
  const commonOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
  };

  function renderTimeline(timeline) {
    const buckets = (timeline && timeline.buckets) || [];
    $("timeline-sub").textContent = buckets.length ? "Intervalle : " + humanInterval(timeline.interval) : "Aucune donnée à afficher.";
    const labels = timelineLabels(buckets, timeline && timeline.interval);
    const values = buckets.map((b) => b.count);
    if (!timelineChart) {
      timelineChart = new Chart($("timeline-chart"), {
        type: "line",
        data: { labels, datasets: [{ label: "Logs", data: values, borderColor: GREEN,
          backgroundColor: "rgba(15,115,85,.12)", fill: true, tension: 0.3, pointRadius: 2 }] },
        options: commonOptions,
      });
    } else {
      timelineChart.data.labels = labels;
      timelineChart.data.datasets[0].data = values;
      timelineChart.update();
    }
  }

  function renderAlerts(items) {
    const labels = (items || []).map((z) => z.name);
    const values = (items || []).map((z) => z.count);
    $("alerts-sub").textContent = labels.length ? "WARNING, ERROR et CRITICAL" : "Aucune alerte.";
    if (!alertsChart) {
      alertsChart = new Chart($("alerts-chart"), {
        type: "bar",
        data: { labels, datasets: [{ label: "Alertes", data: values, backgroundColor: AMBER }] },
        options: commonOptions,
      });
    } else {
      alertsChart.data.labels = labels;
      alertsChart.data.datasets[0].data = values;
      alertsChart.update();
    }
  }

  /* ---------- derniers logs ---------- */
  function renderLatest(items) {
    const body = $("latest-body");
    if (!items.length) {
      body.innerHTML = '<tr><td colspan="4" class="text-muted">Aucun log indexé pour le moment. ' +
        '<a href="/upload">Téléversez un fichier</a> pour commencer.</td></tr>';
      return;
    }
    body.innerHTML = items.map((l) => {
      const level = l.level
        ? `<span class="badge text-bg-${LEVEL_COLORS[l.level] || "secondary"}">${escapeHtml(l.level)}</span>` : "—";
      return `<tr><td class="text-nowrap">${escapeHtml(formatDateTime(l["@timestamp"]))}</td><td>${level}</td>` +
        `<td>${escapeHtml(l.zone || "—")}</td>` +
        `<td><span class="msg-cell" title="${escapeHtml(l.message)}">${escapeHtml(l.message)}</span></td></tr>`;
    }).join("");
  }

  /* ---------- chargement des données ---------- */
  async function refresh() {
    const results = await Promise.allSettled([
      getJson("/api/v1/stats"),
      getJson("/api/v1/stats?" + todayParams()),
      getJson("/api/v1/files?per_page=1"),
      getJson("/api/v1/logs?per_page=5&sort=date&order=desc"),
    ]);
    const [stats, today, files, latest] = results;

    const errors = results.filter((r) => r.status === "rejected").map((r) => r.reason.message);
    if (errors.length) showAlert("Certaines données sont indisponibles : " + errors[0]);
    else clearAlert();

    if (stats.status === "fulfilled") {
      $("kpi-total").textContent = formatNumber(stats.value.total_logs);
      $("kpi-errors").textContent = formatNumber(levelCount(stats.value, ["ERROR", "CRITICAL"]));
      renderTimeline(stats.value.timeline);
      renderAlerts(stats.value.alerts_by_zone);
    }
    if (today.status === "fulfilled") $("kpi-today").textContent = formatNumber(today.value.total_logs);
    if (files.status === "fulfilled") $("kpi-files").textContent = formatNumber(files.value.total);
    if (latest.status === "fulfilled") renderLatest(latest.value.items || []);

    $("last-update").textContent =
      "Mis à jour à " + new Date().toLocaleTimeString("fr-FR") + " · actualisation toutes les 30 s";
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
