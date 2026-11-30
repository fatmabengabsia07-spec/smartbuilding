"""Pages HTML de l'interface. Les données viennent de l'API REST, appelée en JavaScript."""
import os

from flask import Blueprint, current_app, render_template

bp = Blueprint("ui", __name__)

# Adresse de Kibana vue par le navigateur, et identifiant du dashboard (conservé à l'import)
KIBANA_PUBLIC_URL = os.environ.get("KIBANA_PUBLIC_URL", "http://localhost:5601")
KIBANA_DASHBOARD_ID = os.environ.get("KIBANA_DASHBOARD_ID", "c8fe699c-d189-4717-a315-069d806c6a8e")


@bp.get("/upload")
def upload_page():
    return render_template("upload.html", active="upload",
                           max_mb=current_app.config.get("MAX_UPLOAD_MB", 100))


@bp.get("/recherche")
def search_page():
    return render_template("search.html", active="search")


@bp.get("/resultats")
def results_page():
    return render_template("results.html", active="search")


@bp.get("/kibana")
def kibana_page():
    return render_template("kibana.html", active="kibana",
                           kibana={"url": KIBANA_PUBLIC_URL, "dashboard": KIBANA_DASHBOARD_ID})
