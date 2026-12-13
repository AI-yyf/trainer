"""Pydantic v2 contract schemas for `/v1/verify/*`.

Every field here is a *host fact*, never a declaration: the response is produced by
probing the modules that own the behaviour, so a host without a kernel sandbox or
without a tree-sitter grammar reports exactly that.
"""

from __future__ import annotations

from pydantic import BaseModel, Field


class VerifySandboxCapability(BaseModel):
    """What actually bounds verification command execution on this host."""

    kernel_sandbox: bool
    backend: str
    reason_code: str = ""


class VerifyStructuralCapability(BaseModel):
    """Which structural-analysis backends are importable right now."""

    python_ast: bool
    tree_sitter_core: bool
    tree_sitter_language_pack: bool
    tree_sitter_python_grammar: bool
    grammar_languages: list[str] = Field(default_factory=list)


class VerifyCapabilityResponse(BaseModel):
    sandbox: VerifySandboxCapability
    structural: VerifyStructuralCapability
    toolchain_languages: list[str] = Field(default_factory=list)
