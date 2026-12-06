"""Pages HTML de l'interface. Les données viennent de l'API REST, appelée en JavaScript."""
import os
from flask import Blueprint, current_app, render_template

bp = Blueprint("ui", __name__)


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
    """Dashboard Kibana intégré dans l'application (US17, UC08)."""
    base = os.getenv("KIBANA_URL", "http://localhost:5601").rstrip("/")
    dashboard_id = os.getenv("KIBANA_DASHBOARD_ID", "").strip()
    if dashboard_id:
        url = f"{base}/app/dashboards#/view/{dashboard_id}?embed=true&_g=(time:(from:now-90d,to:now))"
    else:
        url = f"{base}/app/dashboards"
    return render_template("kibana.html", active="kibana", kibana_url=url)


@bp.get("/admin/users")
def admin_users_page():
    return render_template("admin_users.html", active="admin")
