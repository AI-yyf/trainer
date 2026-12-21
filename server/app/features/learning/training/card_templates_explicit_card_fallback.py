"""card_templates helpers: _EXPLICIT_CARD_FALLBACK_COPY, _WHY_NOW_MESSAGES, _WHY_NOW_MESSAGES_ZH, _WHY_NOW_MESSAGES_BY_LOCALE, _RESOURCE_BLOCKING_FLAGS, _GUIDED_SCENARIO_PACK_REMOTE, _GUIDED_SCENARIO_PACK_DEBUG, _GUIDED_SCENARIO_PACK_FUNCTION."""

from __future__ import annotations

from ....core.models import (
    CardGenerationContext,
)
from ....core.subject_taxonomy import build_subject_blob

_EXPLICIT_CARD_FALLBACK_COPY: dict[str, dict[str, str]] = {
    "es-ES": {
        "practice_title": "Práctica: {topic}",
        "flash_title": "Tarjeta: {topic}",
        "why_now": "Esta tarjeta refuerza el siguiente paso antes de ampliar el tema.",
        "scenario": "Trabaja una parte pequeña y verificable de {topic}.",
        "problem": "Explica una regla, un ejemplo o un límite concreto de {topic}.",
        "action": "Aprende primero; después escribe una respuesta breve con una evidencia concreta.",
        "deliverable": "Una explicación breve de {topic} y una evidencia que la respalde.",
        "self_1": "¿La respuesta se mantiene en un alcance pequeño?",
        "self_2": "¿Puedes señalar una evidencia concreta en lugar de una suposición?",
        "validation": "Contrasta la respuesta con una fuente, un ejemplo o un resultado comprobable.",
        "rubric_1": "La explicación se mantiene precisa y acotada.",
        "rubric_2": "La evidencia comprueba la afirmación sin adivinar.",
        "deliverable_1": "La explicación o el resultado breve.",
        "deliverable_2": "Una frase que diga qué demuestra la evidencia.",
        "verify_1": "Comprueba la regla o el ejemplo exacto usado.",
        "verify_2": "Explica por qué esa evidencia respalda la respuesta.",
        "success": "Puedes explicar {topic} y respaldarlo con una evidencia concreta.",
        "stuck": "Reduce la respuesta a una regla y una evidencia.",
        "reflect": "¿Qué evidencia hizo que esta idea quedara clara?",
        "return": "Vuelve con tu respuesta, la comprobación y una breve reflexión.",
        "next": "Regresa con el resultado verificado y decide el siguiente paso.",
        "question": "¿Cuál es la explicación más pequeña y precisa de {topic}?",
        "flash_context": "Recupera la idea de memoria antes de revisar el material.",
        "expected": "Una explicación concisa de {topic}, con un ejemplo o un límite.",
        "hint_1": "Empieza por la definición o regla central.",
        "hint_2": "Añade un ejemplo, una condición límite o una aplicación.",
        "mistake": "Dar una definición vaga sin evidencia ni límite.",
        "correct": "Bien. La explicación tiene una base comprobable.",
        "incorrect": "Vuelve a la regla más pequeña y añade una evidencia concreta.",
    },
    "fr-FR": {
        "practice_title": "Exercice : {topic}",
        "flash_title": "Carte : {topic}",
        "why_now": "Cette carte consolide la prochaine étape avant d'élargir le sujet.",
        "scenario": "Travaillez une partie petite et vérifiable de {topic}.",
        "problem": "Expliquez une règle, un exemple ou une limite concrète de {topic}.",
        "action": "Apprenez d'abord, puis rédigez une réponse courte avec une preuve concrète.",
        "deliverable": "Une courte explication de {topic} accompagnée d'une preuve.",
        "self_1": "La réponse reste-t-elle dans un périmètre réduit ?",
        "self_2": "Pouvez-vous montrer une preuve concrète plutôt qu'une supposition ?",
        "validation": "Vérifiez la réponse avec une source, un exemple ou un résultat contrôlable.",
        "rubric_1": "L'explication reste précise et limitée.",
        "rubric_2": "La preuve valide l'affirmation sans deviner.",
        "deliverable_1": "La courte explication ou le résultat.",
        "deliverable_2": "Une phrase indiquant ce que la preuve établit.",
        "verify_1": "Vérifiez la règle ou l'exemple exact utilisé.",
        "verify_2": "Expliquez pourquoi cette preuve soutient la réponse.",
        "success": "Vous pouvez expliquer {topic} et le relier à une preuve concrète.",
        "stuck": "Réduisez la réponse à une règle et une preuve.",
        "reflect": "Quelle preuve a rendu cette idée claire ?",
        "return": "Revenez avec votre réponse, la vérification et une brève réflexion.",
        "next": "Revenez avec le résultat vérifié, puis choisissez la suite.",
        "question": "Quelle est l'explication la plus petite et la plus exacte de {topic} ?",
        "flash_context": "Rappelez-vous l'idée avant de rouvrir le matériel.",
        "expected": "Une explication concise de {topic}, avec un exemple ou une limite.",
        "hint_1": "Commencez par la définition ou la règle centrale.",
        "hint_2": "Ajoutez un exemple, une condition limite ou un usage.",
        "mistake": "Donner une définition vague sans preuve ni limite.",
        "correct": "Bien. L'explication est appuyée par une preuve vérifiable.",
        "incorrect": "Revenez à la règle la plus simple et ajoutez une preuve concrète.",
    },
    "de-DE": {
        "practice_title": "Uebung: {topic}",
        "flash_title": "Karte: {topic}",
        "why_now": "Diese Karte festigt den naechsten Schritt, bevor das Thema erweitert wird.",
        "scenario": "Bearbeite einen kleinen, pruefbaren Teil von {topic}.",
        "problem": "Erklaere eine konkrete Regel, ein Beispiel oder eine Grenze von {topic}.",
        "action": "Lerne zuerst und schreibe dann eine kurze Antwort mit einem konkreten Nachweis.",
        "deliverable": "Eine kurze Erklaerung von {topic} und ein Nachweis dafuer.",
        "self_1": "Bleibt die Antwort in einem kleinen Umfang?",
        "self_2": "Kannst du einen konkreten Nachweis statt einer Vermutung zeigen?",
        "validation": "Pruefe die Antwort an einer Quelle, einem Beispiel oder einem nachpruefbaren Ergebnis.",
        "rubric_1": "Die Erklaerung bleibt praezise und begrenzt.",
        "rubric_2": "Der Nachweis bestaetigt die Behauptung ohne Raten.",
        "deliverable_1": "Die kurze Erklaerung oder das Ergebnis.",
        "deliverable_2": "Ein Satz dazu, was der Nachweis belegt.",
        "verify_1": "Pruefe die verwendete Regel oder das genaue Beispiel.",
        "verify_2": "Erklaere, warum der Nachweis die Antwort stuetzt.",
        "success": "Du kannst {topic} erklaeren und mit einem konkreten Nachweis belegen.",
        "stuck": "Reduziere die Antwort auf eine Regel und einen Nachweis.",
        "reflect": "Welcher Nachweis hat diese Idee klar gemacht?",
        "return": "Komm mit deiner Antwort, der Pruefung und einer kurzen Reflexion zurueck.",
        "next": "Komm mit dem verifizierten Ergebnis zurueck und waehle dann den naechsten Schritt.",
        "question": "Was ist die kleinste praezise Erklaerung von {topic}?",
        "flash_context": "Rufe die Idee aus dem Gedächtnis ab, bevor du das Material wieder oeffnest.",
        "expected": "Eine knappe Erklaerung von {topic} mit einem Beispiel oder einer Grenze.",
        "hint_1": "Beginne mit der Kerndefinition oder der zentralen Regel.",
        "hint_2": "Fuege ein Beispiel, eine Grenzbedingung oder eine Anwendung hinzu.",
        "mistake": "Eine vage Definition ohne Nachweis oder Grenze geben.",
        "correct": "Gut. Die Erklaerung hat einen pruefbaren Anker.",
        "incorrect": "Kehre zur kleinsten Regel zurueck und fuege einen konkreten Nachweis hinzu.",
    },
    "ja-JP": {
        "practice_title": "練習: {topic}",
        "flash_title": "カード: {topic}",
        "why_now": "テーマを広げる前に、次の一歩を確実にするカードです。",
        "scenario": "{topic} の小さく検証可能な部分に取り組みます。",
        "problem": "{topic} の具体的な規則、例、または境界を説明してください。",
        "action": "先に学び、次に具体的な根拠を含む短い回答を書いてください。",
        "deliverable": "{topic} の短い説明と、それを支える一つの根拠。",
        "self_1": "回答は小さな範囲に収まっていますか。",
        "self_2": "推測ではなく具体的な根拠を示せますか。",
        "validation": "資料、例、または確認可能な結果と照らして回答を検証します。",
        "rubric_1": "説明は正確で、範囲が限定されています。",
        "rubric_2": "根拠が推測なしで主張を検証しています。",
        "deliverable_1": "短い説明または結果。",
        "deliverable_2": "根拠が何を示すかを説明する一文。",
        "verify_1": "使った規則または正確な例を確認します。",
        "verify_2": "その根拠が回答を支える理由を説明します。",
        "success": "{topic} を説明し、具体的な根拠に結び付けられます。",
        "stuck": "回答を一つの規則と一つの根拠まで小さくしてください。",
        "reflect": "どの根拠でこの考えが明確になりましたか。",
        "return": "回答、検証結果、短い振り返りを持って戻ってください。",
        "next": "検証済みの結果を持って戻り、次の一歩を選びます。",
        "question": "{topic} を最も小さく正確に説明すると何ですか。",
        "flash_context": "資料を開き直す前に、記憶から考えを取り出してください。",
        "expected": "{topic} の簡潔な説明と、一つの例または境界。",
        "hint_1": "中心となる定義または規則から始めてください。",
        "hint_2": "例、境界条件、または利用場面を一つ加えてください。",
        "mistake": "根拠や境界なしに曖昧な定義を述べること。",
        "correct": "よいです。説明に検証可能な根拠があります。",
        "incorrect": "最小の規則に戻り、具体的な根拠を一つ加えてください。",
    },
    "ko-KR": {
        "practice_title": "연습: {topic}",
        "flash_title": "카드: {topic}",
        "why_now": "주제를 넓히기 전에 다음 단계를 확실히 하기 위한 카드입니다.",
        "scenario": "{topic}의 작고 검증 가능한 한 부분을 다룹니다.",
        "problem": "{topic}의 구체적인 규칙, 예시 또는 경계를 설명하세요.",
        "action": "먼저 학습한 뒤 구체적인 근거를 포함한 짧은 답을 작성하세요.",
        "deliverable": "{topic}에 대한 짧은 설명과 이를 뒷받침하는 한 가지 근거.",
        "self_1": "답변이 작은 범위에 머물러 있나요?",
        "self_2": "추측 대신 구체적인 근거를 제시할 수 있나요?",
        "validation": "자료, 예시 또는 확인 가능한 결과와 비교하여 답변을 검증하세요.",
        "rubric_1": "설명이 정확하고 범위가 제한되어 있습니다.",
        "rubric_2": "근거가 추측 없이 주장을 검증합니다.",
        "deliverable_1": "짧은 설명 또는 결과.",
        "deliverable_2": "근거가 무엇을 증명하는지 말하는 한 문장.",
        "verify_1": "사용한 정확한 규칙 또는 예시를 확인하세요.",
        "verify_2": "그 근거가 답변을 뒷받침하는 이유를 설명하세요.",
        "success": "{topic}를 설명하고 구체적인 근거와 연결할 수 있습니다.",
        "stuck": "답을 하나의 규칙과 하나의 근거로 줄이세요.",
        "reflect": "어떤 근거가 이 생각을 분명하게 만들었나요?",
        "return": "답변, 검증 결과, 짧은 성찰을 가지고 돌아오세요.",
        "next": "검증한 결과를 가지고 돌아와 다음 단계를 선택하세요.",
        "question": "{topic}에 대한 가장 작고 정확한 설명은 무엇인가요?",
        "flash_context": "자료를 다시 열기 전에 기억에서 개념을 떠올리세요.",
        "expected": "{topic}에 대한 간결한 설명과 한 가지 예시 또는 경계.",
        "hint_1": "핵심 정의 또는 규칙부터 시작하세요.",
        "hint_2": "예시, 경계 조건 또는 사용 사례를 하나 추가하세요.",
        "mistake": "근거나 경계 없이 모호한 정의를 제시하는 것.",
        "correct": "좋습니다. 설명에 검증 가능한 근거가 있습니다.",
        "incorrect": "가장 작은 규칙으로 돌아가 구체적인 근거를 하나 추가하세요.",
    },
    "pt-BR": {
        "practice_title": "Prática: {topic}",
        "flash_title": "Cartão: {topic}",
        "why_now": "Este cartão consolida o próximo passo antes de ampliar o tema.",
        "scenario": "Trabalhe uma parte pequena e verificável de {topic}.",
        "problem": "Explique uma regra, um exemplo ou um limite concreto de {topic}.",
        "action": "Aprenda primeiro; depois escreva uma resposta curta com uma evidência concreta.",
        "deliverable": "Uma explicação curta de {topic} e uma evidência que a sustente.",
        "self_1": "A resposta permanece em um escopo pequeno?",
        "self_2": "Você consegue mostrar uma evidência concreta em vez de uma suposição?",
        "validation": "Confira a resposta com uma fonte, um exemplo ou um resultado verificável.",
        "rubric_1": "A explicação permanece precisa e limitada.",
        "rubric_2": "A evidência confirma a afirmação sem adivinhação.",
        "deliverable_1": "A explicação curta ou o resultado.",
        "deliverable_2": "Uma frase dizendo o que a evidência prova.",
        "verify_1": "Verifique a regra ou o exemplo exato usado.",
        "verify_2": "Explique por que a evidência sustenta a resposta.",
        "success": "Você consegue explicar {topic} e ligá-lo a uma evidência concreta.",
        "stuck": "Reduza a resposta a uma regra e uma evidência.",
        "reflect": "Qual evidência tornou esta ideia clara?",
        "return": "Volte com sua resposta, a verificação e uma reflexão curta.",
        "next": "Volte com o resultado verificado e escolha o próximo passo.",
        "question": "Qual é a explicação mais pequena e precisa de {topic}?",
        "flash_context": "Recupere a ideia da memória antes de abrir o material novamente.",
        "expected": "Uma explicação concisa de {topic}, com um exemplo ou um limite.",
        "hint_1": "Comece pela definição ou regra central.",
        "hint_2": "Acrescente um exemplo, uma condição de limite ou um uso.",
        "mistake": "Dar uma definição vaga sem evidência ou limite.",
        "correct": "Bom. A explicação tem uma base verificável.",
        "incorrect": "Volte à menor regra e acrescente uma evidência concreta.",
    },
}

_WHY_NOW_MESSAGES: dict[str, str] = {
    "conversation_gap": "Knowledge gap detected during conversation.",
    "plan_requirement": "Plan stage requires mastering this skill.",
    "resource_knowledge": "Extractable knowledge found in indexed resource.",
    "practice_feedback": "Feedback from recent practice session.",
    "dependency_mastery": "Prerequisite skill not yet mastered.",
    "review_due": "Scheduled review is due for this concept.",
}

_WHY_NOW_MESSAGES_ZH: dict[str, str] = {
    "conversation_gap": "对话中发现了知识缺口。",
    "plan_requirement": "计划阶段需要先掌握这个技能。",
    "resource_knowledge": "已索引的资料里发现了可提取的知识。",
    "practice_feedback": "来自最近练习反馈。",
    "dependency_mastery": "前置技能还没有掌握。",
    "review_due": "这个概念到了复习时间。",
}

_WHY_NOW_MESSAGES_BY_LOCALE: dict[str, dict[str, str]] = {
    "en-US": _WHY_NOW_MESSAGES,
    "zh-CN": _WHY_NOW_MESSAGES_ZH,
    "es-ES": {
        "conversation_gap": "Se detectó una brecha de conocimiento durante la conversación.",
        "plan_requirement": "Esta etapa del plan requiere dominar esta habilidad.",
        "resource_knowledge": "Se encontró conocimiento extraíble en un recurso indexado.",
        "practice_feedback": "Comentarios de una sesión de práctica reciente.",
        "dependency_mastery": "Una habilidad previa aún no está dominada.",
        "review_due": "Este concepto ya tiene pendiente su repaso programado.",
    },
    "fr-FR": {
        "conversation_gap": "Une lacune a été détectée pendant la conversation.",
        "plan_requirement": "Cette étape du plan exige de maîtriser cette compétence.",
        "resource_knowledge": "Des connaissances exploitables ont été trouvées dans une ressource indexée.",
        "practice_feedback": "Retour d'une séance de pratique récente.",
        "dependency_mastery": "Une compétence prérequise n'est pas encore maîtrisée.",
        "review_due": "La révision planifiée de ce concept est arrivée à échéance.",
    },
    "de-DE": {
        "conversation_gap": "Im Gespräch wurde eine Wissenslücke erkannt.",
        "plan_requirement": "Dieser Planschritt erfordert das Beherrschen dieser Fähigkeit.",
        "resource_knowledge": "In einer indexierten Quelle wurden verwertbare Inhalte gefunden.",
        "practice_feedback": "Rückmeldung aus einer kürzlichen Übungseinheit.",
        "dependency_mastery": "Eine vorausgesetzte Fähigkeit ist noch nicht sicher beherrscht.",
        "review_due": "Für dieses Konzept steht die geplante Wiederholung an.",
    },
    "ja-JP": {
        "conversation_gap": "会話の中で知識の抜けが見つかりました。",
        "plan_requirement": "プランのこの段階では、このスキルの習得が必要です。",
        "resource_knowledge": "インデックス済み資料から抽出できる知識が見つかりました。",
        "practice_feedback": "直近の練習セッションからのフィードバックです。",
        "dependency_mastery": "前提となるスキルがまだ習得できていません。",
        "review_due": "この概念の予定復習タイミングになりました。",
    },
    "ko-KR": {
        "conversation_gap": "대화 중에 지식 공백이 발견되었습니다.",
        "plan_requirement": "계획 단계에서 이 기술을 먼저 익혀야 합니다.",
        "resource_knowledge": "색인된 자료에서 추출할 수 있는 지식을 찾았습니다.",
        "practice_feedback": "최근 연습 세션의 피드백에서 이어졌습니다.",
        "dependency_mastery": "선행 기술이 아직 충분히 숙달되지 않았습니다.",
        "review_due": "이 개념의 예정된 복습 시점이 되었습니다.",
    },
    "pt-BR": {
        "conversation_gap": "Uma lacuna de conhecimento foi detectada durante a conversa.",
        "plan_requirement": "Esta etapa do plano exige dominar esta habilidade.",
        "resource_knowledge": "Conhecimento extraível encontrado em um recurso indexado.",
        "practice_feedback": "Feedback de uma sessão de prática recente.",
        "dependency_mastery": "Uma habilidade pré-requisito ainda não foi dominada.",
        "review_due": "A revisão programada deste conceito está no prazo.",
    },
}

_RESOURCE_BLOCKING_FLAGS = {
    "network_disabled",
    "fetch_failed",
    "blocked_source",
    "no_content",
    "source_conflict",
}

_GUIDED_SCENARIO_PACK_REMOTE = "remote_workspace"

_GUIDED_SCENARIO_PACK_DEBUG = "debug_loop"

_GUIDED_SCENARIO_PACK_FUNCTION = "function_guidance"

_GUIDED_SCENARIO_PACK_RESOURCE = "resource_knowledge"

_GUIDED_SCENARIO_PACK_DEPENDENCY = "dependency_mastery"

_GUIDED_SCENARIO_PACK_CATALOG = "guided_training_scenario_packs.json"


def _context_blob(context: CardGenerationContext) -> str:
    return build_subject_blob(
        context.focus_area,
        context.target_skill,
        context.context_hint,
        context.why_now,
    )

_WHY_NOW_MESSAGES_ZH.update(
    {
        "conversation_gap": "对话中发现了知识缺口。",
        "plan_requirement": "计划阶段需要先掌握这个技能。",
        "resource_knowledge": "已索引的资料里发现了可提取的知识。",
        "practice_feedback": "来自最近练习反馈。",
        "dependency_mastery": "前置技能还没有掌握。",
        "review_due": "这个概念到了复习时间。",
    }
)


def _guided_pack_focus(context: CardGenerationContext, fallback: str) -> str:
    return context.focus_area or context.target_skill or fallback


def _guided_pack_skill(context: CardGenerationContext, fallback: str) -> str:
    return context.target_skill or context.focus_area or fallback
