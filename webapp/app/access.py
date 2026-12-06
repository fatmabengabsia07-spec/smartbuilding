"""Contrôle d'accès par rôle (RM11), appliqué à toutes les routes par un seul point de décision."""
import re
from urllib.parse import urlencode

from bson import ObjectId
from bson.errors import InvalidId
from flask import g, jsonify, redirect, render_template, request, session

from app import extensions as ext

TECHNICIEN = "technicien"
RESPONSABLE = "responsable_energie"
ADMIN = "administrateur"

ROLE_LABELS = {
    TECHNICIEN: "Technicien",
    RESPONSABLE: "Responsable énergie",
    ADMIN: "Administrateur",
}
ALL_ROLES = (TECHNICIEN, RESPONSABLE, ADMIN)
SIGNUP_ROLES = (TECHNICIEN, RESPONSABLE)  # l'administrateur n'est jamais choisi à l'inscription

# Accessibles sans connexion
PUBLIC_EXACT = {"/login", "/signup", "/health", "/apispec.json", "/favicon.ico"}
PUBLIC_PREFIXES = ("/static/", "/flasgger_static/", "/apidocs")

# Règles restrictives : (chemin, rôles autorisés). L'administrateur passe partout.
# Toute autre route est accessible à un utilisateur connecté, quel que soit son rôle.
RESTRICTED = [
    (re.compile(r"^/(api/v1/)?admin(/|$)"), {ADMIN}),   # gestion des comptes (UC09)
    (re.compile(r"^/upload(/|$)"), {TECHNICIEN}),       # dépôt de fichiers (UC01)
    (re.compile(r"^/kibana$"), {RESPONSABLE}),          # dashboards (UC08)
]


def load_user(user_id):
    """Compte lié à la session, ou None s'il est inconnu ou désactivé.
    Lu en base à chaque requête : un changement de rôle ou une désactivation est immédiat."""
    try:
        doc = ext.users().find_one({"_id": ObjectId(user_id)})
    except (InvalidId, TypeError):
        return None
    if not doc or doc.get("active") is False:
        return None
    return {
        "id": str(doc["_id"]),
        "name": doc.get("name", ""),
        "email": doc["email"],
        "role": doc["role"],
        "role_label": ROLE_LABELS.get(doc["role"], doc["role"]),
    }


def check_access():
    path = request.path
    if path in PUBLIC_EXACT or path.startswith(PUBLIC_PREFIXES):
        return None

    wants_html = request.accept_mimetypes.best == "text/html"
    user = load_user(session.get("user_id")) if session.get("user_id") else None

    if user is None:
        session.pop("user_id", None)
        if wants_html:
            return redirect("/login?" + urlencode({"next": request.full_path.rstrip("?")}))
        return jsonify({"error": "Authentification requise."}), 401

    g.user = user
    if user["role"] == ADMIN:
        return None
    for pattern, roles in RESTRICTED:
        if pattern.match(path) and user["role"] not in roles:
            if wants_html:
                return render_template("403.html", active=""), 403
            return jsonify({"error": "Accès refusé pour votre rôle."}), 403
    return None


def register_access_control(app):
    app.before_request(check_access)
