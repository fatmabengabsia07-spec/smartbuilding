"""API d'administration des comptes (US18, UC09). Réservée au rôle administrateur."""
from bson import ObjectId
from bson.errors import InvalidId
from flask import Blueprint, g, jsonify, request

from app import extensions as ext
from app.access import ADMIN, ALL_ROLES

bp = Blueprint("admin", __name__, url_prefix="/api/v1/admin")


def _public(doc):
    def iso(value):
        return value.isoformat() if hasattr(value, "isoformat") else None
    return {
        "id": str(doc["_id"]),
        "name": doc.get("name", ""),
        "email": doc["email"],
        "role": doc["role"],
        "active": doc.get("active", True) is not False,
        "created_at": iso(doc.get("created_at")),
        "last_login_at": iso(doc.get("last_login_at")),
    }


def _find(user_id):
    try:
        return ext.users().find_one({"_id": ObjectId(user_id)})
    except InvalidId:
        return None


def _active_admins():
    return ext.users().count_documents({"role": ADMIN, "active": {"$ne": False}})


@bp.get("/users")
def list_users():
    """Liste des comptes (administrateur uniquement)
    ---
    tags: [Administration]
    responses:
      200:
        description: Comptes, du plus ancien au plus récent
      401:
        description: Non connecté
        schema:
          $ref: '#/definitions/Error'
      403:
        description: Réservé à l'administrateur
        schema:
          $ref: '#/definitions/Error'
    """
    docs = list(ext.users().find({}).sort("created_at", 1))
    return jsonify({"total": len(docs), "items": [_public(d) for d in docs]})


@bp.patch("/users/<user_id>")
def update_user(user_id):
    """Modifier le rôle ou l'état d'un compte
    ---
    tags: [Administration]
    consumes: [application/json]
    parameters:
      - name: user_id
        in: path
        type: string
        required: true
      - name: body
        in: body
        required: true
        schema:
          type: object
          properties:
            role:
              type: string
              enum: [technicien, responsable_energie, administrateur]
            active:
              type: boolean
    responses:
      200:
        description: Compte mis à jour
      400:
        description: Donnée invalide, ou action qui retirerait le dernier administrateur
        schema:
          $ref: '#/definitions/Error'
      404:
        description: Compte inconnu
        schema:
          $ref: '#/definitions/Error'
    """
    data = request.get_json(silent=True) or {}
    target = _find(user_id)
    if not target:
        return jsonify({"error": "Compte inconnu."}), 404

    changes = {}
    if "role" in data:
        if data["role"] not in ALL_ROLES:
            return jsonify({"error": "Rôle invalide."}), 400
        changes["role"] = data["role"]
    if "active" in data:
        if not isinstance(data["active"], bool):
            return jsonify({"error": "Le champ active doit être un booléen."}), 400
        changes["active"] = data["active"]
    if not changes:
        return jsonify({"error": "Aucune modification demandée."}), 400

    removes_admin = target["role"] == ADMIN and (
        changes.get("role", ADMIN) != ADMIN or changes.get("active", True) is False)
    if removes_admin:
        if user_id == g.user["id"]:
            return jsonify({"error": "Vous ne pouvez pas retirer vos propres droits d'administrateur."}), 400
        if _active_admins() <= 1:
            return jsonify({"error": "Il doit rester au moins un administrateur actif."}), 400
    if user_id == g.user["id"] and changes.get("active") is False:
        return jsonify({"error": "Vous ne pouvez pas désactiver votre propre compte."}), 400

    ext.users().update_one({"_id": target["_id"]}, {"$set": changes})
    return jsonify(_public(_find(user_id)))


@bp.delete("/users/<user_id>")
def delete_user(user_id):
    """Supprimer un compte
    ---
    tags: [Administration]
    parameters:
      - name: user_id
        in: path
        type: string
        required: true
    responses:
      200:
        description: Compte supprimé
      400:
        description: Suppression de son propre compte ou du dernier administrateur
        schema:
          $ref: '#/definitions/Error'
      404:
        description: Compte inconnu
        schema:
          $ref: '#/definitions/Error'
    """
    target = _find(user_id)
    if not target:
        return jsonify({"error": "Compte inconnu."}), 404
    if user_id == g.user["id"]:
        return jsonify({"error": "Vous ne pouvez pas supprimer votre propre compte."}), 400
    if target["role"] == ADMIN and target.get("active", True) is not False and _active_admins() <= 1:
        return jsonify({"error": "Il doit rester au moins un administrateur actif."}), 400
    ext.users().delete_one({"_id": target["_id"]})
    return jsonify({"deleted": user_id})
