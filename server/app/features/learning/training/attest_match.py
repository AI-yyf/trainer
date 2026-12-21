"""Canonical path matching for training-card verification attestation."""

from __future__ import annotations

from collections.abc import Iterable
from urllib.parse import unquote, urlsplit


def artifact_matches_card_targets(artifact_path: str, card_targets: Iterable[object]) -> bool:
    """Return True when ``artifact_path`` matches at least one declared target path.

    Targets containing a directory separator require a full POSIX-normalized suffix
    match (so ``foo/utils.py`` cannot satisfy a card targeting ``bar/utils.py``);
    bare filenames still match by basename.
    """
    cleaned_targets = [
        str(item).replace("\\", "/").rstrip("/").lstrip("./").lower()
        for item in card_targets
        if str(item).strip()
    ]
    if not cleaned_targets:
        return True
    artifact_norm = unquote(urlsplit(artifact_path).path).replace("\\", "/").lstrip("./").lower()
    artifact_name = artifact_norm.rsplit("/", 1)[-1]
    for target_norm in cleaned_targets:
        if "/" in target_norm:
            if artifact_norm == target_norm or artifact_norm.endswith(f"/{target_norm}"):
                return True
        elif artifact_name == target_norm:
            return True
    return False
