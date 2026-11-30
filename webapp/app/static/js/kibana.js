/* Page Kibana (SB-95) : dashboard Kibana intégré par iframe, période et actualisation réglables. */
(function () {
  "use strict";

  const cfg = window.SB_KIBANA || {};
  const $ = (id) => document.getElementById(id);

  function dashboardUrl(embed) {
    const base = `${cfg.url}/app/dashboards#/view/${encodeURIComponent(cfg.dashboard)}`;
    if (!embed) return base;
    const refresh = Number($("refresh").value);
    const period = $("period").value;
    const parts = ["filters:!()", `refreshInterval:(pause:!${refresh ? "f" : "t"},value:${refresh})`];
    // Sans période choisie, Kibana restaure celle enregistrée avec le dashboard
    if (period) parts.push(`time:(from:${period},to:now)`);
    return `${base}?embed=true&_g=(${parts.join(",")})`;
  }

  function render() {
    const box = $("kibana-box");
    if (!cfg.dashboard) {
      box.innerHTML = '<div class="alert alert-warning m-3">Aucun dashboard Kibana configuré.</div>';
      return;
    }
    // Nouvel iframe à chaque changement : Kibana recharge la bonne période
    const frame = document.createElement("iframe");
    frame.className = "kibana-frame";
    frame.title = "Dashboard Kibana";
    frame.src = dashboardUrl(true);
    box.replaceChildren(frame);
    $("open-kibana").href = dashboardUrl(false);
  }

  $("period").addEventListener("change", render);
  $("refresh").addEventListener("change", render);
  render();
})();
