import type { ComposerLanguage } from "./types";

// Re-export ComposerLanguage with domain-specific aliases for type safety
type TrainingCardCopyLanguage = ComposerLanguage;
type NarrowSidebarCopyLanguage = ComposerLanguage;

type TrainingCardCopyOptions = {
  maxLength?: number;
  maxItems?: number;
};

/**
 * Known coach phrases, one record per phrase with all eight locales. The
 * Chinese source string and the English source string stay the two matching
 * keys: `zh-CN` text is replaced with the active language and vice versa, so
 * a card written in either language renders in the learner's language.
 */
type CopyTranslation = Record<ComposerLanguage, string>;

const COPY_TRANSLATIONS: CopyTranslation[] = [
  {
    "zh-CN": "改登录失败的提示",
    "en-US": "Fix the login error message",
    "es-ES": "Corrige el mensaje de error al iniciar sesión",
    "fr-FR": "Corrige le message d'erreur de connexion",
    "de-DE": "Behebe die Fehlermeldung bei der Anmeldung",
    "ja-JP": "ログイン失敗のエラーメッセージを直してください",
    "ko-KR": "로그인 실패 메시지를 수정하세요",
    "pt-BR": "Corrija a mensagem de erro do login",
  },
  {
    "zh-CN": "改当前文件里这段错误处理",
    "en-US": "Fix the login error message",
    "es-ES": "Corrige este manejo de errores en el archivo actual",
    "fr-FR": "Corrige cette gestion d'erreur dans le fichier actuel",
    "de-DE": "Behebe diese Fehlerbehandlung in der aktuellen Datei",
    "ja-JP": "現在のファイルのエラー処理を直してください",
    "ko-KR": "현재 파일의 오류 처리를 수정하세요",
    "pt-BR": "Corrija este tratamento de erro no arquivo atual",
  },
  {
    "zh-CN": "打开当前文件，把错误提示改成和真实返回一致。",
    "en-US": "Open the current file and make the message match the status code.",
    "es-ES": "Abre el archivo actual y haz que el mensaje coincida con el status code real.",
    "fr-FR": "Ouvrez le fichier actuel et alignez le message sur le status code réel.",
    "de-DE": "Öffne die aktuelle Datei und passe die Meldung an den echten Statuscode an.",
    "ja-JP": "現在のファイルを開いて、エラーメッセージを実際の status code と一致させてください。",
    "ko-KR": "현재 파일을 열고 메시지가 실제 status code와 맞도록 수정하세요.",
    "pt-BR": "Abra o arquivo atual e faça a mensagem corresponder ao status code real.",
  },
  {
    "zh-CN": "用错误账号登录一次，提示要和返回码对上。",
    "en-US": "Sign in with a wrong account and see if the message matches.",
    "es-ES": "Inicia sesión con una cuenta incorrecta y comprueba si el mensaje coincide.",
    "fr-FR": "Connectez-vous avec un mauvais compte et vérifiez si le message correspond.",
    "de-DE": "Melde dich mit einem falschen Konto an und prüfe, ob die Meldung passt.",
    "ja-JP": "誤ったアカウントで一度ログインして、メッセージが一致するか確認してください。",
    "ko-KR": "잘못된 계정으로 한 번 로그인해 메시지가 맞는지 확인하세요.",
    "pt-BR": "Faça login com uma conta errada e veja se a mensagem corresponde.",
  },
  {
    "zh-CN": "错误提示已经对上真实返回码。",
    "en-US": "The message already matches the status code.",
    "es-ES": "El mensaje ya coincide con el status code real.",
    "fr-FR": "Le message correspond déjà au status code réel.",
    "de-DE": "Die Meldung passt bereits zum echten Statuscode.",
    "ja-JP": "メッセージはすでに実際の status code と一致しています。",
    "ko-KR": "메시지가 이미 실제 status code와 일치합니다.",
    "pt-BR": "A mensagem já corresponde ao status code real.",
  },
  {
    "zh-CN": "打开当前文件，让提示跟返回码一致。",
    "en-US": "Open the current file and make the message match the status code.",
    "es-ES": "Abre el archivo actual y haz que el mensaje coincida con el status code.",
    "fr-FR": "Ouvrez le fichier actuel et alignez le message sur le status code.",
    "de-DE": "Öffne die aktuelle Datei und passe die Meldung an den Statuscode an.",
    "ja-JP": "現在のファイルを開いて、メッセージを status code と一致させてください。",
    "ko-KR": "현재 파일을 열고 메시지를 status code와 일치시키세요.",
    "pt-BR": "Abra o arquivo atual e faça a mensagem corresponder ao status code.",
  },
  {
    "zh-CN": "打开当前文件，让提示跟返回码一致。",
    "en-US": "Open the current file and make the message match the status code.",
    "es-ES": "Abre el archivo actual y haz que el mensaje coincida con el status code.",
    "fr-FR": "Ouvrez le fichier actuel et alignez le message sur le status code.",
    "de-DE": "Öffne die aktuelle Datei und passe die Meldung an den Statuscode an.",
    "ja-JP": "現在のファイルを開いて、メッセージを status code と一致させてください。",
    "ko-KR": "현재 파일을 열고 메시지를 status code와 일치시키세요.",
    "pt-BR": "Abra o arquivo atual e faça a mensagem corresponder ao status code.",
  },
  {
    "zh-CN": "实现一个 response_model 路由切片",
    "en-US": "Implement one response_model route slice",
    "es-ES": "Implementa una porción de route con response_model",
    "fr-FR": "Implémente un morceau de route avec response_model",
    "de-DE": "Implementiere einen route-Ausschnitt mit response_model",
    "ja-JP": "response_model を使うルートスライスを実装してください",
    "ko-KR": "response_model을 쓰는 route 조각을 구현하세요",
    "pt-BR": "Implemente uma fatia de route com response_model",
  },
  {
    "zh-CN": "目标模型已返回，聚焦测试通过。",
    "en-US": "The route returns the target model and the focused test passes.",
    "es-ES": "La route devuelve el modelo objetivo y la prueba enfocada pasa.",
    "fr-FR": "La route renvoie le modèle attendu et le test ciblé passe.",
    "de-DE": "Die route liefert das Zielmodell und der fokussierte Test besteht.",
    "ja-JP": "ルートは目標モデルを返し、絞り込みテストも成功しています。",
    "ko-KR": "route가 목표 모델을 반환했고 집중 테스트도 통과했습니다.",
    "pt-BR": "A route retorna o modelo alvo e o teste focado passa.",
  },
  {
    "zh-CN": "目标模型已返回，聚焦测试通过。",
    "en-US": "Route returns the expected model and the focused test passes.",
    "es-ES": "La route devuelve el modelo esperado y la prueba enfocada pasa.",
    "fr-FR": "La route renvoie le modèle attendu et le test ciblé passe.",
    "de-DE": "Die route liefert das erwartete Modell und der fokussierte Test besteht.",
    "ja-JP": "ルートは期待したモデルを返し、絞り込みテストも成功しています。",
    "ko-KR": "route가 기대한 모델을 반환했고 집중 테스트도 통과했습니다.",
    "pt-BR": "A route retorna o modelo esperado e o teste focado passa.",
  },
  {
    "zh-CN": "同一套响应契约检查，现在能在另一条受控只读路由里复现。",
    "en-US": "The same response-contract check now repeats in another governed read-only route.",
    "es-ES": "La misma comprobación del contrato de response ahora se repite en otra route de solo lectura, controlada.",
    "fr-FR": "Le même contrôle du contrat de response se répète maintenant dans une autre route en lecture seule gouvernée.",
    "de-DE": "Dieselbe Prüfung des response-Vertrags läuft jetzt in einer anderen gesteuerten route mit Nur-Lese-Zugriff.",
    "ja-JP": "同じ response 契約のチェックが、別の管理された読み取り専用 route で再現できるようになりました。",
    "ko-KR": "같은 response 계약 검사가, 다른 관리되는 읽기 전용 route에서 다시 재현됩니다.",
    "pt-BR": "A mesma verificação do contrato de response agora se repete em outra route somente leitura, controlada.",
  },
  {
    "zh-CN": "聚焦测试输出",
    "en-US": "Focused test output",
    "es-ES": "Salida de la prueba enfocada",
    "fr-FR": "Sortie du test ciblé",
    "de-DE": "Ausgabe des fokussierten Tests",
    "ja-JP": "絞り込みテストの出力",
    "ko-KR": "집중 테스트 출력",
    "pt-BR": "Saída do teste focado",
  },
  {
    "zh-CN": "响应载荷",
    "en-US": "Response payload",
    "es-ES": "Carga útil de la response",
    "fr-FR": "Charge utile de la response",
    "de-DE": "response-Nutzdaten",
    "ja-JP": "response のペイロード",
    "ko-KR": "response 페이로드",
    "pt-BR": "Payload da response",
  },
  {
    "zh-CN": "你亲手改动过的路由切片",
    "en-US": "One route slice you changed yourself",
    "es-ES": "Una porción de route que cambiaste tú mismo",
    "fr-FR": "Un morceau de route que vous avez modifié vous-même",
    "de-DE": "Ein route-Ausschnitt, den du selbst geändert hast",
    "ja-JP": "自分で変更したルートのスライス",
    "ko-KR": "직접 고친 route 조각",
    "pt-BR": "Uma fatia de route que você mesmo alterou",
  },
  {
    "zh-CN": "运行聚焦测试",
    "en-US": "Run the focused test",
    "es-ES": "Ejecuta la prueba enfocada",
    "fr-FR": "Lancez le test ciblé",
    "de-DE": "Führe den fokussierten Test aus",
    "ja-JP": "絞り込みテストを実行する",
    "ko-KR": "집중 테스트 실행",
    "pt-BR": "Execute o teste focado",
  },
  {
    "zh-CN": "确认返回字段符合 response_model",
    "en-US": "Confirm the returned fields match response_model",
    "es-ES": "Confirma que los campos devueltos coinciden con response_model",
    "fr-FR": "Confirmez que les champs renvoyés correspondent à response_model",
    "de-DE": "Bestätige, dass die zurückgegebenen Felder zu response_model passen",
    "ja-JP": "返されたフィールドが response_model に一致することを確認してください",
    "ko-KR": "반환된 필드가 response_model과 일치하는지 확인하세요",
    "pt-BR": "Confirme que os campos retornados correspondem a response_model",
  },
  {
    "zh-CN": "不要在这张卡里顺手扩更多业务逻辑",
    "en-US": "Do not widen extra business logic in this card",
    "es-ES": "No amplíes lógica de negocio extra en esta tarjeta",
    "fr-FR": "N'ajoute pas de logique métier supplémentaire dans cette carte",
    "de-DE": "Erweitere diese Karte nicht um zusätzliche Geschäftslogik",
    "ja-JP": "このカードで業務ロジックを広げすぎないでください",
    "ko-KR": "이 카드에서 업무 로직을 더 늘리지 마세요",
    "pt-BR": "Não amplie a lógica de negócio extra neste cartão",
  },
  {
    "zh-CN": "带回聚焦测试输出、响应载荷，以及一个仍未解决的问题。",
    "en-US": "Bring back the focused test output, the response payload, and one open question.",
    "es-ES": "Trae la salida de la prueba enfocada, la carga útil de la response y una pregunta abierta.",
    "fr-FR": "Rapportez la sortie du test ciblé, la charge utile de la response et une question ouverte.",
    "de-DE": "Bringe die Ausgabe des fokussierten Tests, die response-Nutzdaten und eine offene Frage zurück.",
    "ja-JP": "絞り込みテストの出力、response のペイロード、そして未解決の疑問を一つ持ち帰ってください。",
    "ko-KR": "집중 테스트 출력, response 페이로드, 그리고 아직 풀리지 않은 질문 하나를 가져오세요.",
    "pt-BR": "Traga a saída do teste focado, o payload da response e uma questão em aberto.",
  },
  {
    "zh-CN": "聚焦测试输出、响应载荷，以及你实际改动的路由文件",
    "en-US": "The focused test output, the response payload, and the route file you changed",
    "es-ES": "La salida de la prueba enfocada, la carga útil de la response y el archivo de route que cambiaste",
    "fr-FR": "La sortie du test ciblé, la charge utile de la response et le fichier de route que vous avez modifié",
    "de-DE": "Die Ausgabe des fokussierten Tests, die response-Nutzdaten und die route-Datei, die du geändert hast",
    "ja-JP": "絞り込みテストの出力、response のペイロード、そして実際に変更した route ファイル",
    "ko-KR": "집중 테스트 출력, response 페이로드, 그리고 실제로 변경한 route 파일",
    "pt-BR": "A saída do teste focado, o payload da response e o arquivo de route que você alterou",
  },
  {
    "zh-CN": "把这次结果记成计划证据，再决定是否补一张 response_model 闪记卡。",
    "en-US": "Log this result as plan evidence, then decide whether response_model needs one flash card.",
    "es-ES": "Registra este resultado como evidencia del plan y decide si response_model necesita una tarjeta flash.",
    "fr-FR": "Consigne ce résultat comme preuve du plan, puis décidez si response_model a besoin d'une carte flash.",
    "de-DE": "Ertrage dieses Ergebnis als Planbeleg und entscheide dann, ob response_model eine Lernkarte braucht.",
    "ja-JP": "この結果を計画の証拠として記録してから、response_model にフラッシュカードが必要か決めます。",
    "ko-KR": "이 결과를 계획 증거로 기록한 뒤, response_model에 플래시 카드가 필요한지 결정하세요.",
    "pt-BR": "Registre este resultado como evidência do plano e depois decida se response_model precisa de um cartão flash.",
  },
  {
    "zh-CN": "如果测试没过，先把失败输出带回教练，不要继续盲改。",
    "en-US": "If the test still fails, bring the failing output back to coach before changing more code.",
    "es-ES": "Si la prueba sigue fallando, lleva la salida del fallo al Coach antes de cambiar más código.",
    "fr-FR": "Si le test échoue encore, rapportez la sortie de l'échec au coach avant de modifier davantage de code.",
    "de-DE": "Wenn der Test weiter fehlschlägt, bringe die Fehlerausgabe zum Coach zurück, bevor du mehr Code änderst.",
    "ja-JP": "テストがまだ失敗しているなら、コードを変える前に失敗出力をコーチに持ち帰ってください。",
    "ko-KR": "테스트가 아직 실패하면, 코드를 더 바꾸기 전에 실패 출력을 코치에게 가져오세요.",
    "pt-BR": "Se o teste ainda falhar, leve a saída da falha ao coach antes de mudar mais código.",
  },
  {
    "zh-CN": "先完成最小 route 契约切片，再把结果回带给教练判定下一跳。",
    "en-US": "Finish the smallest route-contract slice first, then bring it back so the coach can choose the next hop.",
    "es-ES": "Termina primero la porción de contrato de route más pequeña y devuélvela para que el Coach elija el siguiente paso.",
    "fr-FR": "Terminez d'abord le plus petit morceau de contrat de route, puis rapportez-le pour que le coach choisisse la suite.",
    "de-DE": "Erstelle zuerst den kleinsten route-Vertragsausschnitt und bringe ihn zurück, damit der Coach den nächsten Schritt wählt.",
    "ja-JP": "まず最小の route 契約スライスを終えてから持ち帰り、コーチが次の手筋を決められるようにします。",
    "ko-KR": "먼저 가장 작은 route 계약 조각을 끝내고 가져와서 코치가 다음 단계를 정하게 하세요.",
    "pt-BR": "Termine primeiro a menor fatia de contrato de route e traga de volta para o coach escolher o próximo passo.",
  },
  {
    "zh-CN": "这条 route 仍然失败，因为 response model 的结构不对。",
    "en-US": "The route still fails because the response model shape is wrong.",
    "es-ES": "La route sigue fallando porque la forma del response model es incorrecta.",
    "fr-FR": "La route échoue toujours parce que la forme du response model est incorrecte.",
    "de-DE": "Die route schlägt weiterhin fehl, weil die Struktur des response model nicht stimmt.",
    "ja-JP": "response model の形が違っているため、この route はまだ失敗しています。",
    "ko-KR": "response model의 형태가 틀려서 이 route는 여전히 실패합니다.",
    "pt-BR": "A route ainda falha porque o formato do response model está errado.",
  },
  {
    "zh-CN": "当前进度已经压到单文件 route 切片。",
    "en-US": "The route body is already narrowed to one file.",
    "es-ES": "El cuerpo de la route ya está reducido a un solo archivo.",
    "fr-FR": "Le corps de la route est déjà réduit à un seul fichier.",
    "de-DE": "Der route-Umfang ist bereits auf eine Datei verkleinert.",
    "ja-JP": "route の対象はすでに 1 つのファイルに絞られています。",
    "ko-KR": "route 범위는 이미 파일 하나로 좁혀졌습니다.",
    "pt-BR": "O corpo da route já foi reduzido a um único arquivo.",
  },
  {
    "zh-CN": "完成前几轮教练回合后，这里会出现稳定的复习节奏。",
    "en-US": "A stable review rhythm will appear after the first few coaching turns.",
    "es-ES": "Tras las primeras rondas de Coach aparecerá un ritmo de repaso estable.",
    "fr-FR": "Un rythme de révision stable apparaîtra après les premiers tours de coach.",
    "de-DE": "Nach den ersten Coaching-Runden entsteht ein stabiler Wiederholungsrhythmus.",
    "ja-JP": "最初の数回のコーチ往復の後、ここには安定した復習のリズムができます。",
    "ko-KR": "앞선 몇 번의 코치 대화 이후 여기에 안정적인 복습 리듬이 생깁니다.",
    "pt-BR": "Depois das primeiras rodadas de coach, um ritmo de revisão estável aparece aqui.",
  },
  {
    "zh-CN": "还没有形成复习节奏。",
    "en-US": "No review schedule yet.",
    "es-ES": "Todavía no hay ritmo de repaso.",
    "fr-FR": "Aucun rythme de révision pour l'instant.",
    "de-DE": "Noch kein Wiederholungsrhythmus.",
    "ja-JP": "まだ復習のリズムはありません。",
    "ko-KR": "아직 복습 리듬이 없습니다.",
    "pt-BR": "Ainda sem ritmo de revisão.",
  },
  {
    "zh-CN": "先把安装和启动链路跑通。",
    "en-US": "Finish the setup first.",
    "es-ES": "Termina primero la instalación.",
    "fr-FR": "Terminez d'abord l'installation.",
    "de-DE": "Schließe zuerst die Einrichtung ab.",
    "ja-JP": "まずセットアップを完了してください。",
    "ko-KR": "먼저 설치를 완료하세요.",
    "pt-BR": "Termine primeiro a instalação.",
  },
  {
    "zh-CN": "先从更小的规格切片开始。",
    "en-US": "Start with a smaller spec.",
    "es-ES": "Empieza con una especificación más pequeña.",
    "fr-FR": "Commencez par une spécification plus petite.",
    "de-DE": "Beginne mit einer kleineren Spezifikation.",
    "ja-JP": "より小さい仕様から始めましょう。",
    "ko-KR": "더 작은 명세부터 시작하세요.",
    "pt-BR": "Comece com uma especificação menor.",
  },
  {
    "zh-CN": "保持当前可见界面收敛。",
    "en-US": "Keep the visible surface narrow.",
    "es-ES": "Mantén estrecha la superficie visible.",
    "fr-FR": "Gardez la surface visible étroite.",
    "de-DE": "Halte die sichtbare Oberfläche schmal.",
    "ja-JP": "見えている面の範囲を狭く保ちましょう。",
    "ko-KR": "보이는 화면 범위를 좁게 유지하세요.",
    "pt-BR": "Mantenha estreita a superfície visível.",
  },
  {
    "zh-CN": "让复杂度留在后端。",
    "en-US": "Let the backend hold the complexity.",
    "es-ES": "Deja que la complejidad se quede en el backend.",
    "fr-FR": "Laissez la complexité dans le backend.",
    "de-DE": "Lass die Komplexität im Backend.",
    "ja-JP": "複雑さはバックエンドに置いておきましょう。",
    "ko-KR": "복잡도는 백엔드에 남겨 두세요.",
    "pt-BR": "Deixe a complexidade no backend.",
  },
];

function compact(value?: string): string | undefined {
  const normalized = value?.replace(/\s+/g, " ").trim();
  return normalized ? normalized : undefined;
}

function translateKnownCopy(language: TrainingCardCopyLanguage, value: string): string {
  let translated = value;
  for (const pair of COPY_TRANSLATIONS) {
    if (language === "zh-CN" && translated.includes(pair["en-US"])) {
      translated = translated.split(pair["en-US"]).join(pair["zh-CN"]);
    }
    if (language === "en-US" && translated.includes(pair["zh-CN"])) {
      translated = translated.split(pair["zh-CN"]).join(pair["en-US"]);
    }
    if (language !== "zh-CN" && language !== "en-US") {
      // The card may arrive in the Chinese or the English source wording; both
      // map onto the learner's language.
      for (const source of [pair["zh-CN"], pair["en-US"]]) {
        if (translated.includes(source)) {
          translated = translated.split(source).join(pair[language]);
        }
      }
    }
  }
  return translated;
}

export function normalizeNarrowSidebarCopy(
  language: NarrowSidebarCopyLanguage,
  value?: string,
): string | undefined {
  const normalized = compact(value);
  if (!normalized) {
    return undefined;
  }
  return translateKnownCopy(language, normalized);
}

function truncateAtBoundary(value: string, limit: number): string {
  if (value.length <= limit) {
    return value;
  }

  const boundaryChars = ["。", "！", "？", ".", "!", "?", "；", ";", "：", ":", "，", ",", "、", " "];
  let boundary = -1;
  for (const char of boundaryChars) {
    const index = value.lastIndexOf(char, limit);
    if (index > boundary) {
      boundary = index;
    }
  }

  if (boundary >= Math.floor(limit * 0.55)) {
    return value.slice(0, Math.min(boundary + 1, limit)).trim();
  }

  return `${value.slice(0, Math.max(0, limit - 3)).trimEnd()}...`;
}

function preferredLead(value: string, language: TrainingCardCopyLanguage): string {
  const patterns =
    language === "zh-CN"
      ? [/，同时/u, /，再/u, /，并且/u, /，并/u, /；/u, /。/u]
      : [/, then /iu, /, and /iu, /; /u, /\. /u];

  for (const pattern of patterns) {
    const parts = value.split(pattern);
    const first = compact(parts[0]);
    if (first && first.length >= 18) {
      return first;
    }
  }

  return value;
}

export function compactTrainingCardText(
  language: TrainingCardCopyLanguage,
  value?: string,
  options?: TrainingCardCopyOptions,
): string | undefined {
  return compactNarrowSidebarText(language, value, {
    maxLength: options?.maxLength ?? 88,
  });
}

export function compactNarrowSidebarText(
  language: NarrowSidebarCopyLanguage,
  value?: string,
  options?: TrainingCardCopyOptions,
): string | undefined {
  const localized = normalizeNarrowSidebarCopy(language, value);
  if (!localized) {
    return undefined;
  }
  const maxLength = options?.maxLength ?? 88;
  return truncateAtBoundary(localized, maxLength);
}

export function summarizeNarrowSidebarLead(
  language: NarrowSidebarCopyLanguage,
  value?: string,
  options?: TrainingCardCopyOptions,
): string | undefined {
  const localized = normalizeNarrowSidebarCopy(language, value);
  if (!localized) {
    return undefined;
  }
  const focused = preferredLead(localized, language);
  const maxLength = options?.maxLength ?? 96;
  return truncateAtBoundary(focused, maxLength);
}

export function compactNarrowSidebarList(
  language: NarrowSidebarCopyLanguage,
  values: readonly string[] | undefined,
  options?: TrainingCardCopyOptions,
): string[] {
  const maxItems = options?.maxItems ?? 3;
  const seen = new Set<string>();
  const items: string[] = [];

  for (const value of values ?? []) {
    const item = compactTrainingCardText(language, value, { maxLength: options?.maxLength ?? 72 });
    if (!item || seen.has(item)) {
      continue;
    }
    seen.add(item);
    items.push(item);
    if (items.length >= maxItems) {
      break;
    }
  }

  return items;
}
