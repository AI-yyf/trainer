"""Stage material composition: the composed public surface.

Implementation lives in `material_prompt`, `material_asset`,
`stage_composer` and `stage_material_state`. This module keeps the historical
`...pedagogy.stage_material_composer` import surface stable.
"""

from __future__ import annotations

from ....platform.text import localized_text as _localized_text
from ....platform.text import prefers_chinese as _prefers_chinese
from .material_asset import (
    _asset_from_material,
    _fallback_asset,
    compose_principle_explainer_asset,
)
from .material_prompt import (
    _build_materials_user_prompt,
    _extract_valid_materials,
)
from .stage_composer import StageMaterialComposer
from .stage_material_state import (
    collect_research_hints,
    stage_material_payload,
    stage_material_state,
)

__all__ = [
    "StageMaterialComposer",
    "_asset_from_material",
    "_build_materials_user_prompt",
    "_extract_valid_materials",
    "_fallback_asset",
    "_localized_text",
    "_prefers_chinese",
    "collect_research_hints",
    "compose_principle_explainer_asset",
    "stage_material_payload",
    "stage_material_state",
]
