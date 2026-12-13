"""Document removal, index clearing and document counting."""
from __future__ import annotations

from .search_contract import SearchIndexState


class SearchLifecycleMixin(SearchIndexState):
    """Document deletion, clearing and counting."""

    def delete_document(self, resource_id: str) -> bool:
        """Remove a document from the index.

        Args:
            resource_id: The resource ID to remove

        Returns:
            True if document was found and removed
        """
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("DELETE FROM resource_search WHERE resource_id = ?", (resource_id,))
            conn.execute("DELETE FROM resource_search_cjk WHERE resource_id = ?", (resource_id,))
            conn.execute("DELETE FROM search_metadata WHERE resource_id = ?", (resource_id,))
            conn.commit()
            return conn.total_changes > 0
        finally:
            conn.close()

    def clear(self) -> None:
        """Clear all indexed documents."""
        conn = self._connect()
        try:
            conn.execute("DELETE FROM resource_search")
            conn.execute("DELETE FROM resource_search_cjk")
            conn.execute("DELETE FROM search_metadata")
            conn.commit()
        finally:
            conn.close()

    def document_count(self) -> int:
        """Get the number of indexed documents."""
        conn = self._connect()
        try:
            row = conn.execute("SELECT COUNT(*) as cnt FROM search_metadata").fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            conn.close()
