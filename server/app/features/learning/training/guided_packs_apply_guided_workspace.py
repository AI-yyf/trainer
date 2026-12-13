"""guided_packs helpers: _apply_guided_workspace_facts."""

from __future__ import annotations

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_DEBUG,
    _GUIDED_SCENARIO_PACK_DEPENDENCY,
    _GUIDED_SCENARIO_PACK_FUNCTION,
    _GUIDED_SCENARIO_PACK_REMOTE,
    _GUIDED_SCENARIO_PACK_RESOURCE,
    _derive_resource_trust_state,
    _guided_fact_text,
    _resource_knowledge_evidence,
)
from .guided_packs_guided_missing_fact import (
    _grounded_pack_card,
    _guided_function_anchor,
    _guided_missing_fact_card,
    _guided_scenario_skeleton_source,
)
from .guided_packs_scenario_cards import (
    _guided_fact_path,
    _guided_remote_name,
    _verified_dependency_usage,
)


def _apply_guided_workspace_facts(
    card: TrainingCardCandidateSnapshot,
    *,
    pack: str,
    context: CardGenerationContext,
) -> TrainingCardCandidateSnapshot:
    if pack not in {
        _GUIDED_SCENARIO_PACK_REMOTE,
        _GUIDED_SCENARIO_PACK_DEBUG,
        _GUIDED_SCENARIO_PACK_FUNCTION,
        _GUIDED_SCENARIO_PACK_RESOURCE,
        _GUIDED_SCENARIO_PACK_DEPENDENCY,
    }:
        return card

    if pack == _GUIDED_SCENARIO_PACK_RESOURCE:
        resource_id = _guided_fact_text(context.resource_id, limit=160)
        evidence, fragment_id, source_type, knowledge_focus, source_context = _resource_knowledge_evidence(context)
        trust_state = _derive_resource_trust_state(context)
        evidence_resource_id = _guided_fact_text(evidence.resource_id if evidence is not None else "", limit=160)
        if not resource_id or evidence_resource_id != resource_id or not fragment_id or not source_type or not knowledge_focus or not source_context:
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a trusted indexed resource fragment and knowledge atom",
                missing_chinese="可信已索引资料的片段与知识原子",
                context=context,
            ).model_copy(update={"trust_state": trust_state})
        if trust_state != "trusted":
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a trusted indexed resource",
                missing_chinese="一份可信且已索引的资料",
                context=context,
            ).model_copy(update={"trust_state": trust_state})
        return _grounded_pack_card(
            card,
            context,
            files_to_touch=[],
            why_now_suffix=(
                f"Coach confirmed trusted resource `{resource_id}` for `{knowledge_focus}`.",
                f"Coach 已确认可信资料`{resource_id}`可用于`{knowledge_focus}`。",
            ),
            action=(
                f"Read trusted resource `{resource_id}`, state one knowledge atom about `{knowledge_focus}`, then queue one next card.",
                f"阅读可信资料`{resource_id}`，说明一个关于`{knowledge_focus}`的知识原子，再排入一张下一步卡片。",
            ),
            verification_steps=[
                (f"Confirm that `{resource_id}` remains trusted before extracting `{knowledge_focus}`.", f"提取`{knowledge_focus}`前，确认`{resource_id}`仍处于可信状态。"),
                ("Return one knowledge atom and the next card it should create.", "带回一个知识原子及其应生成的下一张卡片。"),
            ],
            source_chain=[
                (f"Resource ID: {resource_id}", f"资料 ID：{resource_id}"),
                (f"Fragment ID: {fragment_id}", f"片段 ID：{fragment_id}"),
                (f"Source type: {source_type}", f"来源类型：{source_type}"),
                (f"Trust state: {trust_state}", f"可信状态：{trust_state}"),
                (f"Knowledge atom: {knowledge_focus}", f"知识原子：{knowledge_focus}"),
                (f"Evidence: {source_context}", f"证据：{source_context}"),
            ],
            extra={"status": "candidate", "trust_state": trust_state},
        )

    if pack == _GUIDED_SCENARIO_PACK_DEPENDENCY:
        dependency = _guided_fact_text(context.target_skill or context.focus_area, limit=240)
        usage_evidence = _verified_dependency_usage(context, dependency)
        if not dependency or usage_evidence is None:
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a dependency/API name and a verified import, call, or declaration",
                missing_chinese="依赖/API 名称及已验证的导入、调用或声明",
                context=context,
            )
        evidence_path = _guided_fact_path(usage_evidence.file_path)
        evidence_kind = _guided_fact_text(usage_evidence.kind, limit=40).lower()
        evidence_identifier = _guided_fact_text(usage_evidence.identifier, limit=240)
        evidence_summary = _guided_fact_text(usage_evidence.summary, limit=320)
        context_source = (
            (f"Verified declaration: {evidence_summary}", f"已验证声明：{evidence_summary}")
            if evidence_kind == "declaration"
            else (f"Verified {evidence_kind}: {evidence_summary} in {evidence_path}", f"已验证{evidence_kind}：{evidence_summary}，位于{evidence_path}")
        )
        return _grounded_pack_card(
            card,
            context,
            files_to_touch=[evidence_path] if evidence_path else [],
            why_now_suffix=(
                f"Coach verified `{dependency}` through {evidence_kind} `{evidence_identifier}`.",
                f"Coach 通过{evidence_kind}验证了`{dependency}`（`{evidence_identifier}`）。",
            ),
            action=(
                f"Use `{dependency}` through the verified usage, then record one output before claiming mastery.",
                f"通过已验证的使用方式使用`{dependency}`，并在声称掌握前记录一个输出。",
            ),
            verification_steps=[
                (f"Exercise one real capability of `{dependency}` through the verified usage.", f"通过已验证的使用方式练习`{dependency}`的一项真实能力。"),
                ("Return one verified output, response, or assertion and one sharp edge you checked.", "带回一个已验证的输出、响应或断言，以及一个已检查的边缘条件。"),
            ],
            source_chain=[
                (f"Dependency/API: {dependency}", f"依赖/API：{dependency}"),
                context_source,
                ("Verification target: one real output", "验证目标：一个真实输出"),
            ],
            extra={"status": "candidate"},
        )

    path = _guided_fact_path(context.current_file_path)
    workspace_root = _guided_fact_path(context.workspace_root_path)

    if pack == _GUIDED_SCENARIO_PACK_FUNCTION:
        anchor = _guided_function_anchor(context, path) if path else ""
        if not anchor:
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a code-file path and selected code or file content",
                missing_chinese="代码文件路径与选中代码或文件内容",
                context=context,
            )
        return _grounded_pack_card(
            card,
            context,
            files_to_touch=[path],
            why_now_suffix=(
                f"Coach supplied {anchor}; use that real code instead of a template call site.",
                f"Coach 已提供{anchor}；请使用这段真实代码，而不是模板调用点。",
            ),
            action=(
                f"Open `{path}`, inspect {anchor} with Hover or Signature Help, then state its contract before editing.",
                f"打开`{path}`，用 Hover 或 Signature Help 检查{anchor}，再在编辑前说清其 contract。",
            ),
            constraints=[(f"Keep the investigation anchored to {anchor}.", f"将调查锁定在{anchor}。")],
            verification_steps=[
                (f"Inspect {anchor} in `{path}` with editor guidance.", f"在`{path}`中用编辑器提示检查{anchor}。"),
                (f"Record the parameter and return contract supported by the current code in `{path}`.", f"记录`{path}`当前代码支持的参数和 return contract。"),
            ],
            source_chain=[
                _guided_scenario_skeleton_source(context),
                (f"Current file: {path}", f"当前文件：{path}"),
                (f"Code anchor: {anchor}", f"代码锚点：{anchor}"),
            ],
        )

    if pack == _GUIDED_SCENARIO_PACK_DEBUG:
        diagnostics = [
            item_text for item in context.current_file_diagnostics if (item_text := _guided_fact_text(item, limit=360))
        ]
        if not path or not diagnostics:
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a current file path and at least one diagnostic",
                missing_chinese="当前文件路径与至少一条诊断",
                context=context,
            )
        diagnostic = diagnostics[0]
        return _grounded_pack_card(
            card,
            context,
            files_to_touch=[path],
            why_now_suffix=(
                f"Coach supplied a diagnostic for `{path}`: `{diagnostic}`.",
                f"Coach 已提供`{path}`的诊断：`{diagnostic}`。",
            ),
            action=(
                f"Reproduce the diagnostic in `{path}` before editing, then pause at the first useful state boundary.",
                f"编辑前先在`{path}`中复现诊断，然后在第一个有用的状态边界暂停。",
            ),
            constraints=[(f"Keep the debug loop anchored to the reported diagnostic in `{path}`.", f"将调试闭环锁定在`{path}`中已报告的诊断。")],
            verification_steps=[
                (f"Reproduce the reported diagnostic in `{path}`: `{diagnostic}`.", f"在`{path}`中复现已报告的诊断：`{diagnostic}`。"),
                (f"Record the first verified bad state before changing `{path}`.", f"修改`{path}`前，记录第一个已验证的错误状态。"),
            ],
            source_chain=[
                _guided_scenario_skeleton_source(context),
                (f"Current file: {path}", f"当前文件：{path}"),
                (f"Diagnostic: {diagnostic}", f"诊断：{diagnostic}"),
            ],
        )

    remote_name = _guided_remote_name(context)
    boundary = workspace_root or path
    if not remote_name or not boundary:
        return _guided_missing_fact_card(
            card,
            pack=pack,
            missing="a remote identity and a current workspace path or file path",
            missing_chinese="远程身份与当前工作区路径或文件路径",
            context=context,
        )
    return _grounded_pack_card(
        card,
        context,
        files_to_touch=[path] if path else [],
        why_now_suffix=(
            f"Coach supplied remote identity `{remote_name}` and boundary `{boundary}`.",
            f"Coach 已提供远程身份`{remote_name}`和边界`{boundary}`。",
        ),
        action=(
            f"Inspect remote identity `{remote_name}` against workspace boundary `{boundary}` before making a credential decision.",
            f"在做凭据决策前，先对照远程身份`{remote_name}`与工作区边界`{boundary}`。",
        ),
        constraints=[(f"Use only the reported remote identity `{remote_name}` and boundary `{boundary}`.", f"只使用已报告的远程身份`{remote_name}`和边界`{boundary}`。")],
        verification_steps=[
            (f"Confirm remote identity `{remote_name}` for workspace boundary `{boundary}`.", f"确认工作区边界`{boundary}`对应的远程身份`{remote_name}`。"),
            (f"State the credential decision for `{remote_name}` before touching project code.", f"触碰项目代码前，说明`{remote_name}`的凭据决策。"),
        ],
        source_chain=[
            _guided_scenario_skeleton_source(context),
            (f"Remote identity: {remote_name}", f"远程身份：{remote_name}"),
            (f"Workspace boundary: {boundary}", f"工作区边界：{boundary}"),
        ],
    )
