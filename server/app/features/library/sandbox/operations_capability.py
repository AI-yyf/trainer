"""Host capability summary for the sandbox, probed rather than assumed."""
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Literal, Protocol

from ....core.models import (
    SandboxCapabilityStatus,
    SandboxCapabilitySummary,
    SandboxNetworkExecutionFacts,
    SandboxPlatformInfo,
)
from .operations_layout import current_platform

if TYPE_CHECKING:
    from ....features.workspace.authority import WorkspaceAuthority


class ProjectIdentityResolver(Protocol):
    """The only collaborator the capability helpers need from a sandbox service.

    Declared structurally so the lanes can pass `self` without depending on the
    `SandboxService` facade that composes them.
    """

    def _resolved_project_identity(self, workspace_id: str) -> "WorkspaceAuthority | None": ...


def resolve_capability_workspace_trust_state(service: ProjectIdentityResolver, workspace_id: str) -> str:
    """Fail-closed trust label: missing attestation -> unknown; untrusted/remote never paint trusted."""
    project = service._resolved_project_identity(workspace_id)
    if project is None:
        return "unknown"
    if not project.is_workspace_trusted:
        return "untrusted"
    if project.is_remote_workspace:
        return "remote"
    if not project.active_workspace_root:
        return "unknown"
    return "trusted"

def build_capability_summary(
    service: ProjectIdentityResolver,
    root: Path,
    *,
    workspace_id: str = "",
) -> SandboxCapabilitySummary:
    import platform

    plat = current_platform()
    path_sep = "\\" if plat == "windows" else "/"
    shell_family: Literal["powershell", "posix"] = "powershell" if plat == "windows" else "posix"
    case_sens: Literal["case-sensitive", "case-insensitive"] = (
        "case-insensitive" if plat in {"windows", "macos"} else "case-sensitive"
    )
    platform_info = SandboxPlatformInfo(
        os=plat,
        architecture=platform.machine().lower(),
        shell_family=shell_family,
        path_separator=path_sep,
        case_sensitivity=case_sens,
        default_encoding="utf-8",
        workspace_trust_state=resolve_capability_workspace_trust_state(service, workspace_id),
    )
    # Imported lazily: the sandbox package must not depend on the LLM package at import
    # time, but the exec lane owns the only truthful answer about its own kernel sandbox.
    from ....llm.library_exec_capability import library_exec_capability

    exec_capability = library_exec_capability()
    degradation = [
        f"Sandbox root and platform path semantics are normalized for {plat}; the current root is {root}.",
    ]
    if not exec_capability.kernel_sandbox:
        degradation.append(
            "No OS kernel sandbox on this host: library_exec fails closed (only a bare echo "
            "runs), unlike macOS (Seatbelt) and Linux (bwrap)."
        )
    return SandboxCapabilitySummary(
        platform=platform_info,
        permission_state="coach_only",
        path_guard_status=SandboxCapabilityStatus(
            status="available",
            summary="Sandbox path resolution is enforced server-side and escapes are blocked before file operations.",
            policy="trainer.resource_sandbox.path_guard.v1",
        ),
        archive_audit_status=SandboxCapabilityStatus(
            status="available",
            summary="Archive dry-run audit blocks path escapes and unsafe payload patterns.",
            policy="trainer.resource_sandbox.archive_dry_run.v1",
        ),
        skill_manifest_status=(
            SandboxCapabilityStatus(
                status="available",
                summary="Library execution is gated by OS kernel sandbox (Seatbelt / bwrap).",
                policy="trainer.resource_sandbox.library_exec.v1",
            )
            if exec_capability.kernel_sandbox
            else SandboxCapabilityStatus(
                status="unavailable",
                summary=(
                    "Library execution is unavailable on this host: no OS kernel sandbox "
                    "(Seatbelt / bwrap), so library_exec fails closed."
                ),
                reason_code=exec_capability.reason_code,
                reasons=[exec_capability.summary],
                policy="trainer.resource_sandbox.library_exec.v1",
            )
        ),
        skill_runtime_status=(
            SandboxCapabilityStatus(
                status="available",
                summary="Library runtime commands execute strictly inside the managed library root.",
                policy="trainer.resource_sandbox.library_exec.v1",
            )
            if exec_capability.kernel_sandbox
            else SandboxCapabilityStatus(
                status="unavailable",
                summary=(
                    "Library runtime commands cannot run on this host: library_exec needs an "
                    "OS kernel sandbox and fails closed without one."
                ),
                reason_code=exec_capability.reason_code,
                reasons=[exec_capability.summary],
                policy="trainer.resource_sandbox.library_exec.v1",
            )
        ),
        network_execution_status=(
            SandboxCapabilityStatus(
                status="degraded",
                summary="Outbound network access is disabled inside library_exec; use web_fetch instead.",
                reason_code="network_egress_disabled_in_sandbox",
                reasons=["library_exec disables outbound network access via OS kernel sandbox."],
                policy="trainer.resource_sandbox.library_exec.v1",
                network_facts=SandboxNetworkExecutionFacts(),
            )
            if exec_capability.kernel_sandbox
            else SandboxCapabilityStatus(
                status="unavailable",
                summary=(
                    "Library command execution is disabled on this host because no OS kernel "
                    "sandbox backend is available; use web_fetch for network access."
                ),
                reason_code=exec_capability.reason_code,
                reasons=[exec_capability.summary],
                policy="trainer.resource_sandbox.library_exec.v1",
                network_facts=SandboxNetworkExecutionFacts(),
            )
        ),
        output_boundary_status=SandboxCapabilityStatus(
            status="available",
            summary="Sandbox output writes are confined to managed roots.",
            policy="trainer.resource_sandbox.path_guard.v1",
        ),
        cross_system_degradation=degradation,
    )
