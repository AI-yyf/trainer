"""card_templates helpers: _FLASH_DEFAULT_SPECS, _resolve_bilingual_value, _practice_defaults, _flash_defaults, _ensure_flash_contract, _guided_fact_text, _resource_knowledge_evidence, _derive_resource_trust_state."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    CardGenerationContext,
    ResourceKnowledgeEvidence,
    TrainingCardCandidateSnapshot,
)
from ....platform.text import localized_text as _localized_text
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_DEBUG,
    _GUIDED_SCENARIO_PACK_FUNCTION,
    _GUIDED_SCENARIO_PACK_REMOTE,
    _RESOURCE_BLOCKING_FLAGS,
)
from .card_templates_normalize_function_guidance import (
    _subject_taxonomy,
)
from .card_templates_practice_default_specs import _PRACTICE_DEFAULT_SPECS

_FLASH_DEFAULT_SPECS = {'remote': {'scenario': 'remote ssh tunnel',
            'problem_statement': ('State the one remote-boundary rule that keeps host ownership and '
                                  'credential placement honest before deeper coaching continues.',
                                  '先说清远程边界规则：主机归属和凭据放置为什么成立，然后再继续更深的教学。'),
            'suggested_workspace_action': ('Answer first, then name the workspace type and one real path '
                                           'or storage fact.',
                                           '先作答，再说出工作区类型和一个真实路径或存储事实。'),
            'deliverable': ('One sentence naming the workspace type, owning host, and safe credential '
                            'mode.',
                            '一句话说清工作区类型、文件归属主机和安全凭据模式。'),
            'validation_method': ('Check the rule against one real workspace fact instead of answering '
                                  'from habit.',
                                  '不要凭习惯作答，要用一个真实工作区事实来核对这条规则。'),
            'learner_deliverables': [('One sentence stating the remote type and owning host.',
                                      '一句话说出远程类型和真正拥有文件的主机。'),
                                     ('One credential decision tied to that boundary.',
                                      '给出一个和这个边界对应的凭据决策。')],
            'verification_steps': [('Name the remote surface first: SSH, tunnels, dev container, WSL, or '
                                    'local.',
                                    '先说出远程表面类型：SSH、tunnels、dev container、WSL 或 local。'),
                                   ('Tie the answer to one real path, mount point, or storage boundary.',
                                    '再把答案绑定到一个真实路径、挂载点或存储边界。')],
            'success_signal': ('You can restate the remote boundary rule and support it with one real host '
                               'or path fact.',
                               '你能复述远程边界规则，并用一个真实主机或路径事实支撑它。'),
            'stuck_recovery': ('Shrink the answer to one judgment: which host owns the workspace files?',
                               '先把问题缩成一个判断：到底是哪台主机拥有工作区文件？'),
            'reflection_prompt': ('Which boundary fact made the remote credential rule feel trustworthy '
                                  'this time?',
                                  '这次是哪条边界事实让远程凭据规则终于变得可信了？'),
            'return_with': ('Return with the boundary rule, the owning host, and the credential decision.',
                            '带着边界规则、文件归属主机和凭据决策回来。'),
            'next_after_completion': ('Return with the boundary rule, then continue the paired remote '
                                      'practice step.',
                                      '带着这条边界规则回来，然后继续配套的远程实践卡。')},
 'debug': {'scenario': 'debug breakpoint traceback',
           'problem_statement': ('State the smallest trustworthy debug loop before you touch code again.',
                                 '先说清最小可信 debug loop，再决定要不要继续改代码。'),
           'suggested_workspace_action': ('Answer first, then point to the repro step, pause point, or '
                                          'bad-state observation it governs.',
                                          '先作答，再指出它对应的复现步骤、暂停点或坏状态观察。'),
           'deliverable': ('One sentence naming the repro, the pause point, and the first wrong state.',
                           '一句话说出复现、暂停点和第一个错误状态。'),
           'validation_method': ('Check whether the answer still forces reproduce -> pause -> observe, '
                                 'rather than guess -> edit.',
                                 '检查这条答案是否仍然逼着你先复现、再暂停、再观察，而不是先猜再改。'),
           'learner_deliverables': [('The smallest debug rule in your own words.', '用你自己的话说出最小 debug 规则。'),
                                    ('One concrete repro or breakpoint anchor.', '给出一个具体的复现点或断点锚点。')],
           'verification_steps': [('Make sure the answer includes one repro, one pause point, and one '
                                   'observed bad state.',
                                   '确认答案同时包含一次复现、一个暂停点和一个被观察到的坏状态。'),
                                  ('Reject answers that jump straight from symptom to code edit.',
                                   '排除那种从症状直接跳到改代码的答案。')],
           'success_signal': ('You can restate the debug loop without skipping the first trustworthy '
                              'observation.',
                              '你能复述这条 debug loop，而且不会跳过第一个可信观察点。'),
           'stuck_recovery': ('Reduce the answer to one repro and one pause point, then rebuild from '
                              'there.',
                              '先把答案缩成一次复现和一个暂停点，再从那里重新搭起来。'),
           'reflection_prompt': ('What part of the loop keeps you from editing on instinct?',
                                 '这条 loop 里哪一部分最能防止你靠直觉乱改？'),
           'return_with': ('Return with the debug rule, the pause point, and the first wrong state.',
                           '带着 debug 规则、暂停点和第一个错误状态回来。'),
           'next_after_completion': ('Return with the debug rule, then open the paired practice card in '
                                     'the real failure path.',
                                     '带着这条 debug 规则回来，然后在真实故障路径里打开配套的实践卡。')},
 'function': {'scenario': 'function call site hover',
              'problem_statement': ('State the editor-signal rule that lets you recover one function '
                                    'contract without guessing.',
                                    '说清一条编辑器信号规则，让你能不靠猜测恢复一个 function contract。'),
              'suggested_workspace_action': ('Answer first, then name one hover, signature help, '
                                             'definition, or call-site anchor.',
                                             '先作答，再指出一个 hover、signature help、definition 或 call site 锚点。'),
              'deliverable': ('One sentence separating quick hints from the source of truth.',
                              '一句话区分“快速提示”和“真正的事实来源”。'),
              'validation_method': ('Check that the answer distinguishes editor hints from definition and '
                                    'live call sites.',
                                    '检查答案是否把编辑器提示和 definition、真实 call site 区分开了。'),
              'learner_deliverables': [('The one rule that separates hint from proof.',
                                        '那条把“提示”和“证明”分开的规则。'),
                                       ('One real function or call-site anchor where it applies.',
                                        '一个它真正适用的函数或 call site 锚点。')],
              'verification_steps': [('Make sure the answer names what hover or signature help can '
                                      'suggest.',
                                      '确认答案说清了 hover 或 signature help 能提示什么。'),
                                     ('Make sure it also names what definition or a real caller must still '
                                      'prove.',
                                      '同时确认它也说清了 definition 或真实调用者还必须证明什么。')],
              'success_signal': ('You can explain the function-contract rule and tie it to one real call '
                                 'site.',
                                 '你能解释 function contract 规则，并把它绑到一个真实 call site 上。'),
              'stuck_recovery': ('Shrink the answer to one distinction: quick hint versus actual contract '
                                 'proof.',
                                 '先把答案缩成一个区分：快速提示 vs 真正的 contract 证明。'),
              'reflection_prompt': ('Which editor signal gave a hint, and which signal actually proved the '
                                    'contract?',
                                    '哪个编辑器信号只是给了提示，哪个信号才真正证明了 contract？'),
              'return_with': ('Return with the contract rule and one checked call-site anchor.',
                              '带着 contract 规则和一个已核对的 call site 锚点回来。'),
              'next_after_completion': ('Return with the contract rule, then recover one real call site in '
                                        'the paired practice step.',
                                        '带着这条 contract 规则回来，然后在配套实践卡里恢复一个真实 call site。')},
 'code': {'scenario': 'python api implementation',
          'problem_statement': ('State the one rule or boundary that keeps {topic} safe before you widen '
                                'the live workspace task again.',
                                '先说清一条规则或边界，让 {topic} 在重新回到真实工作区任务前保持安全。'),
          'suggested_workspace_action': ('Answer first, then name one file, symbol, API, or boundary where '
                                         'the rule applies.',
                                         '先作答，再说出一个它真正适用的文件、符号、API 或边界。'),
          'deliverable': ('One short rule plus one concrete code anchor.', '一条简短规则，加上一个具体的代码锚点。'),
          'validation_method': ('Check the answer against one real symbol, API contract, or failure '
                                'boundary.',
                                '用一个真实符号、API contract 或失败边界来核对这条答案。'),
          'learner_deliverables': [('The rule in one or two sentences.', '用一两句话写出这条规则。'),
                                   ('One real code anchor where it applies.', '指出一个真实代码锚点。')],
          'verification_steps': [('Keep the answer tied to one boundary, role, or failure mode.',
                                  '让答案始终绑在一个边界、角色或失败模式上。'),
                                 ('Name the code anchor that makes the answer trustworthy.',
                                  '说出那个让答案可信的代码锚点。')],
          'success_signal': ('You can restate the rule and connect it to one real code anchor without '
                             'guessing.',
                             '你能复述这条规则，并把它连到一个真实代码锚点上，而不是靠猜。'),
          'stuck_recovery': ('Shrink the answer to one rule and one code anchor.', '把答案缩成一条规则和一个代码锚点。'),
          'reflection_prompt': ('Which boundary or signal finally made this code concept feel solid?',
                                '这次到底是哪条边界或信号让这个代码概念真正稳住了？'),
          'return_with': ('Return with the rule and the code anchor you used.', '带着这条规则和你使用的代码锚点回来。'),
          'next_after_completion': ('Return with the checked rule, then open one small practice step in '
                                    'the live workspace.',
                                    '带着已核对的规则回来，然后在真实工作区里开启一个更小的实践步骤。')},
 'general': {'scenario': 'general concept',
             'problem_statement': ('State the one rule, contrast, or proof step that makes {topic} precise '
                                   'before you widen the topic again.',
                                   '先说清一条规则、对比点或证明步骤，让 {topic} 在继续扩展前保持精确。'),
             'suggested_workspace_action': ('Answer first, then name one example, sentence, passage, or '
                                            'proof step where the idea applies.',
                                            '先作答，再指出一个它真正适用的例子、句子、片段或证明步骤。'),
             'deliverable': ('One short rule plus one concrete anchor.', '一条简短规则，加上一个具体锚点。'),
             'validation_method': ('Check the answer against one example, contrast, or proof step instead '
                                   'of memorizing empty wording.',
                                   '不要背空话，要用一个例子、对比点或证明步骤来核对答案。'),
             'learner_deliverables': [('The rule in one or two sentences.', '用一两句话写出这条规则。'),
                                      ('One concrete anchor that keeps the rule honest.',
                                       '给出一个让这条规则保持诚实的具体锚点。')],
             'verification_steps': [('Keep the answer tied to one contrast, example, or proof step.',
                                     '让答案始终绑在一个对比点、例子或证明步骤上。'),
                                    ('State why that anchor really supports the answer.',
                                     '说明为什么这个锚点真的支撑了答案。')],
             'success_signal': ('You can restate the rule and attach it to one concrete anchor without '
                                'drifting into vague wording.',
                                '你能复述这条规则，并把它绑到一个具体锚点上，而不会漂成空泛表述。'),
             'stuck_recovery': ('Shrink the answer to one rule and one anchor.', '先把答案缩成一条规则和一个锚点。'),
             'reflection_prompt': ('Which contrast or proof step made this answer finally click?',
                                   '这次到底是哪一个对比点或证明步骤让答案真正卡住了？'),
             'return_with': ('Return with the rule and the concrete anchor you used.',
                             '带着这条规则和你使用的具体锚点回来。'),
             'next_after_completion': ('Return with the checked rule, then decide whether to try one '
                                       'example or continue flash review.',
                                       '带着已核对的规则回来，然后决定是做一个例子，还是继续 flash 复习。')}}


def _resolve_bilingual_value(value: Any, language: str | None, *, topic: str = "", scenario: str = "") -> Any:
    if isinstance(value, tuple) and len(value) == 2 and all(isinstance(part, str) for part in value):
        rendered = _localized_text(value[0], value[1], language)
        if topic:
            rendered = rendered.replace("{topic}", topic)
        if scenario:
            rendered = rendered.replace("{scenario}", scenario)
        return rendered
    if isinstance(value, list):
        return [_resolve_bilingual_value(item, language, topic=topic, scenario=scenario) for item in value]
    if isinstance(value, dict):
        return {k: _resolve_bilingual_value(v, language, topic=topic, scenario=scenario) for k, v in value.items()}
    return value


def _practice_defaults(context: CardGenerationContext, language: str | None) -> dict[str, Any]:
    topic = context.focus_area or context.target_skill or _localized_text("this topic", "这个主题", language)
    taxonomy = _subject_taxonomy(context)
    branch = taxonomy.subtype if taxonomy.subtype in _PRACTICE_DEFAULT_SPECS else ("code" if taxonomy.family == "code" else "general")
    return _resolve_bilingual_value(_PRACTICE_DEFAULT_SPECS[branch], language, topic=topic)


def _flash_defaults(
    context: CardGenerationContext,
    source_key: str,
    language: str | None,
    scenario_pack: str = "",
) -> dict[str, Any]:
    topic = context.focus_area or context.target_skill or _localized_text("this concept", "这个概念", language)
    taxonomy = _subject_taxonomy(context)
    scenario = context.context_hint or _localized_text(
        f"Keep {topic} grounded in one stable rule before widening the thread.",
        f"先把 {topic} 压成一条稳定规则，再继续扩展当前主线。",
        language,
    )
    if scenario_pack == _GUIDED_SCENARIO_PACK_REMOTE or taxonomy.subtype == "remote":
        branch = "remote"
    elif scenario_pack == _GUIDED_SCENARIO_PACK_DEBUG or taxonomy.subtype == "debug":
        branch = "debug"
    elif scenario_pack == _GUIDED_SCENARIO_PACK_FUNCTION or taxonomy.subtype == "function":
        branch = "function"
    elif taxonomy.family == "code":
        branch = "code"
    else:
        branch = "general"
    resolved = _resolve_bilingual_value(_FLASH_DEFAULT_SPECS[branch], language, topic=topic, scenario=scenario)
    resolved["scenario"] = scenario
    return resolved


def _ensure_flash_contract(
    card: TrainingCardCandidateSnapshot,
    context: CardGenerationContext,
    source_key: str,
) -> TrainingCardCandidateSnapshot:
    if card.card_type != "flash":
        return card

    language = context.response_language
    defaults = _flash_defaults(context, source_key, language, card.scenario_pack)
    special_pack = card.scenario_pack in {
        _GUIDED_SCENARIO_PACK_REMOTE,
        _GUIDED_SCENARIO_PACK_DEBUG,
        _GUIDED_SCENARIO_PACK_FUNCTION,
    }

    card.scenario = card.scenario or card.context or defaults["scenario"]
    card.problem_statement = card.problem_statement or defaults["problem_statement"]
    card.suggested_workspace_action = card.suggested_workspace_action or defaults["suggested_workspace_action"]
    card.deliverable = card.deliverable or defaults["deliverable"]
    card.validation_method = card.validation_method or defaults["validation_method"]
    if not card.learner_deliverables:
        card.learner_deliverables = list(defaults["learner_deliverables"])
    if not card.verification_steps:
        card.verification_steps = list(defaults["verification_steps"])
    card.success_signal = card.success_signal or defaults["success_signal"]
    card.stuck_recovery = card.stuck_recovery or defaults["stuck_recovery"]
    card.reflection_prompt = card.reflection_prompt or defaults["reflection_prompt"]
    card.return_with = card.return_with or defaults["return_with"]
    if special_pack or not card.next_after_completion.strip():
        card.next_after_completion = defaults["next_after_completion"]
    return card


def _guided_fact_text(value: object, limit: int = 320) -> str:
    text = " ".join(str(value or "").split())
    return text[:limit].rstrip()


def _resource_knowledge_evidence(
    context: CardGenerationContext,
) -> tuple[ResourceKnowledgeEvidence | None, str, str, str, str]:
    evidence = context.resource_knowledge_evidence
    if evidence is None:
        return None, "", "", "", ""
    resource_id = _guided_fact_text(evidence.resource_id, limit=160)
    fragment_id = _guided_fact_text(evidence.fragment_id, limit=160)
    source_type = _guided_fact_text(evidence.source_type, limit=120)
    focus = _guided_fact_text(evidence.focus_area, limit=240)
    summary = _guided_fact_text(evidence.summary, limit=480)
    if not resource_id or not fragment_id or not source_type or not focus or not summary:
        return evidence, "", "", "", ""
    return evidence, fragment_id, source_type, focus, summary


def _derive_resource_trust_state(context: CardGenerationContext) -> str:
    explicit = str(context.resource_trust_state or "").strip().lower()
    if explicit:
        return explicit
    flags = {str(flag or "").strip().lower() for flag in context.resource_quality_flags}
    if context.resource_missing:
        return "untrusted"
    if flags & _RESOURCE_BLOCKING_FLAGS:
        return "untrusted"
    if "stale" in flags or str(context.resource_freshness or "").strip().lower() == "stale":
        return "stale"
    if context.resource_trust_score >= 0.75:
        return "trusted"
    if context.resource_trust_score >= 0.45:
        return "unknown"
    return "untrusted"
