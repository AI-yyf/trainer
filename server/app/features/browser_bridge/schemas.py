"""Pydantic v2 contract schemas for `/v1/browser-bridge/*`."""

from __future__ import annotations

from pydantic import BaseModel


class BrowserBridgeStatusResponse(BaseModel):
    """Pairing state of the browser bridge for the focused workspace.

    Only runtime facts are reported. Whether a build still ships a cookie vault or a
    headless browser is a property of the source tree, not of this response.
    """

    paired: bool = False
    workspace_id: str | None = None
