"""Project-discovery value types and decision vocabularies."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from ...core.models import FirstLookSummary

ProjectDiscoveryDecision = Literal["adopt", "browse", "ignore"]
ProjectDiscoveryStatus = Literal[
    "awaiting_decision",
    "adoption_requested",
    "browse_only",
    "ignored",
    "adopted",
    "unavailable",
]

_DISCOVERY_DECISIONS: tuple[ProjectDiscoveryDecision, ...] = ("adopt", "browse", "ignore")
_ADOPTION_PROVISIONING_KEYS: tuple[str, ...] = (
    "project_id",
    "project_memory_id",
    "project_plan_id",
    "project_training_id",
    "project_agent_context_id",
)


@dataclass(frozen=True, slots=True)
class ProjectDiscovery:
    """A project candidate whose ownership is deliberately unresolved by default.

    Classification only observes a candidate. It never creates project memory,
    a plan, training state, or write authority. Those are allowed only after an
    explicit decision and, for adoption, independently verifiable provisioning.
    """

    discovery_id: str
    project_path: str
    project_name: str
    summary: FirstLookSummary
    status: ProjectDiscoveryStatus
    available_decisions: tuple[ProjectDiscoveryDecision, ...]
    discovered_at: str
    selected_decision: ProjectDiscoveryDecision | None = None
    trusted_boundary: bool = False
    is_managed: bool = False
    is_browse_only: bool = False
    persistent_memory_created: bool = False
    provisioning_required: bool = False
    adoption_artifacts: dict[str, str] | None = None
    adoption_job_id: str | None = None
    reason: str = ""

    def to_payload(self) -> dict[str, Any]:
        """Return a route-ready JSON payload without implying project takeover."""
        return {
            "discovery_id": self.discovery_id,
            "project_path": self.project_path,
            "project_name": self.project_name,
            "summary": self.summary.model_dump(mode="json"),
            "status": self.status,
            "available_decisions": list(self.available_decisions),
            "selected_decision": self.selected_decision,
            "trusted_boundary": self.trusted_boundary,
            "is_managed": self.is_managed,
            "is_browse_only": self.is_browse_only,
            "persistent_memory_created": self.persistent_memory_created,
            "provisioning_required": self.provisioning_required,
            "adoption_artifacts": dict(self.adoption_artifacts or {}),
            "adoption_job_id": self.adoption_job_id,
            "reason": self.reason,
            "discovered_at": self.discovered_at,
        }
