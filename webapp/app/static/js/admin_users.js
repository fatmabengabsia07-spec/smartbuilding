/* Page d'administration (US18) : liste des comptes, changement de rôle, activation, suppression. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const ME = window.SB_ME;
  const ROLES = [
    ["technicien", "Technicien"],
    ["responsable_energie", "Responsable énergie"],
    ["administrateur", "Administrateur"],
  ];

  function escapeHtml(v) {
    return String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function formatDate(iso) {
    if (!iso) return "—";
    // Dates UTC sans fuseau : on ajoute "Z" pour afficher l'heure locale
    const d = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : iso + "Z");
    return isNaN(d) ? "—" : d.toLocaleString("fr-FR");
  }
  function showAlert(message, kind) {
    $("alert-zone").innerHTML =
      `<div class="alert alert-${kind || "danger"} alert-dismissible fade show">${escapeHtml(message)}` +
      '<button type="button" class="btn-close" data-bs-dismiss="alert"></button></div>';
  }

  async function api(method, url, body) {
    const options = { method, headers: { Accept: "application/json" } };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
    return data;
  }

  function render(items) {
    $("users-total").textContent = `${items.length} compte(s)`;
    $("users-body").innerHTML = items.map((u) => {
      const self = u.id === ME;
      const options = ROLES.map(([value, label]) =>
        `<option value="${value}"${u.role === value ? " selected" : ""}>${label}</option>`).join("");
      return `<tr data-id="${escapeHtml(u.id)}">` +
        `<td>${escapeHtml(u.name)}${self ? ' <span class="badge text-bg-light border">vous</span>' : ""}</td>` +
        `<td>${escapeHtml(u.email)}</td>` +
        `<td><select class="form-select form-select-sm role-select"${self ? " disabled" : ""}>${options}</select></td>` +
        '<td class="text-center"><div class="form-check form-switch d-inline-block">' +
        `<input class="form-check-input active-switch" type="checkbox"${u.active ? " checked" : ""}${self ? " disabled" : ""}>` +
        "</div></td>" +
        `<td class="text-nowrap small">${escapeHtml(formatDate(u.created_at))}</td>` +
        `<td class="text-nowrap small">${escapeHtml(formatDate(u.last_login_at))}</td>` +
        `<td class="text-end"><button type="button" class="btn btn-outline-danger btn-sm btn-delete"${self ? " disabled" : ""}>Supprimer</button></td>` +
        "</tr>";
    }).join("");
  }

  async function load() {
    try {
      const data = await api("GET", "/api/v1/admin/users");
      render(data.items || []);
    } catch (e) {
      $("users-body").innerHTML =
        `<tr><td colspan="7" class="text-danger">Impossible de charger les comptes (${escapeHtml(e.message)}).</td></tr>`;
    }
  }

  async function update(row, changes, successMessage) {
    try {
      await api("PATCH", `/api/v1/admin/users/${encodeURIComponent(row.dataset.id)}`, changes);
      showAlert(successMessage, "success");
    } catch (e) {
      showAlert(e.message);
    }
    load(); // recharge pour refléter l'état réel (et annuler une modification refusée)
  }

  $("users-body").addEventListener("change", (e) => {
    const row = e.target.closest("tr");
    if (!row) return;
    if (e.target.classList.contains("role-select")) {
      update(row, { role: e.target.value }, "Rôle mis à jour.");
    } else if (e.target.classList.contains("active-switch")) {
      update(row, { active: e.target.checked }, e.target.checked ? "Compte activé." : "Compte désactivé.");
    }
  });

  $("users-body").addEventListener("click", async (e) => {
    const button = e.target.closest(".btn-delete");
    if (!button) return;
    const row = button.closest("tr");
    const email = row.children[1].textContent;
    if (!window.confirm(`Supprimer définitivement le compte ${email} ?`)) return;
    try {
      await api("DELETE", `/api/v1/admin/users/${encodeURIComponent(row.dataset.id)}`);
      showAlert("Compte supprimé.", "success");
    } catch (err) {
      showAlert(err.message);
    }
    load();
  });

  load();
})();
