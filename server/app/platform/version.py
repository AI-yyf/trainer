"""Single source of truth for the Sidecar's reported version.

`main.py`, the converged `/v1/` routers, and the OpenAPI export all report the same
string; keeping it here stops the three from drifting apart.
"""

from __future__ import annotations

SIDECAR_VERSION = "1.6.8"
