import csv
import hashlib
import io
import json
import logging
from datetime import datetime, timezone

from elasticsearch import ApiError, TransportError
from flask import Blueprint, Response, g, jsonify, request, session
from pymongo.errors import PyMongoError
from redis.exceptions import RedisError

from app import extensions as ext
from app.security import limiter

bp = Blueprint("search", __name__)
log = logging.getLogger(__name__)

INDEX = "smartbuilding-logs-*"
CACHE_TTL = 60
EXPORT_MAX_ROWS = 10000

SORT_FIELDS = {
    "date": "@timestamp",
    "value": "value",
    "level": "level",
    "sensor": "sensor_id",
    "zone": "zone",
}

FILTER_FIELDS = {
    "sensor_id": "sensor_id",
    "sensor_type": "sensor_type",
    "zone": "zone",
    "level": "level",
}

EXPORT_COLUMNS = ["@timestamp", "level", "sensor_id", "sensor_type", "zone",
                  "value", "unit", "message", "source", "file_id"]


def _positive_int(name, default, maximum):
    try:
        value = int(request.args.get(name, default))
    except (TypeError, ValueError):
        return None

    if value < 1 or value > maximum:
        return None

    return value


def _build_query(args):
    """Construit la requête Elasticsearch (texte libre, filtres, dates, valeurs).
    Retourne (query, None) ou (None, message d'erreur)."""
    must = []
    text = args.get("q", "").strip()
    if text:
        must.append({
            "multi_match": {
                "query": text,
                "fields": ["message", "sensor_id", "sensor_type", "zone"],
                "type": "best_fields",
                "fuzziness": "AUTO",
            }
        })

    filters = []
    for param, field in FILTER_FIELDS.items():
        value = args.get(param)
        if value:
            filters.append({"term": {field: value}})

    date_range = {}
    if args.get("from"):
        date_range["gte"] = args["from"]
    if args.get("to"):
        date_range["lte"] = args["to"]
    if date_range:
        filters.append({"range": {"@timestamp": date_range}})

    value_range = {}
    for param, operator in [("min_value", "gte"), ("max_value", "lte")]:
        raw = args.get(param)
        if raw not in (None, ""):
            try:
                value_range[operator] = float(raw)
            except ValueError:
                return None, f"Le paramètre {param} doit être numérique."
    if value_range:
        filters.append({"range": {"value": value_range}})

    return {"bool": {"must": must, "filter": filters}}, None


def _parse_sort(args):
    """Retourne (sort_by, order, sort, None) ou (None, None, None, message d'erreur)."""
    sort_by = args.get("sort", "date")
    order = args.get("order", "desc").lower()
    if sort_by not in SORT_FIELDS:
        return None, None, None, "Champ de tri invalide."
    if order not in ("asc", "desc"):
        return None, None, None, "Ordre de tri invalide."
    return sort_by, order, [{SORT_FIELDS[sort_by]: {"order": order}}], None


def _csv_safe(value):
    """Neutralise les formules (=, +, -, @) pour qu'Excel n'exécute pas le contenu d'un log."""
    if isinstance(value, str) and value[:1] in ("=", "+", "-", "@"):
        return "'" + value
    return value


def _save_search_history(params, total, cached):
    """Enregistre une recherche réussie dans MongoDB."""
    try:
        ext.search_history().insert_one({
            "session_id": session.get("visitor_id"),
            "user_id": session.get("user_id"),
            "searched_at": datetime.now(timezone.utc),
            "parameters": dict(params),
            "result_count": total,
            "cached": cached,
        })
    except PyMongoError as exc:
        log.warning("Enregistrement de l'historique impossible : %s", exc)


@bp.get("/search")
@limiter.limit("30 per minute")
def search_logs():
    """Recherche de logs (texte libre, filtres, tri, pagination, cache Redis 60 s)
    Limitée à 30 requêtes par minute. Chaque recherche est enregistrée dans l'historique MongoDB.
    ---
    tags: [Recherche]
    parameters:
      - $ref: '#/parameters/q'
      - $ref: '#/parameters/sensor_id'
      - $ref: '#/parameters/sensor_type'
      - $ref: '#/parameters/zone'
      - $ref: '#/parameters/level'
      - $ref: '#/parameters/date_from'
      - $ref: '#/parameters/date_to'
      - name: min_value
        in: query
        type: number
        required: false
        description: Valeur mesurée minimale
      - name: max_value
        in: query
        type: number
        required: false
        description: Valeur mesurée maximale
      - $ref: '#/parameters/page'
      - $ref: '#/parameters/per_page'
      - name: sort
        in: query
        type: string
        enum: [date, value, level, sensor, zone]
        default: date
        description: Champ de tri
      - $ref: '#/parameters/order'
      - name: history
        in: query
        type: integer
        enum: [0, 1]
        default: 1
        required: false
        description: Mettre 0 pour ne pas enregistrer cette recherche dans l'historique (changement de page ou de tri)
    responses:
      200:
        description: Résultats paginés ("cached" indique l'origine)
        schema:
          $ref: '#/definitions/SearchPage'
      400:
        description: Paramètre invalide (pagination, tri, valeurs numériques)
        schema:
          $ref: '#/definitions/Error'
      429:
        description: Limite de 30 recherches par minute dépassée
        schema:
          $ref: '#/definitions/Error'
      503:
        description: Elasticsearch indisponible
        schema:
          $ref: '#/definitions/Error'

    """
    page = _positive_int("page", 1, 1000000)
    per_page = _positive_int("per_page", 20, 100)

    if page is None or per_page is None:
        return jsonify({"error": "Paramètres page ou per_page invalides."}), 400

    query, error = _build_query(request.args)
    if error:
        return jsonify({"error": error}), 400

    sort_by, order, sort, error = _parse_sort(request.args)
    if error:
        return jsonify({"error": error}), 400

    # history=0 : changement de page ou de tri, à ne pas enregistrer dans l'historique
    save_history = request.args.get("history", "1") != "0"
    search_params = {k: v for k, v in request.args.items() if k != "history"}

    # Clé de cache unique selon les paramètres de recherche
    params_json = json.dumps(sorted(search_params.items()), ensure_ascii=False)
    cache_hash = hashlib.sha256(params_json.encode("utf-8")).hexdigest()
    cache_key = f"search:v1:{cache_hash}"

    # Vérification du cache Redis
    try:
        cached_data = ext.redis_client.get(cache_key)

        if cached_data:
            result = json.loads(cached_data)
            result["cached"] = True
            if save_history:
                _save_search_history(search_params, result["total"], True)
            log.info("Résultat récupéré depuis Redis : %s", cache_key)
            return jsonify(result)

    except (RedisError, json.JSONDecodeError) as exc:
        log.warning("Lecture du cache Redis impossible : %s", exc)

    # Cache absent : interrogation d'Elasticsearch
    try:
        response = ext.es_client.search(
            index=INDEX,
            query=query,
            from_=(page - 1) * per_page,
            size=per_page,
            sort=sort,
            track_total_hits=True,
        )

        hits = response["hits"]
        items = []

        for hit in hits["hits"]:
            item = dict(hit["_source"])
            item["_id"] = hit["_id"]
            item["_index"] = hit["_index"]
            items.append(item)

        total = hits["total"]["value"]

        result = {
            "total": total,
            "page": page,
            "per_page": per_page,
            "total_pages": (total + per_page - 1) // per_page,
            "sort": sort_by,
            "order": order,
            "items": items,
            "cached": False,
        }

        # Enregistrement du résultat dans Redis pendant 60 secondes
        try:
            ext.redis_client.setex(
                cache_key,
                CACHE_TTL,
                json.dumps(result, ensure_ascii=False),
            )
            log.info("Résultat enregistré dans Redis : %s", cache_key)

        except RedisError as exc:
            log.warning("Écriture du cache Redis impossible : %s", exc)

        if save_history:
            _save_search_history(search_params, total, False)
        return jsonify(result)

    except (ApiError, TransportError):
        return jsonify({"error": "Erreur lors de la recherche Elasticsearch."}), 503


@bp.get("/search/export")
@limiter.limit("10 per minute")
def export_logs():
    """Export CSV des logs correspondant aux filtres actifs (10 000 lignes maximum)
    Mêmes filtres et même tri que /search. Limitée à 10 requêtes par minute.
    ---
    tags: [Recherche]
    produces: [text/csv]
    parameters:
      - $ref: '#/parameters/q'
      - $ref: '#/parameters/sensor_id'
      - $ref: '#/parameters/sensor_type'
      - $ref: '#/parameters/zone'
      - $ref: '#/parameters/level'
      - $ref: '#/parameters/date_from'
      - $ref: '#/parameters/date_to'
      - name: min_value
        in: query
        type: number
        required: false
        description: Valeur mesurée minimale
      - name: max_value
        in: query
        type: number
        required: false
        description: Valeur mesurée maximale
      - name: sort
        in: query
        type: string
        enum: [date, value, level, sensor, zone]
        default: date
        description: Champ de tri
      - $ref: '#/parameters/order'
    responses:
      200:
        description: Fichier CSV (UTF-8, séparateur virgule). L'en-tête X-Total-Count donne le nombre total de résultats.
        schema:
          type: file
      400:
        description: Paramètre invalide
        schema:
          $ref: '#/definitions/Error'
      429:
        description: Limite de 10 exports par minute dépassée
        schema:
          $ref: '#/definitions/Error'
      503:
        description: Elasticsearch indisponible
        schema:
          $ref: '#/definitions/Error'

    """
    query, error = _build_query(request.args)
    if error:
        return jsonify({"error": error}), 400

    _, _, sort, error = _parse_sort(request.args)
    if error:
        return jsonify({"error": error}), 400

    try:
        response = ext.es_client.search(
            index=INDEX,
            query=query,
            size=EXPORT_MAX_ROWS,
            sort=sort,
            track_total_hits=True,
        )
    except (ApiError, TransportError):
        return jsonify({"error": "Erreur lors de l'export Elasticsearch."}), 503

    hits = response["hits"]["hits"]
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(EXPORT_COLUMNS)
    for hit in hits:
        source = hit["_source"]
        writer.writerow([_csv_safe(source.get(col, "")) for col in EXPORT_COLUMNS])

    filename = f"logs_{datetime.now(timezone.utc):%Y%m%d_%H%M%S}.csv"
    return Response(
        "\ufeff" + buffer.getvalue(),  # BOM : Excel reconnaît l'UTF-8 et affiche les accents
        mimetype="text/csv",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Total-Count": str(response["hits"]["total"]["value"]),
        },
    )


@bp.get("/search/history")
@limiter.limit("30 per minute")
def get_search_history():
    """Historique des recherches (les plus récentes d'abord)
    ---
    tags: [Recherche]
    parameters:
      - name: limit
        in: query
        type: integer
        required: false
        default: 20
        minimum: 1
        maximum: 100
        description: Nombre d'entrées à retourner
    responses:
      200:
        description: Historique des recherches
        schema:
          $ref: '#/definitions/SearchHistory'
      400:
        description: limit invalide
        schema:
          $ref: '#/definitions/Error'
      503:
        description: MongoDB indisponible
        schema:
          $ref: '#/definitions/Error'

    """
    try:
        limit = _positive_int("limit", 20, 100)

        if limit is None:
            return jsonify({
                "error": "Le paramètre limit doit être compris entre 1 et 100."
            }), 400

        # Chaque utilisateur voit son historique ; l'administrateur voit tout
        owner = {} if g.user["role"] == "administrateur" else {"user_id": g.user["id"]}
        records = ext.search_history().find(
            owner,
            {"_id": 1, "searched_at": 1, "parameters": 1,
             "result_count": 1, "cached": 1}
        ).sort("searched_at", -1).limit(limit)

        history = []
        for record in records:
            history.append({
                "id": str(record["_id"]),
                "searched_at": record["searched_at"].isoformat(),
                "parameters": record["parameters"],
                "result_count": record["result_count"],
                "cached": record["cached"],
            })

        return jsonify({
            "total": len(history),
            "items": history,
        })

    except PyMongoError as exc:
        log.error("Consultation de l'historique impossible : %s", exc)
        return jsonify({
            "error": "Erreur lors de la consultation de l'historique."
        }), 503
