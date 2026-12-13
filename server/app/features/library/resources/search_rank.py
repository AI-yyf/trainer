"""CJK indexing, query normalization, lexical scoring and match summaries."""
from __future__ import annotations

import re
import sqlite3
from pathlib import Path

from ....platform.db import normalize_fts5_bm25_score
from .search_contract import SearchIndexState
from .search_models import _CJK_SEQUENCE_PATTERN, _QUERY_TOKEN_PATTERN


class SearchRankMixin(SearchIndexState):
    """CJK handling, scoring and match explanation."""

    def _backfill_cjk_index(self, conn: sqlite3.Connection) -> None:
        conn.execute("""
            DELETE FROM resource_search_cjk
            WHERE resource_id NOT IN (SELECT resource_id FROM resource_search)
        """)
        source_rows = conn.execute("""
            SELECT resource_search.resource_id, resource_search.content
            FROM resource_search
            LEFT JOIN resource_search_cjk
                ON resource_search_cjk.resource_id = resource_search.resource_id
            WHERE resource_search_cjk.resource_id IS NULL
        """).fetchall()
        for row in source_rows:
            resource_id = str(row["resource_id"])
            conn.execute(
                "INSERT INTO resource_search_cjk (resource_id, terms) VALUES (?, ?)",
                (resource_id, " ".join(self._cjk_index_terms(str(row["content"] or "")))),
            )

    def _cjk_index_terms(self, value: str) -> list[str]:
        terms: list[str] = []
        for sequence in _CJK_SEQUENCE_PATTERN.findall(value):
            terms.extend(sequence)
            terms.extend(sequence[index:index + 2] for index in range(len(sequence) - 1))
        return terms

    def _normalize_cjk_query(self, query: str) -> str | None:
        terms: list[str] = []
        for sequence in _CJK_SEQUENCE_PATTERN.findall(query):
            if len(sequence) == 1:
                terms.append(sequence)
            else:
                terms.extend(sequence[index:index + 2] for index in range(len(sequence) - 1))
        if not terms:
            return None
        unique_terms = list(dict.fromkeys(terms))
        return " AND ".join(f'"{term}"' for term in unique_terms)

    def _cjk_snippet(self, content: str, query: str) -> str:
        source = content.strip()
        if not source:
            return ""
        normalized_source = source.casefold()
        for term in _CJK_SEQUENCE_PATTERN.findall(query):
            start = normalized_source.find(term.casefold())
            if start < 0:
                continue
            end = start + len(term)
            excerpt_start = max(0, start - 80)
            excerpt_end = min(len(source), end + 160)
            prefix = "..." if excerpt_start else ""
            suffix = "..." if excerpt_end < len(source) else ""
            excerpt = source[excerpt_start:excerpt_end]
            match_start = start - excerpt_start
            match_end = end - excerpt_start
            return (
                f"{prefix}{excerpt[:match_start]}<mark>{excerpt[match_start:match_end]}</mark>"
                f"{excerpt[match_end:]}{suffix}"
            )
        return source[:256]

    def _query_terms(self, query: str) -> list[str]:
        raw_tokens = _QUERY_TOKEN_PATTERN.findall(query)
        terms: list[str] = []
        seen: set[str] = set()
        for token in raw_tokens:
            if _CJK_SEQUENCE_PATTERN.fullmatch(token):
                lowered = token.lower()
                if lowered not in seen:
                    seen.add(lowered)
                    terms.append(lowered)
                continue
            for fragment in re.split(r"[./:-]+", token):
                if not fragment:
                    continue
                snake_parts = [part for part in fragment.split("_") if part]
                if not snake_parts:
                    snake_parts = [fragment]
                for snake_part in snake_parts:
                    camel_parts = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", snake_part).split()
                    for part in camel_parts:
                        lowered = part.lower()
                        if lowered and lowered not in seen:
                            seen.add(lowered)
                            terms.append(lowered)
        return terms[:12]

    def _field_match_reasons(
        self,
        query_terms: list[str],
        *,
        title: str,
        path: str,
        summary: str,
        snippet: str,
        symbols: str,
    ) -> dict[str, bool]:
        haystacks = {
            "title match": title.lower(),
            "path match": path.lower(),
            "summary match": summary.lower(),
            "symbol match": symbols.lower(),
            "content match": snippet.lower(),
        }
        if not query_terms:
            return {"title match": True, "path match": True, "summary match": False, "symbol match": False, "content match": False}
        matches: dict[str, bool] = {}
        for reason, haystack in haystacks.items():
            matches[reason] = any(term in haystack for term in query_terms)
        return matches

    def _lexical_score(self, fts_rank: float, field_matches: dict[str, bool]) -> float:
        field_score = 0.0
        field_weights = {
            "title match": 0.35,
            "path match": 0.25,
            "symbol match": 0.2,
            "summary match": 0.1,
            "content match": 0.1,
        }
        for reason, weight in field_weights.items():
            if field_matches.get(reason):
                field_score += weight
        bm25_bonus = normalize_fts5_bm25_score(fts_rank)
        return min(1.0, field_score + (bm25_bonus * 0.25))

    def _match_summary(
        self,
        *,
        query_text: str,
        citation_id: str,
        project_scope: str,
        field_matches: dict[str, bool],
        trust: float,
        trust_state: str,
        freshness: str,
        can_inject_training_card: bool,
        metadata_only: bool,
    ) -> str:
        cues: list[str] = []
        if metadata_only:
            cues.append("metadata-only search")
        else:
            matched_fields = [
                label.removesuffix(" match")
                for label, matched in field_matches.items()
                if matched and label in {"title match", "path match", "symbol match", "summary match", "content match"}
            ]
            if matched_fields:
                cues.append(f"matched {', '.join(matched_fields[:3])}")
            elif query_text.strip():
                cues.append("matched indexed content")
        if project_scope.strip():
            cues.append(f"project scope {project_scope}")
        if citation_id.strip():
            cues.append(f"citation {citation_id}")
        if freshness == "fresh":
            cues.append("fresh")
        elif freshness == "stale":
            cues.append("stale")
        else:
            cues.append("freshness unknown")
        if trust >= 0.7:
            cues.append("high trust")
        elif trust >= 0.35:
            cues.append("moderate trust")
        else:
            cues.append("low trust")
        if can_inject_training_card:
            cues.append("training card ready")
        else:
            normalized_trust_state = str(trust_state or "").strip().lower()
            if normalized_trust_state in {"blocked", "rejected"}:
                cues.append(f"training card blocked ({normalized_trust_state})")
            else:
                cues.append("training card blocked (low trust)")
        return "; ".join(cues)

    def _normalize_query(self, query: str) -> str:
        """Normalize query for FTS5 search."""
        terms = self._query_terms(query)
        if not terms:
            return '""'

        # Use OR for multiple terms, prefix match with *
        fts_terms = [f'"{term}"*' for term in terms if term.strip()]
        return " OR ".join(fts_terms) if fts_terms else '""'

    def _infer_file_type(self, path: str) -> str:
        """Infer file type from path extension."""
        suffix = Path(path).suffix.lower()
        type_map = {
            ".py": "python",
            ".js": "javascript",
            ".ts": "typescript",
            ".tsx": "typescript",
            ".jsx": "javascript",
            ".md": "markdown",
            ".txt": "text",
            ".json": "json",
            ".yaml": "yaml",
            ".yml": "yaml",
            ".pdf": "pdf",
            ".epub": "epub",
            ".eml": "email",
            ".html": "html",
            ".css": "css",
            ".go": "go",
            ".rs": "rust",
            ".java": "java",
            ".c": "c",
            ".cpp": "cpp",
            ".h": "header",
        }
        return type_map.get(suffix, "unknown")
