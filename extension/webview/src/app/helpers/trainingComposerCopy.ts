import type { ComposerLanguage } from "../../lib/types";

const trainingFilePracticeCopy: Record<
  ComposerLanguage,
  {
    resultPlaceholder: string;
    blockerPlaceholder: string;
    verifyCurrentFile: string;
    submitTry: string;
    submitBlocker: string;
  }
> = {
  "zh-CN": {
    resultPlaceholder: "写我改了什么",
    blockerPlaceholder: "卡住了的话，写下哪一步过不去。",
    verifyCurrentFile: "验证当前文件",
    submitTry: "提交当前训练动手记录",
    submitBlocker: "提交当前训练 blocker",
  },
  "en-US": {
    resultPlaceholder: "What I changed",
    blockerPlaceholder: "Name the blocker, the failed check, and the smaller slice you need next.",
    verifyCurrentFile: "Verify current file",
    submitTry: "Submit the current training try note",
    submitBlocker: "Submit the current training blocker",
  },
  "es-ES": {
    resultPlaceholder: "Primero logra el resultado más pequeño y registra qué verificaste.",
    blockerPlaceholder: "Indica el blocker, la comprobación que falló y el siguiente paso más pequeño.",
    verifyCurrentFile: "Verificar archivo actual",
    submitTry: "Enviar la nota de práctica actual",
    submitBlocker: "Enviar el blocker actual",
  },
  "fr-FR": {
    resultPlaceholder: "Notez le résultat ou la preuve.",
    blockerPlaceholder: "Indiquez le blocker, la vérification échouée et la plus petite étape suivante.",
    verifyCurrentFile: "Vérifier le fichier actuel",
    submitTry: "Envoyer la note de pratique actuelle",
    submitBlocker: "Envoyer le blocker actuel",
  },
  "de-DE": {
    resultPlaceholder: "Ergebnis oder Nachweis notieren.",
    blockerPlaceholder: "Nenne den Blocker, die fehlgeschlagene Prüfung und den kleineren nächsten Schritt.",
    verifyCurrentFile: "Aktuelle Datei prüfen",
    submitTry: "Aktuelle Übungsnotiz senden",
    submitBlocker: "Aktuellen Blocker senden",
  },
  "ja-JP": {
    resultPlaceholder: "結果または根拠を記録する。",
    blockerPlaceholder: "blocker、失敗した確認、次に戻る小さな手順を書いてください。",
    verifyCurrentFile: "現在のファイルを検証",
    submitTry: "現在の練習メモを送信",
    submitBlocker: "現在の blocker を送信",
  },
  "ko-KR": {
    resultPlaceholder: "결과나 근거를 기록하세요.",
    blockerPlaceholder: "blocker, 실패한 확인, 다음에 시도할 더 작은 단계를 적으세요.",
    verifyCurrentFile: "현재 파일 검증",
    submitTry: "현재 연습 메모 보내기",
    submitBlocker: "현재 blocker 보내기",
  },
  "pt-BR": {
    resultPlaceholder: "Registre o resultado ou a evidência.",
    blockerPlaceholder: "Informe o blocker, a verificação que falhou e o próximo passo menor.",
    verifyCurrentFile: "Verificar arquivo atual",
    submitTry: "Enviar a nota de prática atual",
    submitBlocker: "Enviar o blocker atual",
  },
};

export function trainingFilePracticeText(language: ComposerLanguage) {
  return trainingFilePracticeCopy[language] ?? trainingFilePracticeCopy["en-US"];
}

type TrainingComposerModeCopy = {
  talkPlaceholder: string;
  talkAccessibilityLabel: string;
  choicePlaceholder: string;
  fillPlaceholder: string;
  shortAnswerPlaceholder: string;
  answerAccessibilityLabel: string;
  studyPlaceholder: string;
  studyAccessibilityLabel: string;
  manualResultPlaceholder: string;
  manualBlockerPlaceholder: string;
  verificationPlaceholder: string;
  genericPlaceholder: string;
  genericAccessibilityLabel: string;
};

const trainingComposerModeCopy: Record<ComposerLanguage, TrainingComposerModeCopy> = {
  "zh-CN": {
    talkPlaceholder: "围绕当前训练卡片直接问教练。",
    talkAccessibilityLabel: "就当前训练卡片向教练提问",
    choicePlaceholder: "可以直接选择上面的答案，也可以在这里改成你自己的表达。",
    fillPlaceholder: "写出关键词、概念，或最短的准确表达。",
    shortAnswerPlaceholder: "用一到两句话给出答案。",
    answerAccessibilityLabel: "提交当前训练答案",
    studyPlaceholder: "先读完卡片，再在这里记下一条理解到的规则、例子或卡点。",
    studyAccessibilityLabel: "提交当前训练学习笔记",
    manualResultPlaceholder: "写出你已经拿到的结果、例子或关键步。",
    manualBlockerPlaceholder: "写出卡点、最弱的证据，以及下一步要缩回的更小切片。",
    verificationPlaceholder: "围绕 {item} 记录结果、卡点或一条验证结论。",
    genericPlaceholder: "写我改了什么",
    genericAccessibilityLabel: "提交当前训练记录",
  },
  "en-US": {
    talkPlaceholder: "Ask Coach directly about the current training card.",
    talkAccessibilityLabel: "Ask Coach about the current training card",
    choicePlaceholder: "Choose an option above or rewrite it in your own words.",
    fillPlaceholder: "Write the keyword, concept, or shortest accurate phrase.",
    shortAnswerPlaceholder: "Answer in one or two sentences.",
    answerAccessibilityLabel: "Submit the current training answer",
    studyPlaceholder: "Study the card first, then record one rule, example, or obstacle here.",
    studyAccessibilityLabel: "Submit the current training study note",
    manualResultPlaceholder: "Write the result, example, or key step you now have.",
    manualBlockerPlaceholder: "Name the obstacle, weakest proof, and the smaller step you need next.",
    verificationPlaceholder: "Record the result, obstacle, or verification note for {item}.",
    genericPlaceholder: "What I changed",
    genericAccessibilityLabel: "Submit the current training note",
  },
  "es-ES": {
    talkPlaceholder: "Pregunta directamente al coach sobre la tarjeta de entrenamiento actual.",
    talkAccessibilityLabel: "Preguntar al coach sobre la tarjeta actual",
    choicePlaceholder: "Elige una opción arriba o reescríbela con tus propias palabras.",
    fillPlaceholder: "Escribe la palabra clave, el concepto o la formulación correcta más corta.",
    shortAnswerPlaceholder: "Responde en una o dos frases.",
    answerAccessibilityLabel: "Enviar la respuesta de entrenamiento actual",
    studyPlaceholder: "Primero estudia la tarjeta; luego anota aquí una regla, ejemplo u obstáculo.",
    studyAccessibilityLabel: "Enviar la nota de estudio actual",
    manualResultPlaceholder: "Escribe el resultado, ejemplo o paso clave que ya tienes.",
    manualBlockerPlaceholder: "Indica el obstáculo, la evidencia más débil y el paso más pequeño que necesitas después.",
    verificationPlaceholder: "Registra el resultado, el obstáculo o una nota de verificación para {item}.",
    genericPlaceholder: "Registra el resultado de esta ronda, el obstáculo o una nota de verificación.",
    genericAccessibilityLabel: "Enviar la nota de entrenamiento actual",
  },
  "fr-FR": {
    talkPlaceholder: "Posez directement une question au coach sur la carte d'entraînement actuelle.",
    talkAccessibilityLabel: "Poser une question au coach sur la carte actuelle",
    choicePlaceholder: "Choisissez une option ci-dessus ou reformulez-la avec vos propres mots.",
    fillPlaceholder: "Écrivez le mot-clé, le concept ou la formulation correcte la plus courte.",
    shortAnswerPlaceholder: "Répondez en une ou deux phrases.",
    answerAccessibilityLabel: "Envoyer la réponse d'entraînement actuelle",
    studyPlaceholder: "Étudiez d'abord la carte, puis notez ici une règle, un exemple ou un obstacle.",
    studyAccessibilityLabel: "Envoyer la note d'étude actuelle",
    manualResultPlaceholder: "Écrivez le résultat, l'exemple ou l'étape clé que vous avez maintenant.",
    manualBlockerPlaceholder: "Indiquez l'obstacle, la preuve la plus faible et la plus petite étape à faire ensuite.",
    verificationPlaceholder: "Notez le résultat, l'obstacle ou une note de vérification pour {item}.",
    genericPlaceholder: "Notez le résultat de cette session, l'obstacle ou une note de vérification.",
    genericAccessibilityLabel: "Envoyer la note d'entraînement actuelle",
  },
  "de-DE": {
    talkPlaceholder: "Frage den Coach direkt zur aktuellen Trainingskarte.",
    talkAccessibilityLabel: "Den Coach zur aktuellen Trainingskarte fragen",
    choicePlaceholder: "Wähle oben eine Option oder formuliere sie mit eigenen Worten neu.",
    fillPlaceholder: "Schreibe das Schlüsselwort, Konzept oder die kürzeste korrekte Formulierung.",
    shortAnswerPlaceholder: "Antworte in ein oder zwei Sätzen.",
    answerAccessibilityLabel: "Aktuelle Trainingsantwort senden",
    studyPlaceholder: "Lies zuerst die Karte und notiere hier dann eine Regel, ein Beispiel oder ein Hindernis.",
    studyAccessibilityLabel: "Aktuelle Lernnotiz senden",
    manualResultPlaceholder: "Schreibe das Ergebnis, Beispiel oder den Schlüsselschritt auf, den du jetzt hast.",
    manualBlockerPlaceholder: "Nenne das Hindernis, den schwächsten Beleg und den kleineren nächsten Schritt.",
    verificationPlaceholder: "Halte Ergebnis, Hindernis oder einen Prüfhinweis zu {item} fest.",
    genericPlaceholder: "Halte Ergebnis, Hindernis oder einen Prüfhinweis dieser Runde fest.",
    genericAccessibilityLabel: "Aktuelle Trainingsnotiz senden",
  },
  "ja-JP": {
    talkPlaceholder: "現在のトレーニングカードについて、コーチに直接質問してください。",
    talkAccessibilityLabel: "現在のトレーニングカードについてコーチに質問",
    choicePlaceholder: "上の選択肢を選ぶか、自分の言葉で書き直してください。",
    fillPlaceholder: "キーワード、概念、または最も短い正確な表現を書いてください。",
    shortAnswerPlaceholder: "一文か二文で答えてください。",
    answerAccessibilityLabel: "現在のトレーニングの回答を送信",
    studyPlaceholder: "まずカードを読み、ルール、例、または詰まった点をここに一つ記録してください。",
    studyAccessibilityLabel: "現在のトレーニング学習メモを送信",
    manualResultPlaceholder: "得られた結果、例、または重要な手順を書いてください。",
    manualBlockerPlaceholder: "詰まった点、最も弱い根拠、次に試すより小さな手順を書いてください。",
    verificationPlaceholder: "{item} について、結果、詰まった点、または検証メモを記録してください。",
    genericPlaceholder: "この回の結果、詰まった点、または検証メモを記録してください。",
    genericAccessibilityLabel: "現在のトレーニングメモを送信",
  },
  "ko-KR": {
    talkPlaceholder: "현재 훈련 카드에 대해 코치에게 바로 질문하세요.",
    talkAccessibilityLabel: "현재 훈련 카드에 대해 코치에게 질문",
    choicePlaceholder: "위의 선택지를 고르거나 자신의 말로 다시 작성하세요.",
    fillPlaceholder: "핵심어, 개념 또는 가장 짧고 정확한 표현을 작성하세요.",
    shortAnswerPlaceholder: "한두 문장으로 답하세요.",
    answerAccessibilityLabel: "현재 훈련 답변 보내기",
    studyPlaceholder: "먼저 카드를 읽고 규칙, 예시 또는 막힌 점 하나를 여기에 기록하세요.",
    studyAccessibilityLabel: "현재 훈련 학습 메모 보내기",
    manualResultPlaceholder: "지금 얻은 결과, 예시 또는 핵심 단계를 작성하세요.",
    manualBlockerPlaceholder: "막힌 점, 가장 약한 근거, 다음에 시도할 더 작은 단계를 적으세요.",
    verificationPlaceholder: "{item}에 대한 결과, 막힌 점 또는 검증 메모를 기록하세요.",
    genericPlaceholder: "이번 학습의 결과, 막힌 점 또는 검증 메모를 기록하세요.",
    genericAccessibilityLabel: "현재 훈련 메모 보내기",
  },
  "pt-BR": {
    talkPlaceholder: "Pergunte diretamente ao coach sobre o cartão de treinamento atual.",
    talkAccessibilityLabel: "Perguntar ao coach sobre o cartão atual",
    choicePlaceholder: "Escolha uma opção acima ou reescreva-a com suas próprias palavras.",
    fillPlaceholder: "Escreva a palavra-chave, o conceito ou a formulação correta mais curta.",
    shortAnswerPlaceholder: "Responda em uma ou duas frases.",
    answerAccessibilityLabel: "Enviar a resposta do treinamento atual",
    studyPlaceholder: "Primeiro estude o cartão; depois registre aqui uma regra, exemplo ou obstáculo.",
    studyAccessibilityLabel: "Enviar a nota de estudo atual",
    manualResultPlaceholder: "Escreva o resultado, exemplo ou passo-chave que você já tem.",
    manualBlockerPlaceholder: "Informe o obstáculo, a evidência mais fraca e o menor próximo passo.",
    verificationPlaceholder: "Registre o resultado, o obstáculo ou uma nota de verificação para {item}.",
    genericPlaceholder: "Registre o resultado desta rodada, o obstáculo ou uma nota de verificação.",
    genericAccessibilityLabel: "Enviar a nota de treinamento atual",
  },
};

export function trainingComposerModeText(language: ComposerLanguage): TrainingComposerModeCopy {
  return trainingComposerModeCopy[language] ?? trainingComposerModeCopy["en-US"];
}

type TrainingHandoffComposerCopy = {
  reflectAccessibilityLabel: string;
  reflectPlaceholder: string;
  reflectSubmitAriaLabel: string;
  reflectEmptySubmitAriaLabel: string;
  returnAccessibilityLabel: string;
  returnPlaceholder: string;
  returnSubmitAriaLabel: string;
  returnSummary: string;
  routeLabel: string;
  cardRouteDescription: string;
  coachRouteDescription: string;
};

const trainingHandoffComposerCopy: Record<ComposerLanguage, TrainingHandoffComposerCopy> = {
  "zh-CN": {
    reflectAccessibilityLabel: "记录当前训练复盘",
    reflectPlaceholder: "写下你刚确认的规则，以及下次如何复用它。",
    reflectSubmitAriaLabel: "记录训练复盘",
    reflectEmptySubmitAriaLabel: "写完训练复盘后记录",
    returnAccessibilityLabel: "完成当前训练回流",
    returnPlaceholder: "无需填写内容。核对可信验证结果后，点击完成回流。",
    returnSubmitAriaLabel: "完成训练回流",
    returnSummary: "不会保存输入内容；此操作只完成已验证的回流。",
    routeLabel: "输入去向",
    cardRouteDescription: "继续当前训练卡片",
    coachRouteDescription: "转为对话并保留训练上下文",
  },
  "en-US": {
    reflectAccessibilityLabel: "Record the current training reflection",
    reflectPlaceholder: "State the rule you just confirmed and how you will reuse it.",
    reflectSubmitAriaLabel: "Record training reflection",
    reflectEmptySubmitAriaLabel: "Write a training reflection before recording it",
    returnAccessibilityLabel: "Complete the current training return",
    returnPlaceholder: "No note is needed. Check the trusted verification, then select Complete return.",
    returnSubmitAriaLabel: "Complete training return",
    returnSummary: "No text is saved. This action only completes the verified return.",
    routeLabel: "Input route",
    cardRouteDescription: "Continue the current training card",
    coachRouteDescription: "Switch to conversation while keeping training context",
  },
  "es-ES": {
    reflectAccessibilityLabel: "Registrar la reflexión del entrenamiento actual",
    reflectPlaceholder: "Indica la regla que acabas de confirmar y cómo la reutilizarás.",
    reflectSubmitAriaLabel: "Registrar reflexión de entrenamiento",
    reflectEmptySubmitAriaLabel: "Escribe una reflexión antes de registrarla",
    returnAccessibilityLabel: "Completar el retorno del entrenamiento actual",
    returnPlaceholder: "No hace falta escribir nada. Revisa la verificación confiable y completa el retorno.",
    returnSubmitAriaLabel: "Completar retorno de entrenamiento",
    returnSummary: "No se guarda texto. Esta acción solo completa el retorno verificado.",
    routeLabel: "Destino de entrada",
    cardRouteDescription: "Continuar con la tarjeta de entrenamiento actual",
    coachRouteDescription: "Cambiar a la conversación manteniendo el contexto de entrenamiento",
  },
  "fr-FR": {
    reflectAccessibilityLabel: "Consigner la réflexion de formation actuelle",
    reflectPlaceholder: "Indiquez la règle que vous venez de confirmer et comment vous la réutiliserez.",
    reflectSubmitAriaLabel: "Consigner la réflexion de formation",
    reflectEmptySubmitAriaLabel: "Rédigez une réflexion avant de la consigner",
    returnAccessibilityLabel: "Terminer le retour de formation actuel",
    returnPlaceholder: "Aucune note n'est requise. Vérifiez le résultat fiable, puis terminez le retour.",
    returnSubmitAriaLabel: "Terminer le retour de formation",
    returnSummary: "Aucun texte n'est enregistré. Cette action termine seulement le retour vérifié.",
    routeLabel: "Destination de saisie",
    cardRouteDescription: "Continuer la carte de formation actuelle",
    coachRouteDescription: "Passer à la conversation en gardant le contexte de formation",
  },
  "de-DE": {
    reflectAccessibilityLabel: "Reflexion zum aktuellen Training festhalten",
    reflectPlaceholder: "Nenne die eben bestätigte Regel und wie du sie wiederverwendest.",
    reflectSubmitAriaLabel: "Trainingsreflexion festhalten",
    reflectEmptySubmitAriaLabel: "Schreibe eine Trainingsreflexion, bevor du sie festhältst",
    returnAccessibilityLabel: "Aktuelle Trainingsrückgabe abschließen",
    returnPlaceholder: "Keine Notiz erforderlich. Prüfe das vertrauenswürdige Ergebnis und schließe dann die Rückgabe ab.",
    returnSubmitAriaLabel: "Trainingsrückgabe abschließen",
    returnSummary: "Kein Text wird gespeichert. Diese Aktion schließt nur die verifizierte Rückgabe ab.",
    routeLabel: "Eingabeziel",
    cardRouteDescription: "Mit der aktuellen Trainingskarte fortfahren",
    coachRouteDescription: "Zur Unterhaltung wechseln und den Trainingskontext behalten",
  },
  "ja-JP": {
    reflectAccessibilityLabel: "現在のトレーニングの振り返りを記録",
    reflectPlaceholder: "今確認したルールと、次にどう再利用するかを書いてください。",
    reflectSubmitAriaLabel: "トレーニングの振り返りを記録",
    reflectEmptySubmitAriaLabel: "振り返りを書いてから記録してください",
    returnAccessibilityLabel: "現在のトレーニングの回帰を完了",
    returnPlaceholder: "入力は不要です。信頼できる検証結果を確認してから、回帰を完了してください。",
    returnSubmitAriaLabel: "トレーニングの回帰を完了",
    returnSummary: "入力内容は保存されません。この操作は検証済みの回帰のみを完了します。",
    routeLabel: "入力先",
    cardRouteDescription: "現在のトレーニングカードを続ける",
    coachRouteDescription: "トレーニングの文脈を保って会話に切り替える",
  },
  "ko-KR": {
    reflectAccessibilityLabel: "현재 훈련 회고 기록",
    reflectPlaceholder: "방금 확인한 규칙과 다음에 어떻게 재사용할지 적어 주세요.",
    reflectSubmitAriaLabel: "훈련 회고 기록",
    reflectEmptySubmitAriaLabel: "회고를 작성한 뒤 기록하세요",
    returnAccessibilityLabel: "현재 훈련 회귀 완료",
    returnPlaceholder: "입력할 내용이 없습니다. 신뢰할 수 있는 검증 결과를 확인한 뒤 회귀를 완료하세요.",
    returnSubmitAriaLabel: "훈련 회귀 완료",
    returnSummary: "입력 내용은 저장되지 않습니다. 이 작업은 검증된 회귀만 완료합니다.",
    routeLabel: "입력 경로",
    cardRouteDescription: "현재 훈련 카드를 계속 진행",
    coachRouteDescription: "훈련 맥락을 유지한 채 대화로 전환",
  },
  "pt-BR": {
    reflectAccessibilityLabel: "Registrar a reflexão do treinamento atual",
    reflectPlaceholder: "Registre a regra que você acabou de confirmar e como vai reutilizá-la.",
    reflectSubmitAriaLabel: "Registrar reflexão de treinamento",
    reflectEmptySubmitAriaLabel: "Escreva uma reflexão antes de registrá-la",
    returnAccessibilityLabel: "Concluir o retorno do treinamento atual",
    returnPlaceholder: "Não é necessário escrever nada. Confira a verificação confiável e conclua o retorno.",
    returnSubmitAriaLabel: "Concluir retorno do treinamento",
    returnSummary: "Nenhum texto é salvo. Esta ação apenas conclui o retorno verificado.",
    routeLabel: "Destino da entrada",
    cardRouteDescription: "Continuar o cartão de treinamento atual",
    coachRouteDescription: "Mudar para a conversa mantendo o contexto de treinamento",
  },
};

export function trainingHandoffComposerText(language: ComposerLanguage): TrainingHandoffComposerCopy {
  return trainingHandoffComposerCopy[language] ?? trainingHandoffComposerCopy["en-US"];
}
