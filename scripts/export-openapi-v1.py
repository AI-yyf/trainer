#!/usr/bin/env python3
"""Export the converged `/v1/` OpenAPI 3.1 contract to `packages/contract/openapi.v1.json`.

Fails closed if:
- Any `/v1/` route overlaps another `(method, path)`
- Total `/v1/` route count exceeds 60
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
SERVER_ROOT = REPO_ROOT / "server"
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

from fastapi import FastAPI  # noqa: E402

from app.core.config import AppSettings  # noqa: E402
from app.features.v1_router import MAX_V1_ROUTES, build_v1_router  # noqa: E402
from app.main import create_app  # noqa: E402
from app.platform.version import SIDECAR_VERSION  # noqa: E402


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="trainer-openapi-") as tmp:
        settings = AppSettings(
            app_name="Trainer Sidecar v1 Contract",
            host="127.0.0.1",
            port=8765,
            data_dir=Path(tmp),
            database_name="openapi.db",
            default_session_stage="intake",
            summary_message_limit=6,
            enable_network_fetch=False,
        )
        full_app = create_app(settings)
        runtime = full_app.state.runtime
        try:
            v1_app = FastAPI(title="Trainer Sidecar API", version=SIDECAR_VERSION)
            v1_app.include_router(build_v1_router(runtime))
            schema = v1_app.openapi()
            v1_paths = schema.get("paths", {})
            v1_ops = {
                (method.upper(), route_path)
                for route_path, methods in v1_paths.items()
                if isinstance(methods, dict)
                for method in methods
            }
            live_paths = full_app.openapi().get("paths", {})
            live_v1_ops = {
                (method.upper(), route_path)
                for route_path, methods in live_paths.items()
                if str(route_path).startswith("/v1/") and isinstance(methods, dict)
                for method in methods
            }
            if v1_ops != live_v1_ops:
                missing = sorted(live_v1_ops - v1_ops)
                extra = sorted(v1_ops - live_v1_ops)
                print(
                    f"ERROR: live FastAPI /v1/ routes drifted from build_v1_router (missing={missing}, extra={extra})",
                    file=sys.stderr,
                )
                return 1
            route_count = len(v1_ops)
            if route_count > MAX_V1_ROUTES:
                print(f"ERROR: /v1/ route count {route_count} > {MAX_V1_ROUTES}", file=sys.stderr)
                return 1
        finally:
            runtime.resource_service.close()
            runtime.repository.close()

    out_path = REPO_ROOT / "packages" / "contract" / "openapi.v1.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(schema, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Exported {route_count} /v1/ routes to {out_path.relative_to(REPO_ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
