"""Connexion, inscription et déconnexion. Comptes dans MongoDB, sessions dans Redis."""
import re
import secrets
from datetime import datetime, timezone
from urllib.parse import urlsplit

from flask import Blueprint, flash, g, redirect, render_template, request, session
from pymongo.errors import DuplicateKeyError
from werkzeug.security import check_password_hash, generate_password_hash

from app import extensions as ext
from app.access import ADMIN, RESPONSABLE, ROLE_LABELS, SIGNUP_ROLES, TECHNICIEN
from app.security import limiter

bp = Blueprint("auth", __name__)

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MIN_PASSWORD = 8


def csrf_token():
    """Jeton anti-CSRF des formulaires, stocké dans la session."""
    if "csrf" not in session:
        session["csrf"] = secrets.token_urlsafe(32)
    return session["csrf"]


def _check_csrf():
    sent = request.form.get("csrf_token", "")
    return bool(sent) and secrets.compare_digest(sent, session.get("csrf", ""))


def _safe_next(target):
    """N'accepte qu'un chemin interne : évite une redirection vers un autre site."""
    if not target or not target.startswith("/") or target.startswith("//") or "\\" in target:
        return "/"
    parts = urlsplit(target)
    return "/" if parts.scheme or parts.netloc else target


@bp.app_context_processor
def inject_user():
    """Variables disponibles dans tous les templates : utilisateur, menu selon le rôle, jeton CSRF."""
    user = g.get("user")
    nav = []
    if user:
        role = user["role"]
        nav.append(("home", "Accueil", "/"))
        if role in (TECHNICIEN, ADMIN):
            nav.append(("upload", "Upload", "/upload"))
        nav.append(("search", "Recherche", "/recherche"))
        if role in (RESPONSABLE, ADMIN):
            nav.append(("kibana", "Kibana", "/kibana"))
        if role == ADMIN:
            nav.append(("admin", "Administration", "/admin/users"))
    return {"csrf_token": csrf_token, "current_user": user, "nav_items": nav}


@bp.route("/login", methods=["GET", "POST"])
@limiter.limit("10 per minute", methods=["POST"])
def login():
    if session.get("user_id"):
        return redirect("/")
    next_url = _safe_next(request.values.get("next"))
    email = ""

    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        if not _check_csrf():
            flash("Session expirée, veuillez réessayer.", "error")
        else:
            doc = ext.users().find_one({"email": email})
            if doc and check_password_hash(doc["password_hash"], password):
                if doc.get("active") is False:
                    flash("Ce compte est désactivé. Contactez un administrateur.", "error")
                else:
                    session.clear()
                    session["user_id"] = str(doc["_id"])
                    ext.users().update_one(
                        {"_id": doc["_id"]},
                        {"$set": {"last_login_at": datetime.now(timezone.utc)}})
                    flash(f"Bienvenue {doc.get('name', '')}.", "success")
                    return redirect(next_url)
            else:
                flash("Adresse e-mail ou mot de passe incorrect.", "error")

    return render_template("login.html", active="", email=email, next=next_url)


@bp.route("/signup", methods=["GET", "POST"])
@limiter.limit("10 per minute", methods=["POST"])
def signup():
    if session.get("user_id"):
        return redirect("/")
    users = ext.users()
    first_user = users.count_documents({}, limit=1) == 0  # le tout premier compte devient administrateur
    form = {"name": "", "email": "", "role": TECHNICIEN}

    if request.method == "POST":
        form = {
            "name": request.form.get("name", "").strip(),
            "email": request.form.get("email", "").strip().lower(),
            "role": request.form.get("role", TECHNICIEN),
        }
        password = request.form.get("password", "")
        errors = []
        if not _check_csrf():
            errors.append("Session expirée, veuillez réessayer.")
        if len(form["name"]) < 2:
            errors.append("Le nom est obligatoire (2 caractères minimum).")
        if not EMAIL_RE.match(form["email"]):
            errors.append("Adresse e-mail invalide.")
        if len(password) < MIN_PASSWORD:
            errors.append(f"Le mot de passe doit contenir au moins {MIN_PASSWORD} caractères.")
        if password != request.form.get("confirm", ""):
            errors.append("Les mots de passe ne correspondent pas.")
        if first_user:
            role = ADMIN
        else:
            role = form["role"]
            if role not in SIGNUP_ROLES:  # « administrateur » n'est jamais accepté à l'inscription
                errors.append("Rôle invalide.")

        if not errors:
            now = datetime.now(timezone.utc)
            try:
                users.create_index("email", unique=True)
                result = users.insert_one({
                    "name": form["name"],
                    "email": form["email"],
                    "password_hash": generate_password_hash(password),
                    "role": role,
                    "active": True,
                    "created_at": now,
                    "last_login_at": now,
                })
            except DuplicateKeyError:
                errors.append("Un compte existe déjà avec cette adresse e-mail.")
            else:
                session.clear()
                session["user_id"] = str(result.inserted_id)
                flash(f"Compte créé. Vous êtes connecté en tant que {ROLE_LABELS[role]}.", "success")
                return redirect("/")
        for message in errors:
            flash(message, "error")

    roles = [(r, ROLE_LABELS[r]) for r in SIGNUP_ROLES]
    return render_template("signup.html", active="", form=form, first_user=first_user, roles=roles)


@bp.post("/logout")
def logout():
    session.clear()
    flash("Vous êtes déconnecté.", "success")
    return redirect("/login")
