import type { ComposerLanguage } from '../../../shared/src/types';

/**
 * Host-side copy for the provider and memory command surfaces.
 *
 * The host posts operation/status messages before the webview can localize
 * them, so these strings ship localized per the request language (payload →
 * workspace setting → VS Code UI locale → en-US). The product name `Trainer`
 * stays untranslated; the terminology for 连接 / 模型 / API 密钥 / 工作区 /
 * 记忆 / 教练 follows the wording already shipped in `HOST_COMMAND_COPY` and
 * `PROVIDER_HOST_COPY`.
 *
 * Keys are stable identifiers; the `en-US` entry is the source of truth and
 * must stay byte-identical to the string it replaced.
 */
export const PROVIDER_MEMORY_HOST_COPY = {
  // ---- Provider configuration ------------------------------------------------
  providerConfigCancelled: {
    "zh-CN": "已取消连接配置。",
    "en-US": "Provider configuration cancelled.",
    "es-ES": "Se canceló la configuración de la conexión.",
    "fr-FR": "Configuration de la connexion annulée.",
    "de-DE": "Verbindungskonfiguration abgebrochen.",
    "ja-JP": "接続の設定をキャンセルしました。",
    "ko-KR": "연결 설정을 취소했습니다.",
    "pt-BR": "Configuração da conexão cancelada.",
  },
  providerNameTitle: {
    "zh-CN": "连接名称",
    "en-US": "Provider name",
    "es-ES": "Nombre de la conexión",
    "fr-FR": "Nom de la connexion",
    "de-DE": "Name der Verbindung",
    "ja-JP": "接続名",
    "ko-KR": "연결 이름",
    "pt-BR": "Nome da conexão",
  },
  baseUrlTitle: {
    "zh-CN": "服务地址",
    "en-US": "Base URL",
    "es-ES": "URL base",
    "fr-FR": "URL de base",
    "de-DE": "Basis-URL",
    "ja-JP": "サービスアドレス",
    "ko-KR": "서비스 주소",
    "pt-BR": "URL base",
  },
  chatModelTitle: {
    "zh-CN": "聊天模型",
    "en-US": "Chat model",
    "es-ES": "Modelo de chat",
    "fr-FR": "Modèle de chat",
    "de-DE": "Chat-Modell",
    "ja-JP": "チャットモデル",
    "ko-KR": "채팅 모델",
    "pt-BR": "Modelo de chat",
  },
  apiKeyPromptTitle: {
    "zh-CN": "API 密钥（留空以保留当前密钥或不存放）",
    "en-US": "API key (leave blank to keep current or store none)",
    "es-ES": "Clave API (déjalo vacío para mantener la actual o no guardar ninguna)",
    "fr-FR": "Clé API (laissez vide pour conserver l’actuelle ou n’en stocker aucune)",
    "de-DE": "API-Schlüssel (leer lassen, um den vorhandenen zu behalten oder keinen zu speichern)",
    "ja-JP": "API キー（空欄のままにすると現在のキーを維持するか保存しません）",
    "ko-KR": "API 키(비워 두면 현재 키를 유지하거나 저장하지 않습니다)",
    "pt-BR": "Chave de API (deixe vazio para manter a atual ou não armazenar nenhuma)",
  },
  pasteProviderApiKeyPrompt: {
    "zh-CN": "粘贴连接 API 密钥",
    "en-US": "Paste provider API key",
    "es-ES": "Pegar la clave API de la conexión",
    "fr-FR": "Coller la clé API de la connexion",
    "de-DE": "API-Schlüssel der Verbindung einfügen",
    "ja-JP": "接続の API キーを貼り付け",
    "ko-KR": "연결 API 키 붙여넣기",
    "pt-BR": "Colar a chave de API da conexão",
  },
  modelRequired: {
    "zh-CN": "需要选择模型。请从已知模型列表中选择一个，或直接填写模型 ID。",
    "en-US": "Model is required. Pick one from the known model list or type the model ID.",
    "es-ES": "Se requiere un modelo. Elige uno de la lista de modelos conocidos o escribe su ID.",
    "fr-FR": "Un modèle est requis. Choisissez-en un dans la liste des modèles connus ou saisissez son ID.",
    "de-DE": "Ein Modell ist erforderlich. Wählen Sie eines aus der bekannten Modellliste oder geben Sie die Modell-ID ein.",
    "ja-JP": "モデルが必要です。既知のモデル一覧から選ぶか、モデル ID を入力してください。",
    "ko-KR": "모델이 필요합니다. 알려진 모델 목록에서 선택하거나 모델 ID를 입력하세요.",
    "pt-BR": "É necessário um modelo. Escolha um na lista de modelos conhecidos ou digite o ID do modelo.",
  },
  providerConfigSavedToast: {
    "zh-CN": "Trainer 已保存连接配置。",
    "en-US": "Trainer provider configuration saved.",
    "es-ES": "Trainer guardó la configuración de la conexión.",
    "fr-FR": "Trainer a enregistré la configuration de la connexion.",
    "de-DE": "Trainer hat die Verbindungskonfiguration gespeichert.",
    "ja-JP": "Trainer が接続の設定を保存しました。",
    "ko-KR": "Trainer가 연결 설정을 저장했습니다.",
    "pt-BR": "O Trainer salvou a configuração da conexão.",
  },
  providerConfigSaved: {
    "zh-CN": "连接配置已保存。",
    "en-US": "Provider configuration saved.",
    "es-ES": "Configuración de la conexión guardada.",
    "fr-FR": "Configuration de la connexion enregistrée.",
    "de-DE": "Verbindungskonfiguration gespeichert.",
    "ja-JP": "接続の設定を保存しました。",
    "ko-KR": "연결 설정을 저장했습니다.",
    "pt-BR": "Configuração da conexão salva.",
  },
  clearProviderConfirm: {
    "zh-CN": "要清除 {name} 的连接配置吗？",
    "en-US": "Clear provider configuration for {name}?",
    "es-ES": "¿Borrar la configuración de la conexión de {name}?",
    "fr-FR": "Effacer la configuration de la connexion de {name} ?",
    "de-DE": "Verbindungskonfiguration für {name} löschen?",
    "ja-JP": "{name} の接続設定を削除しますか？",
    "ko-KR": "{name}의 연결 설정을 삭제할까요?",
    "pt-BR": "Limpar a configuração da conexão de {name}?",
  },
  clearProviderConfirmButton: {
    "zh-CN": "清除",
    "en-US": "Clear",
    "es-ES": "Borrar",
    "fr-FR": "Effacer",
    "de-DE": "Löschen",
    "ja-JP": "削除",
    "ko-KR": "삭제",
    "pt-BR": "Limpar",
  },
  providerCapabilitiesTitle: {
    "zh-CN": "连接能力",
    "en-US": "Provider capabilities",
    "es-ES": "Capacidades de la conexión",
    "fr-FR": "Capacités de la connexion",
    "de-DE": "Verbindungsfunktionen",
    "ja-JP": "接続の機能",
    "ko-KR": "연결 기능",
    "pt-BR": "Recursos da conexão",
  },

  // ---- Provider testing ------------------------------------------------------
  protocolRequiredBeforeTest: {
    "zh-CN": "测试前请先选择聊天协议。网关类型只是连接方式，不是协议；未知网关不会默认按 OpenAI 兼容处理。",
    "en-US":
      "Select a chat protocol before testing. A gateway connection type is not a protocol, and unknown gateways are not assumed OpenAI-compatible.",
    "es-ES":
      "Elige un protocolo de chat antes de probar. Un tipo de conexión de gateway no es un protocolo, y los gateways desconocidos no se asumen compatibles con OpenAI.",
    "fr-FR":
      "Choisissez un protocole de chat avant de tester. Un type de connexion passerelle n’est pas un protocole, et les passerelles inconnues ne sont pas supposées compatibles OpenAI.",
    "de-DE":
      "Wählen Sie vor dem Testen ein Chat-Protokoll. Ein Gateway-Verbindungstyp ist kein Protokoll, und unbekannte Gateways werden nicht als OpenAI-kompatibel angenommen.",
    "ja-JP":
      "テストする前にチャットプロトコルを選択してください。ゲートウェイの接続種別はプロトコルではなく、未知のゲートウェイを OpenAI 互換とはみなしません。",
    "ko-KR":
      "테스트하기 전에 채팅 프로토콜을 선택하세요. 게이트웨이 연결 유형은 프로토콜이 아니며, 알 수 없는 게이트웨이를 OpenAI 호환으로 간주하지 않습니다.",
    "pt-BR":
      "Escolha um protocolo de chat antes de testar. Um tipo de conexão de gateway não é um protocolo, e gateways desconhecidos não são presumidos compatíveis com OpenAI.",
  },
  protocolRequiredBeforeTestDraft: {
    "zh-CN":
      "测试前请先选择聊天协议。网关类型只是连接方式，不是协议；未知网关不会默认按 OpenAI 兼容处理。已保存的连接没有被改动。",
    "en-US":
      "Select a chat protocol before testing. A gateway connection type is not a protocol, and unknown gateways are not assumed OpenAI-compatible. Your saved connection was not changed.",
    "es-ES":
      "Elige un protocolo de chat antes de probar. Un tipo de conexión de gateway no es un protocolo, y los gateways desconocidos no se asumen compatibles con OpenAI. Tu conexión guardada no se modificó.",
    "fr-FR":
      "Choisissez un protocole de chat avant de tester. Un type de connexion passerelle n’est pas un protocole, et les passerelles inconnues ne sont pas supposées compatibles OpenAI. Votre connexion enregistrée n’a pas été modifiée.",
    "de-DE":
      "Wählen Sie vor dem Testen ein Chat-Protokoll. Ein Gateway-Verbindungstyp ist kein Protokoll, und unbekannte Gateways werden nicht als OpenAI-kompatibel angenommen. Die gespeicherte Verbindung wurde nicht geändert.",
    "ja-JP":
      "テストする前にチャットプロトコルを選択してください。ゲートウェイの接続種別はプロトコルではなく、未知のゲートウェイを OpenAI 互換とはみなしません。保存済みの接続は変更されていません。",
    "ko-KR":
      "테스트하기 전에 채팅 프로토콜을 선택하세요. 게이트웨이 연결 유형은 프로토콜이 아니며, 알 수 없는 게이트웨이를 OpenAI 호환으로 간주하지 않습니다. 저장된 연결은 변경되지 않았습니다.",
    "pt-BR":
      "Escolha um protocolo de chat antes de testar. Um tipo de conexão de gateway não é um protocolo, e gateways desconhecidos não são presumidos compatíveis com OpenAI. A conexão salva não foi alterada.",
  },
  draftNeedsRootAndModel: {
    "zh-CN": "测试这份草稿前请先填写服务地址和模型。已保存的连接没有被改动。",
    "en-US":
      "Add the service root and model before testing this draft. Your saved connection was not changed.",
    "es-ES":
      "Añade la raíz del servicio y el modelo antes de probar este borrador. Tu conexión guardada no se modificó.",
    "fr-FR":
      "Ajoutez la racine du service et le modèle avant de tester ce brouillon. Votre connexion enregistrée n’a pas été modifiée.",
    "de-DE":
      "Fügen Sie vor dem Testen dieses Entwurfs die Dienst-URL und das Modell hinzu. Die gespeicherte Verbindung wurde nicht geändert.",
    "ja-JP":
      "この下書きをテストする前にサービスアドレスとモデルを追加してください。保存済みの接続は変更されていません。",
    "ko-KR":
      "이 초안을 테스트하기 전에 서비스 주소와 모델을 추가하세요. 저장된 연결은 변경되지 않았습니다.",
    "pt-BR":
      "Adicione a raiz do serviço e o modelo antes de testar este rascunho. A conexão salva não foi alterada.",
  },
  draftApiKeyRequired: {
    "zh-CN": "测试这份草稿前请先添加 API 密钥。Trainer 不会把已保存的密钥用于另一组连接。",
    "en-US":
      "Add an API key for this draft before testing it. Trainer did not reuse the saved key for a different connection.",
    "es-ES":
      "Añade una clave API para este borrador antes de probarlo. Trainer no reutilizó la clave guardada para otra conexión.",
    "fr-FR":
      "Ajoutez une clé API pour ce brouillon avant de le tester. Trainer n’a pas réutilisé la clé enregistrée pour une autre connexion.",
    "de-DE":
      "Fügen Sie für diesen Entwurf einen API-Schlüssel hinzu, bevor Sie ihn testen. Trainer hat den gespeicherten Schlüssel nicht für eine andere Verbindung wiederverwendet.",
    "ja-JP":
      "この下書きをテストする前に API キーを追加してください。Trainer は保存済みのキーを別の接続に再利用しません。",
    "ko-KR":
      "이 초안을 테스트하기 전에 API 키를 추가하세요. Trainer는 저장된 키를 다른 연결에 재사용하지 않습니다.",
    "pt-BR":
      "Adicione uma chave de API para este rascunho antes de testá-lo. O Trainer não reutilizou a chave salva para outra conexão.",
  },
  configureProviderBeforeTest: {
    "zh-CN": "测试前请先配置连接。",
    "en-US": "Configure a provider before testing.",
    "es-ES": "Configura una conexión antes de probar.",
    "fr-FR": "Configurez une connexion avant de tester.",
    "de-DE": "Konfigurieren Sie eine Verbindung vor dem Testen.",
    "ja-JP": "テストする前に接続を設定してください。",
    "ko-KR": "테스트하기 전에 연결을 설정하세요.",
    "pt-BR": "Configure uma conexão antes de testar.",
  },
  providerNotConfigured: {
    "zh-CN": "还没有配置连接。",
    "en-US": "Provider is not configured.",
    "es-ES": "La conexión no está configurada.",
    "fr-FR": "La connexion n’est pas configurée.",
    "de-DE": "Die Verbindung ist nicht konfiguriert.",
    "ja-JP": "接続がまだ設定されていません。",
    "ko-KR": "연결이 아직 설정되지 않았습니다.",
    "pt-BR": "A conexão não está configurada.",
  },
  sidecarUnavailable: {
    "zh-CN": "后台服务不可用。",
    "en-US": "Sidecar is unavailable.",
    "es-ES": "El servicio auxiliar no está disponible.",
    "fr-FR": "Le service auxiliaire est indisponible.",
    "de-DE": "Der Hintergrunddienst ist nicht verfügbar.",
    "ja-JP": "バックグラウンドサービスが利用できません。",
    "ko-KR": "백그라운드 서비스를 사용할 수 없습니다.",
    "pt-BR": "O serviço auxiliar não está disponível.",
  },
  sidecarUnavailableProviderTest: {
    "zh-CN": "后台服务不可用，已跳过连接测试。",
    "en-US": "Sidecar is unavailable; provider test skipped.",
    "es-ES": "El servicio auxiliar no está disponible; se omitió la prueba de la conexión.",
    "fr-FR": "Le service auxiliaire est indisponible ; le test de connexion a été ignoré.",
    "de-DE": "Der Hintergrunddienst ist nicht verfügbar; der Verbindungstest wurde übersprungen.",
    "ja-JP": "バックグラウンドdienstが利用できないため、接続テストをスキップしました。",
    "ko-KR": "백그라운드 서비스를 사용할 수 없어 연결 테스트를 건너뛰었습니다.",
    "pt-BR": "O serviço auxiliar não está disponível; o teste de conexão foi ignorado.",
  },
  sidecarUnavailableProviderDiagnostics: {
    "zh-CN": "后台服务不可用，已跳过连接诊断。",
    "en-US": "Sidecar is unavailable; provider diagnostics skipped.",
    "es-ES": "El servicio auxiliar no está disponible; se omitió el diagnóstico de la conexión.",
    "fr-FR": "Le service auxiliaire est indisponible ; le diagnostic de la connexion a été ignoré.",
    "de-DE": "Der Hintergrunddienst ist nicht verfügbar; die Verbindungsdiagnose wurde übersprungen.",
    "ja-JP": "バックグラウンドdienstが利用できないため、接続の診断をスキップしました。",
    "ko-KR": "백그라운드 서비스를 사용할 수 없어 연결 진단을 건너뛰었습니다.",
    "pt-BR": "O serviço auxiliar não está disponível; o diagnóstico da conexão foi ignorado.",
  },
  providerDiagnosticsComplete: {
    "zh-CN": "连接诊断已完成。",
    "en-US": "Provider diagnostics complete.",
    "es-ES": "Diagnóstico de la conexión completado.",
    "fr-FR": "Diagnostic de la connexion terminé.",
    "de-DE": "Verbindungsdiagnose abgeschlossen.",
    "ja-JP": "接続の診断が完了しました。",
    "ko-KR": "연결 진단이 완료되었습니다.",
    "pt-BR": "Diagnóstico da conexão concluído.",
  },
  providerTestCancelled: {
    "zh-CN": "已取消连接测试。已保存的设置没有被改动。",
    "en-US": "Provider connection test cancelled. Your saved settings were not changed.",
    "es-ES": "Se canceló la prueba de la conexión. Tus ajustes guardados no se modificaron.",
    "fr-FR": "Test de connexion annulé. Vos réglages enregistrés n’ont pas été modifiés.",
    "de-DE": "Verbindungstest abgebrochen. Ihre gespeicherten Einstellungen wurden nicht geändert.",
    "ja-JP": "接続テストをキャンセルしました。保存済みの設定は変更されていません。",
    "ko-KR": "연결 테스트를 취소했습니다. 저장된 설정은 변경되지 않았습니다.",
    "pt-BR": "Teste de conexão cancelado. Suas configurações salvas não foram alteradas.",
  },
  providerCheckInterruptedDetail: {
    "zh-CN": "Trainer 没能完成这次连接检查。已保存的设置保持不变，请稍后再试。",
    "en-US":
      "Trainer could not finish the connection check. Your saved settings are unchanged; try again in a moment.",
    "es-ES":
      "Trainer no pudo terminar la comprobación de la conexión. Tus ajustes guardados no cambian; inténtalo de nuevo en un momento.",
    "fr-FR":
      "Trainer n’a pas pu terminer la vérification de la connexion. Vos réglages enregistrés restent inchangés ; réessayez dans un instant.",
    "de-DE":
      "Trainer konnte die Verbindungsprüfung nicht abschließen. Ihre gespeicherten Einstellungen bleiben unverändert; versuchen Sie es gleich noch einmal.",
    "ja-JP":
      "Trainer は接続確認を完了できませんでした。保存済みの設定はそのままです。しばらくしてから再試行してください。",
    "ko-KR":
      "Trainer가 연결 확인을 마치지 못했습니다. 저장된 설정은 그대로이며, 잠시 후 다시 시도하세요.",
    "pt-BR":
      "O Trainer não conseguiu concluir a verificação de conexão. Suas configurações salvas continuam iguais; tente novamente em instantes.",
  },
  trustRequiredTestProvider: {
    "zh-CN": "需要信任当前工作区，才能测试连接。",
    "en-US": "Workspace trust is required to test the provider.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para probar la conexión.",
    "fr-FR": "La confiance de l’espace de travail est requise pour tester la connexion.",
    "de-DE": "Zum Testen der Verbindung muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "接続をテストするにはワークスペースを信頼する必要があります。",
    "ko-KR": "연결을 테스트하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para testar a conexão.",
  },
  trustRequiredTestProviderDraft: {
    "zh-CN": "测试草稿前请先信任这个工作区。已保存的连接没有被改动。",
    "en-US": "Trust this workspace before testing the draft. Your saved connection was not changed.",
    "es-ES": "Confía en este espacio de trabajo antes de probar el borrador. Tu conexión guardada no se modificó.",
    "fr-FR": "Approuvez cet espace de travail avant de tester le brouillon. Votre connexion enregistrée n’a pas été modifiée.",
    "de-DE": "Vertrauen Sie diesem Arbeitsbereich, bevor Sie den Entwurf testen. Die gespeicherte Verbindung wurde nicht geändert.",
    "ja-JP": "下書きをテストする前にこのワークスペースを信頼してください。保存済みの接続は変更されていません。",
    "ko-KR": "초안을 테스트하기 전에 이 작업 영역을 신뢰하세요. 저장된 연결은 변경되지 않았습니다.",
    "pt-BR": "Confie neste espaço de trabalho antes de testar o rascunho. A conexão salva não foi alterada.",
  },

  // ---- Provider profiles -----------------------------------------------------
  connectionChangedWhileRefreshing: {
    "zh-CN": "刷新模型期间连接发生了变化，因此 Trainer 保留了你较新的选择。",
    "en-US":
      "The connection changed while models were refreshing, so Trainer kept your newer choice.",
    "es-ES":
      "La conexión cambió mientras se refrescaban los modelos, así que Trainer mantuvo tu elección más reciente.",
    "fr-FR":
      "La connexion a changé pendant l’actualisation des modèles ; Trainer a donc conservé votre choix le plus récent.",
    "de-DE":
      "Die Verbindung hat sich geändert, während die Modelle aktualisiert wurden; Trainer behielt daher Ihre neuere Auswahl bei.",
    "ja-JP": "モデルの更新中に接続が変わったため、Trainer は新しい方の選択を保持しました。",
    "ko-KR": "모델을 새로 고치는 동안 연결이 바뀌어 Trainer가 최신 선택을 유지했습니다.",
    "pt-BR":
      "A conexão mudou enquanto os modelos eram atualizados, então o Trainer manteve sua escolha mais recente.",
  },
  connectionChangedWhileSwitching: {
    "zh-CN": "Trainer 切换期间连接发生了变化，因此 Trainer 保留了你较新的选择。",
    "en-US":
      "The connection changed while Trainer was switching, so Trainer kept your newer choice.",
    "es-ES":
      "La conexión cambió mientras Trainer cambiaba, así que Trainer mantuvo tu elección más reciente.",
    "fr-FR":
      "La connexion a changé pendant le basculement de Trainer ; Trainer a donc conservé votre choix le plus récent.",
    "de-DE":
      "Die Verbindung hat sich geändert, während Trainer umschaltete; Trainer behielt daher Ihre neuere Auswahl bei.",
    "ja-JP": "Trainer の切り替え中に接続が変わったため、Trainer は新しい方の選択を保持しました。",
    "ko-KR": "Trainer가 전환하는 동안 연결이 바뀌어 Trainer가 최신 선택을 유지했습니다.",
    "pt-BR":
      "A conexão mudou enquanto o Trainer trocava, então o Trainer manteve sua escolha mais recente.",
  },
  profileActivateFailed: {
    "zh-CN": "连接档案“{name}”没能启用。",
    "en-US": "Profile '{name}' could not be activated.",
    "es-ES": "No se pudo activar el perfil de conexión «{name}».",
    "fr-FR": "Impossible d’activer le profil de connexion « {name} ».",
    "de-DE": "Das Verbindungsprofil „{name}“ konnte nicht aktiviert werden.",
    "ja-JP": "接続プロファイル「{name}」を有効化できませんでした。",
    "ko-KR": "연결 프로필 '{name}'을(를) 활성화할 수 없습니다.",
    "pt-BR": "Não foi possível ativar o perfil de conexão '{name}'.",
  },
  switchedToProfile: {
    "zh-CN": "已切换到连接档案“{name}”。",
    "en-US": "Switched to profile '{name}'.",
    "es-ES": "Se cambió al perfil de conexión «{name}».",
    "fr-FR": "Basé sur le profil de connexion « {name} ».",
    "de-DE": "Zum Verbindungsprofil „{name}“ gewechselt.",
    "ja-JP": "接続プロファイル「{name}」に切り替えました。",
    "ko-KR": "연결 프로필 '{name}'(으)로 전환했습니다.",
    "pt-BR": "Troca para o perfil de conexão '{name}'.",
  },
  profileIdRequired: {
    "zh-CN": "需要提供 profileId。",
    "en-US": "profileId is required.",
    "es-ES": "Se requiere profileId.",
    "fr-FR": "profileId est requis.",
    "de-DE": "profileId ist erforderlich.",
    "ja-JP": "profileId が必要です。",
    "ko-KR": "profileId가 필요합니다.",
    "pt-BR": "profileId é obrigatório.",
  },
  protocolRequiredBeforeSave: {
    "zh-CN": "保存前请先选择聊天协议。网关类型只是连接方式，不是协议；未知网关不会默认按 OpenAI 兼容处理。",
    "en-US":
      "Select a chat protocol before saving. A gateway connection type is not a protocol, and unknown gateways are not assumed OpenAI-compatible.",
    "es-ES":
      "Elige un protocolo de chat antes de guardar. Un tipo de conexión de gateway no es un protocolo, y los gateways desconocidos no se asumen compatibles con OpenAI.",
    "fr-FR":
      "Choisissez un protocole de chat avant d’enregistrer. Un type de connexion passerelle n’est pas un protocole, et les passerelles inconnues ne sont pas supposées compatibles OpenAI.",
    "de-DE":
      "Wählen Sie vor dem Speichern ein Chat-Protokoll. Ein Gateway-Verbindungstyp ist kein Protokoll, und unbekannte Gateways werden nicht als OpenAI-kompatibel angenommen.",
    "ja-JP":
      "保存する前にチャットプロトコルを選択してください。ゲートウェイの接続種別はプロトコルではなく、未知のゲートウェイを OpenAI 互換とはみなしません。",
    "ko-KR":
      "저장하기 전에 채팅 프로토콜을 선택하세요. 게이트웨이 연결 유형은 프로토콜이 아니며, 알 수 없는 게이트웨이를 OpenAI 호환으로 간주하지 않습니다.",
    "pt-BR":
      "Escolha um protocolo de chat antes de salvar. Um tipo de conexão de gateway não é um protocolo, e gateways desconhecidos não são presumidos compatíveis com OpenAI.",
  },
  baseUrlAndModelRequiredForProfile: {
    "zh-CN": "保存连接档案前需要填写服务地址和模型。",
    "en-US": "Base URL and model are required before saving a profile.",
    "es-ES": "La URL base y el modelo son obligatorios antes de guardar un perfil.",
    "fr-FR": "L’URL de base et le modèle sont requis avant d’enregistrer un profil.",
    "de-DE": "Basis-URL und Modell sind vor dem Speichern eines Profils erforderlich.",
    "ja-JP": "プロファイルを保存する前にサービスアドレスとモデルが必要です。",
    "ko-KR": "프로필을 저장하기 전에 서비스 주소와 모델이 필요합니다.",
    "pt-BR": "A URL base e o modelo são obrigatórios antes de salvar um perfil.",
  },
  draftSaveAsProfileFailed: {
    "zh-CN": "Trainer 没能把当前草稿保存为连接档案。",
    "en-US": "Trainer could not save the current draft as a provider profile.",
    "es-ES": "Trainer no pudo guardar el borrador actual como perfil de conexión.",
    "fr-FR": "Trainer n’a pas pu enregistrer le brouillon actuel comme profil de connexion.",
    "de-DE": "Trainer konnte den aktuellen Entwurf nicht als Verbindungsprofil speichern.",
    "ja-JP": "Trainer は現在の下書きを接続プロファイルとして保存できませんでした。",
    "ko-KR": "Trainer가 현재 초안을 연결 프로필로 저장하지 못했습니다.",
    "pt-BR": "O Trainer não conseguiu salvar o rascunho atual como perfil de conexão.",
  },
  draftSavedAsProfile: {
    "zh-CN": "已把连接草稿保存为连接档案“{name}”。",
    "en-US": "Saved provider draft as profile '{name}'.",
    "es-ES": "Se guardó el borrador de la conexión como el perfil «{name}».",
    "fr-FR": "Brouillon de connexion enregistré comme profil « {name} ».",
    "de-DE": "Verbindungsentwurf als Profil „{name}“ gespeichert.",
    "ja-JP": "接続の下書きをプロファイル「{name}」として保存しました。",
    "ko-KR": "연결 초안을 프로필 '{name}'(으)로 저장했습니다.",
    "pt-BR": "Rascunho da conexão salvo como perfil '{name}'.",
  },

  // ---- Provider templates & local practice ----------------------------------
  providerTemplateDescription: {
    "zh-CN": "现在添加 API 密钥，或稍后再加",
    "en-US": "Add an API key now or later",
    "es-ES": "Añade una clave API ahora o más tarde",
    "fr-FR": "Ajoutez une clé API maintenant ou plus tard",
    "de-DE": "API-Schlüssel jetzt oder später hinzufügen",
    "ja-JP": "API キーは今または後で追加できます",
    "ko-KR": "API 키는 지금 또는 나중에 추가하세요",
    "pt-BR": "Adicione uma chave de API agora ou depois",
  },
  providerTemplateDetail: {
    "zh-CN": "之后可以在设置里更换模型。",
    "en-US": "You can change the model later in Settings.",
    "es-ES": "Puedes cambiar el modelo más tarde en Ajustes.",
    "fr-FR": "Vous pourrez changer de modèle plus tard dans les paramètres.",
    "de-DE": "Sie können das Modell später in den Einstellungen ändern.",
    "ja-JP": "モデルは後で設定から変更できます。",
    "ko-KR": "모델은 나중에 설정에서 변경할 수 있습니다.",
    "pt-BR": "Você pode mudar o modelo depois nas Configurações.",
  },
  chooseProviderTemplateTitle: {
    "zh-CN": "选择连接模板",
    "en-US": "Choose a provider template",
    "es-ES": "Elige una plantilla de conexión",
    "fr-FR": "Choisissez un modèle de connexion",
    "de-DE": "Verbindungsvorlage auswählen",
    "ja-JP": "接続テンプレートを選択",
    "ko-KR": "연결 템플릿 선택",
    "pt-BR": "Escolha um modelo de conexão",
  },
  chooseProviderTemplatePlaceholder: {
    "zh-CN": "选择你要使用的连接方式",
    "en-US": "Choose how you want to connect",
    "es-ES": "Elige cómo quieres conectarte",
    "fr-FR": "Choisissez votre mode de connexion",
    "de-DE": "Wählen Sie, wie Sie sich verbinden möchten",
    "ja-JP": "接続方法を選択してください",
    "ko-KR": "연결 방식을 선택하세요",
    "pt-BR": "Escolha como você quer se conectar",
  },
  addApiKeyForTemplateTitle: {
    "zh-CN": "为 {name} 添加 API 密钥",
    "en-US": "Add API key for {name}",
    "es-ES": "Añadir clave API para {name}",
    "fr-FR": "Ajouter une clé API pour {name}",
    "de-DE": "API-Schlüssel für {name} hinzufügen",
    "ja-JP": "{name} の API キーを追加",
    "ko-KR": "{name}의 API 키 추가",
    "pt-BR": "Adicionar chave de API para {name}",
  },
  pasteApiKeyPrompt: {
    "zh-CN": "现在粘贴 API 密钥，或留空、稍后在设置里添加。",
    "en-US": "Paste the API key now, or leave this empty and add it later in Settings.",
    "es-ES": "Pega la clave API ahora, o déjalo vacío y añádela más tarde en Ajustes.",
    "fr-FR":
      "Collez la clé API maintenant, ou laissez le champ vide et ajoutez-la plus tard dans les paramètres.",
    "de-DE":
      "Fügen Sie jetzt den API-Schlüssel ein, oder lassen Sie das Feld leer und tragen Sie ihn später in den Einstellungen nach.",
    "ja-JP": "今すぐ API キーを貼り付けるか、空欄のままにして後で設定から追加してください。",
    "ko-KR": "지금 API 키를 붙여넣거나, 비워 두고 나중에 설정에서 추가하세요.",
    "pt-BR": "Cole a chave de API agora, ou deixe vazio e adicione depois nas Configurações.",
  },
  templateProfileCreateFailed: {
    "zh-CN": "Trainer 没能用这个模板创建连接档案。",
    "en-US": "Trainer could not create a provider profile from that template.",
    "es-ES": "Trainer no pudo crear un perfil de conexión con esa plantilla.",
    "fr-FR": "Trainer n’a pas pu créer un profil de connexion à partir de ce modèle.",
    "de-DE": "Trainer konnte aus dieser Vorlage kein Verbindungsprofil erstellen.",
    "ja-JP": "Trainer はそのテンプレートから接続プロファイルを作成できませんでした。",
    "ko-KR": "Trainer가 해당 템플릿에서 연결 프로필을 만들지 못했습니다.",
    "pt-BR": "O Trainer não conseguiu criar um perfil de conexão a partir desse modelo.",
  },
  templateActivateFailed: {
    "zh-CN": "Trainer 创建了模板，但没能启用它。",
    "en-US": "Trainer created the template, but could not activate it.",
    "es-ES": "Trainer creó la plantilla, pero no pudo activarla.",
    "fr-FR": "Trainer a créé le modèle, mais n’a pas pu l’activer.",
    "de-DE": "Trainer hat die Vorlage erstellt, konnte sie aber nicht aktivieren.",
    "ja-JP": "Trainer はテンプレートを作成しましたが、有効化できませんでした。",
    "ko-KR": "Trainer가 템플릿을 만들었지만 활성화하지 못했습니다.",
    "pt-BR": "O Trainer criou o modelo, mas não conseguiu ativá-lo.",
  },
  createdProfileFromTemplate: {
    "zh-CN": "已用模板“{name}”创建连接档案。",
    "en-US": "Created provider profile from template '{name}'.",
    "es-ES": "Se creó el perfil de conexión con la plantilla «{name}».",
    "fr-FR": "Profil de connexion créé depuis le modèle « {name} ».",
    "de-DE": "Verbindungsprofil aus der Vorlage „{name}“ erstellt.",
    "ja-JP": "テンプレート「{name}」から接続プロファイルを作成しました。",
    "ko-KR": "템플릿 '{name}'(으)로 연결 프로필을 만들었습니다.",
    "pt-BR": "Perfil de conexão criado a partir do modelo '{name}'.",
  },
  localPracticeStartFailed: {
    "zh-CN": "Trainer 没能启动本地练习服务：{error}",
    "en-US": "Trainer could not start the local practice service: {error}",
    "es-ES": "Trainer no pudo iniciar el servicio de práctica local: {error}",
    "fr-FR": "Trainer n’a pas pu démarrer le service d’entraînement local : {error}",
    "de-DE": "Trainer konnte den lokalen Übungsdienst nicht starten: {error}",
    "ja-JP": "Trainer はローカル練習サービスを開始できませんでした: {error}",
    "ko-KR": "Trainer가 로컬 연습 서비스를 시작하지 못했습니다: {error}",
    "pt-BR": "O Trainer não conseguiu iniciar o serviço de prática local: {error}",
  },
  practiceProfileLabel: {
    "zh-CN": "Trainer 练习（本机）",
    "en-US": "Trainer Practice (Local)",
    "es-ES": "Práctica de Trainer (local)",
    "fr-FR": "Entraînement Trainer (local)",
    "de-DE": "Trainer-Übung (lokal)",
    "ja-JP": "Trainer 練習（ローカル）",
    "ko-KR": "Trainer 연습(로컬)",
    "pt-BR": "Prática do Trainer (local)",
  },
  localPracticeProfileFailed: {
    "zh-CN": "Trainer 没能创建本地练习档案。",
    "en-US": "Trainer could not create the local practice profile.",
    "es-ES": "Trainer no pudo crear el perfil de práctica local.",
    "fr-FR": "Trainer n’a pas pu créer le profil d’entraînement local.",
    "de-DE": "Trainer konnte das lokale Übungsprofil nicht erstellen.",
    "ja-JP": "Trainer はローカル練習プロファイルを作成できませんでした。",
    "ko-KR": "Trainer가 로컬 연습 프로필을 만들지 못했습니다.",
    "pt-BR": "O Trainer não conseguiu criar o perfil de prática local.",
  },
  localPracticeActivateFailed: {
    "zh-CN": "Trainer 创建了练习档案，但没能启用它。",
    "en-US": "Trainer created the practice profile, but could not activate it.",
    "es-ES": "Trainer creó el perfil de práctica, pero no pudo activarlo.",
    "fr-FR": "Trainer a créé le profil d’entraînement, mais n’a pas pu l’activer.",
    "de-DE": "Trainer hat das Übungsprofil erstellt, konnte es aber nicht aktivieren.",
    "ja-JP": "Trainer は練習プロファイルを作成しましたが、有効化できませんでした。",
    "ko-KR": "Trainer가 연습 프로필을 만들었지만 활성화하지 못했습니다.",
    "pt-BR": "O Trainer criou o perfil de prática, mas não conseguiu ativá-lo.",
  },
  practiceModeReady: {
    "zh-CN": "练习模式已就绪：{url}。密钥只留在本机，随时可以在设置里换成你自己的密钥。",
    "en-US":
      "Practice mode is ready at {url}. The key stays on this machine; add your own key in Settings any time.",
    "es-ES":
      "El modo de práctica está listo en {url}. La clave permanece en este equipo; puedes añadir la tuya en Ajustes cuando quieras.",
    "fr-FR":
      "Le mode entraînement est prêt sur {url}. La clé reste sur cette machine ; ajoutez la vôtre dans les paramètres à tout moment.",
    "de-DE":
      "Der Übungsmodus ist unter {url} bereit. Der Schlüssel bleibt auf diesem Rechner; Ihre eigenen Schlüssel können Sie jederzeit in den Einstellungen ergänzen.",
    "ja-JP":
      "練習モードの準備ができました: {url}。キーはこの端末にだけ保存されます。設定から自分のキーにいつでも追加できます。",
    "ko-KR":
      "연습 모드가 준비되었습니다: {url}. 키는 이 기기에만 남습니다. 설정에서 언제든지 내 키를 추가할 수 있습니다.",
    "pt-BR":
      "O modo de prática está pronto em {url}. A chave fica nesta máquina; adicione a sua quando quiser nas Configurações.",
  },
  practiceModeTestFailed: {
    "zh-CN": "练习模式已在 {url} 启动，但连接测试没有通过：{error}",
    "en-US": "Practice mode started at {url}, but the connection test did not pass: {error}",
    "es-ES": "El modo de práctica se inició en {url}, pero la prueba de conexión no pasó: {error}",
    "fr-FR": "Le mode entraînement a démarré sur {url}, mais le test de connexion n’a pas réussi : {error}",
    "de-DE": "Der Übungsmodus wurde unter {url} gestartet, aber der Verbindungstest ist fehlgeschlagen: {error}",
    "ja-JP": "練習モードを {url} で開始しましたが、接続テストに合格しませんでした: {error}",
    "ko-KR": "연습 모드를 {url}에서 시작했지만 연결 테스트를 통과하지 못했습니다: {error}",
    "pt-BR": "O modo de prática foi iniciado em {url}, mas o teste de conexão não passou: {error}",
  },
  trustRequiredDiagnoseProvider: {
    "zh-CN": "需要信任当前工作区，才能诊断连接。",
    "en-US": "Workspace trust is required to diagnose the provider.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para diagnosticar la conexión.",
    "fr-FR": "La confiance de l’espace de travail est requise pour diagnostiquer la connexion.",
    "de-DE": "Zum Diagnostizieren der Verbindung muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "接続を診断するにはワークスペースを信頼する必要があります。",
    "ko-KR": "연결을 진단하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para diagnosticar a conexão.",
  },

  // ---- Provider webview: workspace config & profiles -------------------------
  openWorkspaceBeforeConfig: {
    "zh-CN": "编辑 Trainer 配置前请先打开一个工作区文件夹。",
    "en-US": "Open a workspace folder before editing Trainer config.",
    "es-ES": "Abre una carpeta del espacio de trabajo antes de editar la configuración de Trainer.",
    "fr-FR": "Ouvrez un dossier d’espace de travail avant de modifier la configuration de Trainer.",
    "de-DE": "Öffnen Sie einen Arbeitsbereichsordner, bevor Sie die Trainer-Konfiguration bearbeiten.",
    "ja-JP": "Trainer の設定を変更する前に、ワークスペースフォルダを開いてください。",
    "ko-KR": "Trainer 설정을 편집하기 전에 작업 영역 폴더를 여세요.",
    "pt-BR": "Abra uma pasta do espaço de trabalho antes de editar a configuração do Trainer.",
  },
  workspaceConfigOpened: {
    "zh-CN": "已打开工作区的 Trainer 配置。这里可以调整模型和教练默认值。",
    "en-US": "Opened workspace Trainer config. You can adjust model and coach defaults here.",
    "es-ES":
      "Se abrió la configuración de Trainer del espacio de trabajo. Aquí puedes ajustar el modelo y los valores por defecto del coach.",
    "fr-FR":
      "Configuration Trainer de l’espace de travail ouverte. Vous pouvez y ajuster le modèle et les valeurs par défaut du coach.",
    "de-DE":
      "Trainer-Konfiguration des Arbeitsbereichs geöffnet. Hier können Sie Modell und Coach-Standards anpassen.",
    "ja-JP": "ワークスペースの Trainer 設定を開きました。ここでモデルとコーチの既定値を調整できます。",
    "ko-KR": "작업 영역의 Trainer 설정을 열었습니다. 여기서 모델과 코치 기본값을 조정할 수 있습니다.",
    "pt-BR":
      "Configuração do Trainer do espaço de trabalho aberta. Aqui você pode ajustar o modelo e os padrões do coach.",
  },
  providerProfilesRefreshed: {
    "zh-CN": "已从本地安全存储刷新连接档案。",
    "en-US": "Provider profiles refreshed from local secure storage.",
    "es-ES": "Perfiles de conexión actualizados desde el almacenamiento seguro local.",
    "fr-FR": "Profils de connexion actualisés depuis le stockage sécurisé local.",
    "de-DE": "Verbindungsprofile aus dem lokalen sicheren Speicher aktualisiert.",
    "ja-JP": "ローカルの安全なストレージから接続プロファイルを更新しました。",
    "ko-KR": "로컬 보안 저장소에서 연결 프로필을 새로 고쳤습니다.",
    "pt-BR": "Perfis de conexão atualizados do armazenamento seguro local.",
  },

  // ---- Provider webview: model discovery ------------------------------------
  protocolRequiredBeforeFindModels: {
    "zh-CN": "查找模型前请先选择聊天协议。网关类型只是连接方式，不是协议；未知网关不会默认按 OpenAI 兼容处理。",
    "en-US":
      "Select a chat protocol before finding models. A gateway connection type is not a protocol, and unknown gateways are not assumed OpenAI-compatible.",
    "es-ES":
      "Elige un protocolo de chat antes de buscar modelos. Un tipo de conexión de gateway no es un protocolo, y los gateways desconocidos no se asumen compatibles con OpenAI.",
    "fr-FR":
      "Choisissez un protocole de chat avant de rechercher des modèles. Un type de connexion passerelle n’est pas un protocole, et les passerelles inconnues ne sont pas supposées compatibles OpenAI.",
    "de-DE":
      "Wählen Sie vor der Modellsuche ein Chat-Protokoll. Ein Gateway-Verbindungstyp ist kein Protokoll, und unbekannte Gateways werden nicht als OpenAI-kompatibel angenommen.",
    "ja-JP":
      "モデルを探す前にチャットプロトコルを選択してください。ゲートウェイの接続種別はプロトコルではなく、未知のゲートウェイを OpenAI 互換とはみなしません。",
    "ko-KR":
      "모델을 찾기 전에 채팅 프로토콜을 선택하세요. 게이트웨이 연결 유형은 프로토콜이 아니며, 알 수 없는 게이트웨이를 OpenAI 호환으로 간주하지 않습니다.",
    "pt-BR":
      "Escolha um protocolo de chat antes de buscar modelos. Um tipo de conexão de gateway não é um protocolo, e gateways desconhecidos não são presumidos compatíveis com OpenAI.",
  },
  addServiceRootBeforeFindModels: {
    "zh-CN": "查找模型前请先填写服务地址。",
    "en-US": "Add the service root before finding models.",
    "es-ES": "Añade la raíz del servicio antes de buscar modelos.",
    "fr-FR": "Ajoutez la racine du service avant de rechercher des modèles.",
    "de-DE": "Fügen Sie vor der Modellsuche die Dienst-URL hinzu.",
    "ja-JP": "モデルを探す前にサービスアドレスを追加してください。",
    "ko-KR": "모델을 찾기 전에 서비스 주소를 추가하세요.",
    "pt-BR": "Adicione a raiz do serviço antes de buscar modelos.",
  },
  addApiKeyBeforeFindModels: {
    "zh-CN": "查找模型前请先添加 API 密钥。",
    "en-US": "Add an API key before finding models.",
    "es-ES": "Añade una clave API antes de buscar modelos.",
    "fr-FR": "Ajoutez une clé API avant de rechercher des modèles.",
    "de-DE": "Fügen Sie vor der Modellsuche einen API-Schlüssel hinzu.",
    "ja-JP": "モデルを探す前に API キーを追加してください。",
    "ko-KR": "모델을 찾기 전에 API 키를 추가하세요.",
    "pt-BR": "Adicione uma chave de API antes de buscar modelos.",
  },
  addServiceRootAndApiKeyBeforeFindModels: {
    "zh-CN": "查找模型前请先填写服务地址和 API 密钥。",
    "en-US": "Add the service root and API key before finding models.",
    "es-ES": "Añade la raíz del servicio y la clave API antes de buscar modelos.",
    "fr-FR": "Ajoutez la racine du service et la clé API avant de rechercher des modèles.",
    "de-DE": "Fügen Sie vor der Modellsuche die Dienst-URL und den API-Schlüssel hinzu.",
    "ja-JP": "モデルを探す前にサービスアドレスと API キーを追加してください。",
    "ko-KR": "모델을 찾기 전에 서비스 주소와 API 키를 추가하세요.",
    "pt-BR": "Adicione a raiz do serviço e a chave de API antes de buscar modelos.",
  },
  saveNeedsRootAndModel: {
    "zh-CN": "保存连接前请先填写服务地址和模型。",
    "en-US": "Add the service root and model before saving this connection.",
    "es-ES": "Añade la raíz del servicio y el modelo antes de guardar esta conexión.",
    "fr-FR": "Ajoutez la racine du service et le modèle avant d’enregistrer cette connexion.",
    "de-DE": "Fügen Sie vor dem Speichern dieser Verbindung die Dienst-URL und das Modell hinzu.",
    "ja-JP": "この接続を保存する前にサービスアドレスとモデルを追加してください。",
    "ko-KR": "이 연결을 저장하기 전에 서비스 주소와 모델을 추가하세요.",
    "pt-BR": "Adicione a raiz do serviço e o modelo antes de salvar esta conexão.",
  },
  trustRequiredFetchModels: {
    "zh-CN": "需要信任当前工作区，Trainer 才能获取连接模型。",
    "en-US": "Workspace trust is required before Trainer can fetch provider models.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para que Trainer obtenga los modelos de la conexión.",
    "fr-FR": "La confiance de l’espace de travail est requise pour que Trainer récupère les modèles de la connexion.",
    "de-DE":
      "Dem Arbeitsbereich muss vertraut werden, damit Trainer die Modelle der Verbindung abrufen kann.",
    "ja-JP": "Trainer が接続のモデルを取得するには、ワークスペースを信頼する必要があります。",
    "ko-KR": "Trainer가 연결 모델을 가져오려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para o Trainer obter os modelos da conexão.",
  },
  sidecarUnavailableFetchModels: {
    "zh-CN": "后台服务不可用，Trainer 无法获取模型。",
    "en-US": "Sidecar is unavailable, so Trainer could not fetch models.",
    "es-ES": "El servicio auxiliar no está disponible, así que Trainer no pudo obtener los modelos.",
    "fr-FR": "Le service auxiliaire est indisponible ; Trainer n’a pas pu récupérer les modèles.",
    "de-DE": "Der Hintergrunddienst ist nicht verfügbar, daher konnte Trainer keine Modelle abrufen.",
    "ja-JP": "バックグラウンドdienstが利用できないため、Trainer はモデルを取得できませんでした。",
    "ko-KR": "백그라운드 서비스를 사용할 수 없어 Trainer가 모델을 가져오지 못했습니다.",
    "pt-BR": "O serviço auxiliar não está disponível, então o Trainer não conseguiu obter os modelos.",
  },
  modelListUnavailable: {
    "zh-CN": "Trainer 现在拿不到模型列表。请检查服务地址和密钥，然后重试。",
    "en-US": "Trainer could not get the model list right now. Check the service root and key, then try again.",
    "es-ES":
      "Trainer no pudo obtener la lista de modelos ahora. Revisa la raíz del servicio y la clave, e inténtalo de nuevo.",
    "fr-FR":
      "Trainer n’a pas pu obtenir la liste des modèles. Vérifiez la racine du service et la clé, puis réessayez.",
    "de-DE":
      "Trainer konnte die Modellliste gerade nicht abrufen. Prüfen Sie die Dienst-URL und den Schlüssel und versuchen Sie es erneut.",
    "ja-JP":
      "Trainer は現在モデルリストを取得できません。サービスアドレスとキーを確認してから再試行してください。",
    "ko-KR": "Trainer가 지금 모델 목록을 가져오지 못했습니다. 서비스 주소와 키를 확인한 뒤 다시 시도하세요.",
    "pt-BR":
      "O Trainer não conseguiu obter a lista de modelos agora. Verifique a raiz do serviço e a chave e tente novamente.",
  },
  modelListUnavailableSavedModel: {
    "zh-CN": "Trainer 现在拿不到模型列表。已保存的模型仍然可以测试。",
    "en-US": "Trainer could not get the model list right now. The saved model can still be tested.",
    "es-ES":
      "Trainer no pudo obtener la lista de modelos ahora. El modelo guardado todavía se puede probar.",
    "fr-FR": "Trainer n’a pas pu obtenir la liste des modèles. Le modèle enregistré reste testable.",
    "de-DE":
      "Trainer konnte die Modellliste gerade nicht abrufen. Das gespeicherte Modell kann weiterhin getestet werden.",
    "ja-JP": "Trainer は現在モデルリストを取得できません。保存済みのモデルはそのままテストできます。",
    "ko-KR": "Trainer가 지금 모델 목록을 가져오지 못했습니다. 저장된 모델은 그대로 테스트할 수 있습니다.",
    "pt-BR":
      "O Trainer não conseguiu obter a lista de modelos agora. O modelo salvo ainda pode ser testado.",
  },
  cachedModelList: {
    "zh-CN": "正在使用 {time} 的缓存模型列表。",
    "en-US": "Using cached model list from {time}.",
    "es-ES": "Se usa la lista de modelos en caché de {time}.",
    "fr-FR": "Liste de modèles en cache utilisée depuis {time}.",
    "de-DE": "Zwischengespeicherte Modelliste von {time} wird verwendet.",
    "ja-JP": "{time} のキャッシュ済みモデルリストを使用します。",
    "ko-KR": "{time}의 캐시된 모델 목록을 사용합니다.",
    "pt-BR": "Usando a lista de modelos em cache de {time}.",
  },
  cachedModelListExpired: {
    "zh-CN": "正在使用 {time} 的缓存模型列表（已过期）。刷新模型即可更新。",
    "en-US": "Using cached model list from {time} (expired). Refresh models to update.",
    "es-ES": "Se usa la lista de modelos en caché de {time} (caducada). Actualiza los modelos para renovarla.",
    "fr-FR": "Liste de modèles en cache utilisée depuis {time} (expirée). Actualisez les modèles pour la renouveler.",
    "de-DE":
      "Zwischengespeicherte Modelliste von {time} (abgelaufen) wird verwendet. Aktualisieren Sie die Modelle, um sie zu erneuern.",
    "ja-JP": "{time} のキャッシュ済みモデルリスト（期限切れ）を使用します。モデルを更新してください。",
    "ko-KR": "{time}의 캐시된 모델 목록(만료됨)을 사용합니다. 모델을 새로 고치세요.",
    "pt-BR": "Usando a lista de modelos em cache de {time} (expirada). Atualize os modelos para renová-la.",
  },
  draftModelsNotFound: {
    "zh-CN": "Trainer 没能为这份草稿连接找到模型。",
    "en-US": "Trainer could not find models for this draft connection.",
    "es-ES": "Trainer no pudo encontrar modelos para este borrador de conexión.",
    "fr-FR": "Trainer n’a pas pu trouver de modèles pour ce brouillon de connexion.",
    "de-DE": "Trainer konnte für diesen Verbindungsentwurf keine Modelle finden.",
    "ja-JP": "Trainer はこの接続の下書きのモデルを見つけられませんでした。",
    "ko-KR": "Trainer가 이 연결 초안의 모델을 찾지 못했습니다.",
    "pt-BR": "O Trainer não encontrou modelos para este rascunho de conexão.",
  },
  draftModelListRefreshed: {
    "zh-CN": "草稿模型列表已刷新。已保存的连接没有被改动。",
    "en-US": "Draft model list refreshed. Your saved connection was not changed.",
    "es-ES": "Se actualizó la lista de modelos del borrador. Tu conexión guardada no se modificó.",
    "fr-FR": "Liste des modèles du brouillon actualisée. Votre connexion enregistrée n’a pas été modifiée.",
    "de-DE": "Modelliste des Entwurfs aktualisiert. Die gespeicherte Verbindung wurde nicht geändert.",
    "ja-JP": "下書きのモデルリストを更新しました。保存済みの接続は変更されていません。",
    "ko-KR": "초안 모델 목록을 새로 고쳤습니다. 저장된 연결은 변경되지 않았습니다.",
    "pt-BR": "Lista de modelos do rascunho atualizada. A conexão salva não foi alterada.",
  },
  saveProviderBeforeRefreshModels: {
    "zh-CN": "请先保存连接，再刷新模型列表。",
    "en-US": "Save a provider before refreshing the model list.",
    "es-ES": "Guarda la conexión antes de actualizar la lista de modelos.",
    "fr-FR": "Enregistrez la connexion avant d’actualiser la liste des modèles.",
    "de-DE": "Speichern Sie die Verbindung, bevor Sie die Modellliste aktualisieren.",
    "ja-JP": "モデルリストを更新する前に接続を保存してください。",
    "ko-KR": "모델 목록을 새로 고치기 전에 연결을 저장하세요.",
    "pt-BR": "Salve a conexão antes de atualizar a lista de modelos.",
  },
  addApiKeyBeforeRefreshLiveModels: {
    "zh-CN": "刷新在线模型前请先添加 API 密钥。",
    "en-US": "Add an API key before refreshing live models.",
    "es-ES": "Añade una clave API antes de actualizar los modelos en vivo.",
    "fr-FR": "Ajoutez une clé API avant d’actualiser les modèles en direct.",
    "de-DE": "Fügen Sie einen API-Schlüssel hinzu, bevor Sie die Live-Modelle aktualisieren.",
    "ja-JP": "ライブモデルを更新する前に API キーを追加してください。",
    "ko-KR": "라이브 모델을 새로 고치기 전에 API 키를 추가하세요.",
    "pt-BR": "Adicione uma chave de API antes de atualizar os modelos ao vivo.",
  },
  modelListRefreshFailed: {
    "zh-CN": "Trainer 没能刷新模型列表。",
    "en-US": "Trainer could not refresh the model list.",
    "es-ES": "Trainer no pudo actualizar la lista de modelos.",
    "fr-FR": "Trainer n’a pas pu actualiser la liste des modèles.",
    "de-DE": "Trainer konnte die Modellliste nicht aktualisieren.",
    "ja-JP": "Trainer はモデルリストを更新できませんでした。",
    "ko-KR": "Trainer가 모델 목록을 새로 고치지 못했습니다.",
    "pt-BR": "O Trainer não conseguiu atualizar a lista de modelos.",
  },
  providerModelListRefreshFailed: {
    "zh-CN": "Trainer 没能刷新该连接的模型列表。",
    "en-US": "Trainer could not refresh the provider model list.",
    "es-ES": "Trainer no pudo actualizar la lista de modelos de la conexión.",
    "fr-FR": "Trainer n’a pas pu actualiser la liste des modèles de la connexion.",
    "de-DE": "Trainer konnte die Modelliste der Verbindung nicht aktualisieren.",
    "ja-JP": "Trainer はこの接続のモデルリストを更新できませんでした。",
    "ko-KR": "Trainer가 이 연결의 모델 목록을 새로 고치지 못했습니다.",
    "pt-BR": "O Trainer não conseguiu atualizar a lista de modelos da conexão.",
  },
  liveModelListRefreshed: {
    "zh-CN": "在线模型列表已刷新。",
    "en-US": "Live model list refreshed.",
    "es-ES": "Se actualizó la lista de modelos en vivo.",
    "fr-FR": "Liste des modèles en direct actualisée.",
    "de-DE": "Live-Modellliste aktualisiert.",
    "ja-JP": "ライブモデルリストを更新しました。",
    "ko-KR": "라이브 모델 목록을 새로 고쳤습니다.",
    "pt-BR": "Lista de modelos ao vivo atualizada.",
  },
  knownModelRestoredOne: {
    "zh-CN": "Trainer 已为这组连接恢复了 1 个已知模型。随时可以刷新模型。",
    "en-US": "Trainer restored 1 known model for this connection. Refresh models any time.",
    "es-ES": "Trainer restauró 1 modelo conocido para esta conexión. Actualiza los modelos cuando quieras.",
    "fr-FR": "Trainer a restauré 1 modèle connu pour cette connexion. Actualisez les modèles à tout moment.",
    "de-DE": "Trainer hat 1 bekanntes Modell für diese Verbindung wiederhergestellt. Aktualisieren Sie die Modelle jederzeit.",
    "ja-JP": "Trainer はこの接続に既知のモデルを 1 件復元しました。モデルはいつでも更新できます。",
    "ko-KR": "Trainer가 이 연결에 대해 알려진 모델 1개를 복원했습니다. 모델은 언제든지 새로 고칠 수 있습니다.",
    "pt-BR": "O Trainer restaurou 1 modelo conhecido para esta conexão. Atualize os modelos quando quiser.",
  },
  knownModelsRestoredMany: {
    "zh-CN": "Trainer 已为这组连接恢复了 {count} 个已知模型。随时可以刷新模型。",
    "en-US": "Trainer restored {count} known models for this connection. Refresh models any time.",
    "es-ES": "Trainer restauró {count} modelos conocidos para esta conexión. Actualiza los modelos cuando quieras.",
    "fr-FR": "Trainer a restauré {count} modèles connus pour cette connexion. Actualisez les modèles à tout moment.",
    "de-DE": "Trainer hat {count} bekannte Modelle für diese Verbindung wiederhergestellt. Aktualisieren Sie die Modelle jederzeit.",
    "ja-JP": "Trainer はこの接続に既知のモデルを {count} 件復元しました。モデルはいつでも更新できます。",
    "ko-KR": "Trainer가 이 연결에 대해 알려진 모델 {count}개를 복원했습니다. 모델은 언제든지 새로 고칠 수 있습니다.",
    "pt-BR": "O Trainer restaurou {count} modelos conhecidos para esta conexão. Atualize os modelos quando quiser.",
  },
  connectionSavedUseRefresh: {
    "zh-CN": "连接已保存。点“刷新模型”即可发现在线模型。",
    "en-US": "Connection saved. Use “Refresh models” to discover live models.",
    "es-ES": "Conexión guardada. Usa «Actualizar modelos» para descubrir los modelos en vivo.",
    "fr-FR": "Connexion enregistrée. Utilisez « Actualiser les modèles » pour découvrir les modèles en direct.",
    "de-DE": "Verbindung gespeichert. Nutzen Sie „Modelle aktualisieren“, um Live-Modelle zu finden.",
    "ja-JP": "接続を保存しました。「モデルを更新」でライブモデルを確認できます。",
    "ko-KR": "연결을 저장했습니다. '모델 새로 고치기'로 라이브 모델을 확인할 수 있습니다.",
    "pt-BR": "Conexão salva. Use “Atualizar modelos” para descobrir os modelos ao vivo.",
  },
  modelListRefreshing: {
    "zh-CN": "Trainer 正在刷新在线模型列表。",
    "en-US": "Trainer is refreshing the live model list now.",
    "es-ES": "Trainer está actualizando ahora la lista de modelos en vivo.",
    "fr-FR": "Trainer actualise en ce moment la liste des modèles en direct.",
    "de-DE": "Trainer aktualisiert gerade die Live-Modellliste.",
    "ja-JP": "Trainer はいまライブモデルリストを更新しています。",
    "ko-KR": "Trainer가 지금 라이브 모델 목록을 새로 고치고 있습니다.",
    "pt-BR": "O Trainer está atualizando a lista de modelos ao vivo agora.",
  },
  draftModelListChecking: {
    "zh-CN": "Trainer 正在检查这份草稿连接可用的模型。",
    "en-US": "Trainer is checking the draft connection for available models.",
    "es-ES": "Trainer está comprobando los modelos disponibles en este borrador de conexión.",
    "fr-FR": "Trainer vérifie les modèles disponibles pour ce brouillon de connexion.",
    "de-DE": "Trainer prüft die verfügbaren Modelle für diesen Verbindungsentwurf.",
    "ja-JP": "Trainer はこの接続の下書きで使えるモデルを確認しています。",
    "ko-KR": "Trainer가 이 연결 초안에서 사용할 수 있는 모델을 확인하고 있습니다.",
    "pt-BR": "O Trainer está verificando os modelos disponíveis neste rascunho de conexão.",
  },

  // ---- Provider webview: switching & thinking --------------------------------
  modelIdRequired: {
    "zh-CN": "需要提供 model。",
    "en-US": "model is required.",
    "es-ES": "Se requiere model.",
    "fr-FR": "model est requis.",
    "de-DE": "model ist erforderlich.",
    "ja-JP": "model が必要です。",
    "ko-KR": "model이 필요합니다.",
    "pt-BR": "model é obrigatório.",
  },
  saveProviderBeforeSwitchModels: {
    "zh-CN": "请先保存连接，再切换模型。",
    "en-US": "Save a provider before switching models.",
    "es-ES": "Guarda la conexión antes de cambiar de modelo.",
    "fr-FR": "Enregistrez la connexion avant de changer de modèle.",
    "de-DE": "Speichern Sie die Verbindung, bevor Sie das Modell wechseln.",
    "ja-JP": "モデルを切り替える前に接続を保存してください。",
    "ko-KR": "모델을 전환하기 전에 연결을 저장하세요.",
    "pt-BR": "Salve a conexão antes de trocar de modelo.",
  },
  thinkingModeRequired: {
    "zh-CN": "需要选择一种思考模式。",
    "en-US": "A thinking mode is required.",
    "es-ES": "Se requiere un modo de razonamiento.",
    "fr-FR": "Un mode de réflexion est requis.",
    "de-DE": "Ein Denkmodus ist erforderlich.",
    "ja-JP": "思考モードが必要です。",
    "ko-KR": "사고 모드가 필요합니다.",
    "pt-BR": "É necessário um modo de raciocínio.",
  },
  saveProviderBeforeThinking: {
    "zh-CN": "请先保存连接，再调整思考设置。",
    "en-US": "Save a provider before adjusting thinking.",
    "es-ES": "Guarda la conexión antes de ajustar el razonamiento.",
    "fr-FR": "Enregistrez la connexion avant de régler la réflexion.",
    "de-DE": "Speichern Sie die Verbindung, bevor Sie die Denk-Einstellungen anpassen.",
    "ja-JP": "思考設定を調整する前に接続を保存してください。",
    "ko-KR": "사고 설정을 조정하기 전에 연결을 저장하세요.",
    "pt-BR": "Salve a conexão antes de ajustar o raciocínio.",
  },

  // ---- Memory: refresh, feedback & authority --------------------------------
  trustRequiredRefreshMemory: {
    "zh-CN": "需要信任当前工作区，才能刷新记忆。",
    "en-US": "Workspace trust is required to refresh memory.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para actualizar la memoria.",
    "fr-FR": "La confiance de l’espace de travail est requise pour actualiser la mémoire.",
    "de-DE": "Zum Aktualisieren des Speichers muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "メモリを更新するにはワークスペースを信頼する必要があります。",
    "ko-KR": "메모리를 새로 고치려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para atualizar a memória.",
  },
  memoryChangedWhileRefreshing: {
    "zh-CN": "刷新记忆期间 Trainer 数据发生了变化。",
    "en-US": "Trainer data changed while refreshing memory.",
    "es-ES": "Los datos de Trainer cambiaron mientras se actualizaba la memoria.",
    "fr-FR": "Les données Trainer ont changé pendant l’actualisation de la mémoire.",
    "de-DE": "Die Trainer-Daten haben sich beim Aktualisieren des Speichers geändert.",
    "ja-JP": "メモリの更新中に Trainer のデータが変わりました。",
    "ko-KR": "메모리를 새로 고치는 동안 Trainer 데이터가 변경되었습니다.",
    "pt-BR": "Os dados do Trainer mudaram enquanto a memória era atualizada.",
  },
  memoryRefreshed: {
    "zh-CN": "Trainer 记忆已刷新。",
    "en-US": "Trainer memory refreshed.",
    "es-ES": "Memoria de Trainer actualizada.",
    "fr-FR": "Mémoire Trainer actualisée.",
    "de-DE": "Trainer-Speicher aktualisiert.",
    "ja-JP": "Trainer のメモリを更新しました。",
    "ko-KR": "Trainer 메모리를 새로 고쳤습니다.",
    "pt-BR": "Memória do Trainer atualizada.",
  },
  trustRequiredRefreshAuthority: {
    "zh-CN": "需要信任当前工作区，才能刷新工作区权限。",
    "en-US": "Workspace trust is required to refresh workspace authority.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para actualizar los permisos del espacio de trabajo.",
    "fr-FR":
      "La confiance de l’espace de travail est requise pour actualiser les droits de l’espace de travail.",
    "de-DE":
      "Zum Aktualisieren der Arbeitsbereichs-Berechtigungen muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "ワークスペースの権限を更新するにはワークスペースを信頼する必要があります。",
    "ko-KR": "작업 영역 권한을 새로 고치려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR":
      "É necessário confiar no espaço de trabalho para atualizar as permissões do espaço de trabalho.",
  },
  workspaceChangedWhileRefreshingAuthority: {
    "zh-CN": "刷新权限期间工作区发生了变化。",
    "en-US": "Workspace changed while refreshing authority.",
    "es-ES": "El espacio de trabajo cambió mientras se actualizaban los permisos.",
    "fr-FR": "L’espace de travail a changé pendant l’actualisation des droits.",
    "de-DE": "Der Arbeitsbereich hat sich beim Aktualisieren der Berechtigungen geändert.",
    "ja-JP": "権限の更新中にワークスペースが変わりました。",
    "ko-KR": "권한을 새로 고치는 동안 작업 영역이 변경되었습니다.",
    "pt-BR": "O espaço de trabalho mudou enquanto as permissões eram atualizadas.",
  },
  workspaceAuthorityRefreshed: {
    "zh-CN": "工作区权限已刷新。",
    "en-US": "Workspace authority refreshed.",
    "es-ES": "Permisos del espacio de trabajo actualizados.",
    "fr-FR": "Droits de l’espace de travail actualisés.",
    "de-DE": "Arbeitsbereichs-Berechtigungen aktualisiert.",
    "ja-JP": "ワークスペースの権限を更新しました。",
    "ko-KR": "작업 영역 권한을 새로 고쳤습니다.",
    "pt-BR": "Permissões do espaço de trabalho atualizadas.",
  },

  // ---- Memory: governed restore ----------------------------------------------
  trustRequiredRestoreGovernedState: {
    "zh-CN": "需要信任当前工作区，才能恢复受管的 Trainer 状态。",
    "en-US": "Workspace trust is required to restore governed Trainer state.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para restaurar el estado gestionado de Trainer.",
    "fr-FR":
      "La confiance de l’espace de travail est requise pour restaurer l’état géré de Trainer.",
    "de-DE":
      "Zum Wiederherstellen des verwalteten Trainer-Zustands muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "管理対象の Trainer 状態を復元するにはワークスペースを信頼する必要があります。",
    "ko-KR": "관리되는 Trainer 상태를 복원하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para restaurar o estado gerenciado do Trainer.",
  },
  dataChangedWhileRestoring: {
    "zh-CN": "恢复期间 Trainer 数据发生了变化。请重新打开恢复操作。",
    "en-US": "Trainer data changed while restoring. Reopen the restore action.",
    "es-ES": "Los datos de Trainer cambiaron durante la restauración. Vuelve a abrir la acción de restauración.",
    "fr-FR": "Les données Trainer ont changé pendant la restauration. Rouvrez l’action de restauration.",
    "de-DE":
      "Die Trainer-Daten haben sich während der Wiederherstellung geändert. Öffnen Sie die Wiederherstellungsaktion erneut.",
    "ja-JP": "復元中に Trainer のデータが変わりました。復元操作を開き直してください。",
    "ko-KR": "복원하는 동안 Trainer 데이터가 변경되었습니다. 복원 작업을 다시 열어 주세요.",
    "pt-BR": "Os dados do Trainer mudaram durante a restauração. Reabra a ação de restauração.",
  },
  trainingStateRestored: {
    "zh-CN": "训练状态已从权威记忆摘要中恢复。",
    "en-US": "Training state restored from the authoritative memory summary.",
    "es-ES": "Estado de entrenamiento restaurado desde el resumen de memoria autoritativo.",
    "fr-FR": "État d’entraînement restauré depuis le résumé de mémoire faisant autorité.",
    "de-DE": "Trainingszustand aus der maßgeblichen Speicherzusammenfassung wiederhergestellt.",
    "ja-JP": "正式なメモリサマリーから学習状態を復元しました。",
    "ko-KR": "권위 있는 메모리 요약에서 학습 상태를 복원했습니다.",
    "pt-BR": "Estado de treinamento restaurado a partir do resumo de memória oficial.",
  },
  trustRequiredRestoreWorkbenchView: {
    "zh-CN": "需要信任当前工作区，才能恢复 Trainer 工作台视图。",
    "en-US": "Workspace trust is required to restore the Trainer workbench view.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para restaurar la vista del banco de trabajo de Trainer.",
    "fr-FR":
      "La confiance de l’espace de travail est requise pour restaurer la vue de l’établi Trainer.",
    "de-DE":
      "Zum Wiederherstellen der Trainer-Workbench-Ansicht muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "Trainer ワークスペースビューを復元するにはワークスペースを信頼する必要があります。",
    "ko-KR": "Trainer 워크벤치 뷰를 복원하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para restaurar a visão do Trainer.",
  },
  noGovernedRestoreHistory: {
    "zh-CN": "所请求的训练资源没有可用的受管恢复历史。",
    "en-US": "No governed restore history is available for the requested training asset.",
    "es-ES": "No hay historial de restauración gestionada para el recurso de entrenamiento solicitado.",
    "fr-FR":
      "Aucun historique de restauration géré n’est disponible pour la ressource d’entraînement demandée.",
    "de-DE":
      "Für die angeforderte Trainingsressource ist kein verwalteter Wiederherstellungsverlauf verfügbar.",
    "ja-JP": "要求された学習アセットには管理対象の復元履歴がありません。",
    "ko-KR": "요청한 학습 자산에 사용할 수 있는 관리 복원 기록이 없습니다.",
    "pt-BR": "Não há histórico de restauração gerenciado para o recurso de treinamento solicitado.",
  },
  workbenchViewRestored: {
    "zh-CN": "Trainer 已从权威状态恢复所请求的工作台视图。",
    "en-US": "Trainer restored the requested workbench view from authoritative state.",
    "es-ES": "Trainer restauró la vista del banco de trabajo solicitada desde el estado autoritativo.",
    "fr-FR": "Trainer a restauré la vue d’établi demandée depuis l’état faisant autorité.",
    "de-DE": "Trainer hat die angeforderte Workbench-Ansicht aus dem maßgeblichen Zustand wiederhergestellt.",
    "ja-JP": "Trainer は正式な状態から要求されたワークベンチビューを復元しました。",
    "ko-KR": "Trainer가 권위 있는 상태에서 요청한 워크벤치 뷰를 복원했습니다.",
    "pt-BR": "O Trainer restaurou a visão do workbench solicitada a partir do estado oficial.",
  },

  // ---- Memory: personal profile, memory items & identity files ----------------
  trustRequiredUpdateCoachingProfile: {
    "zh-CN": "需要信任当前工作区，才能更新你的教练档案。",
    "en-US": "Workspace trust is required to update your coaching profile.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para actualizar tu perfil de coaching.",
    "fr-FR": "La confiance de l’espace de travail est requise pour mettre à jour votre profil de coaching.",
    "de-DE": "Zum Aktualisieren Ihres Coaching-Profils muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "指導プロファイルを更新するにはワークスペースを信頼する必要があります。",
    "ko-KR": "코칭 프로필을 업데이트하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para atualizar seu perfil de coaching.",
  },
  trustRequiredUpdatePersonalMemory: {
    "zh-CN": "需要信任当前工作区，才能更新个人记忆。",
    "en-US": "Workspace trust is required to update personal memory.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para actualizar la memoria personal.",
    "fr-FR": "La confiance de l’espace de travail est requise pour mettre à jour la mémoire personnelle.",
    "de-DE": "Zum Aktualisieren des persönlichen Speichers muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "個人メモリを更新するにはワークスペースを信頼する必要があります。",
    "ko-KR": "개인 기억을 업데이트하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para atualizar a memória pessoal.",
  },
  trustRequiredSavePersonalMemory: {
    "zh-CN": "需要信任当前工作区，才能保存个人记忆。",
    "en-US": "Workspace trust is required to save personal memory.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para guardar la memoria personal.",
    "fr-FR": "La confiance de l’espace de travail est requise pour enregistrer la mémoire personnelle.",
    "de-DE": "Zum Speichern des persönlichen Speichers muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "個人メモリを保存するにはワークスペースを信頼する必要があります。",
    "ko-KR": "개인 기억을 저장하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para salvar a memória pessoal.",
  },
  trustRequiredSavePersonalSkills: {
    "zh-CN": "需要信任当前工作区，才能保存个人技能。",
    "en-US": "Workspace trust is required to save personal skills.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para guardar las habilidades personales.",
    "fr-FR": "La confiance de l’espace de travail est requise pour enregistrer les compétences personnelles.",
    "de-DE": "Zum Speichern der persönlichen Fähigkeiten muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "個人スキルを設定するにはワークスペースを信頼する必要があります。",
    "ko-KR": "개인 스킬을 저장하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para salvar as habilidades pessoais.",
  },
  trustRequiredConfirmPersonalMemory: {
    "zh-CN": "需要信任当前工作区，才能确认个人记忆。",
    "en-US": "Workspace trust is required to confirm personal memory.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para confirmar la memoria personal.",
    "fr-FR": "La confiance de l’espace de travail est requise pour confirmer la mémoire personnelle.",
    "de-DE": "Zum Bestätigen des persönlichen Speichers muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "個人メモリを確認するにはワークスペースを信頼する必要があります。",
    "ko-KR": "개인 기억을 확인하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para confirmar a memória pessoal.",
  },
  trustRequiredDeletePersonalMemory: {
    "zh-CN": "需要信任当前工作区，才能删除个人记忆。",
    "en-US": "Workspace trust is required to delete personal memory.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para eliminar la memoria personal.",
    "fr-FR": "La confiance de l’espace de travail est requise pour supprimer la mémoire personnelle.",
    "de-DE": "Zum Löschen des persönlichen Speichers muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "個人メモリを削除するにはワークスペースを信頼する必要があります。",
    "ko-KR": "개인 기억을 삭제하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para excluir a memória pessoal.",
  },
  trustRequiredRefreshIdentityFiles: {
    "zh-CN": "需要信任当前工作区，才能刷新身份与规则文件。",
    "en-US": "Workspace trust is required to refresh identity files.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para actualizar los archivos de identidad.",
    "fr-FR": "La confiance de l’espace de travail est requise pour actualiser les fichiers d’identité.",
    "de-DE": "Zum Aktualisieren der Identitätsdateien muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "アイデンティティファイルを更新するにはワークスペースを信頼する必要があります。",
    "ko-KR": "정체성 파일을 새로 고치려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para atualizar os arquivos de identidade.",
  },
  trustRequiredSaveSoulFile: {
    "zh-CN": "需要信任当前工作区，才能保存 SOUL.md。",
    "en-US": "Workspace trust is required to save SOUL.md.",
    "es-ES": "Se requiere confiar en el espacio de trabajo para guardar SOUL.md.",
    "fr-FR": "La confiance de l’espace de travail est requise pour enregistrer SOUL.md.",
    "de-DE": "Zum Speichern von SOUL.md muss dem Arbeitsbereich vertraut werden.",
    "ja-JP": "SOUL.md を保存するにはワークスペースを信頼する必要があります。",
    "ko-KR": "SOUL.md를 저장하려면 작업 영역을 신뢰해야 합니다.",
    "pt-BR": "É necessário confiar no espaço de trabalho para salvar o SOUL.md.",
  },
  memoryItemIdRequired: {
    "zh-CN": "需要提供记忆条目 id。",
    "en-US": "Memory item id is required.",
    "es-ES": "Se requiere el id del elemento de memoria.",
    "fr-FR": "L’identifiant de l’élément de mémoire est requis.",
    "de-DE": "Die ID des Speichereintrags ist erforderlich.",
    "ja-JP": "メモリエントリの id が必要です。",
    "ko-KR": "메모리 항목 id가 필요합니다.",
    "pt-BR": "É necessário o id do item de memória.",
  },
  // ---- Provider model policy ------------------------------------------------
  providerModelPolicyBlocked: {
    "zh-CN": "模型“{model}”已被这个连接禁用。请选择其他模型，或把它从禁用模型列表中移除。",
    "en-US": "Model '{model}' is blocked for this connection. Choose another model, or remove it from the blocked-model list.",
    "es-ES": "El modelo “{model}” está bloqueado para esta conexión. Elige otro modelo o quítalo de la lista de modelos bloqueados.",
    "fr-FR": "Le modèle « {model} » est bloqué pour cette connexion. Choisissez un autre modèle, ou retirez-le de la liste des modèles bloqués.",
    "de-DE": "Das Modell „{model}“ ist für diese Verbindung gesperrt. Wählen Sie ein anderes Modell oder entfernen Sie es aus der Liste der gesperrten Modelle.",
    "ja-JP": "モデル「{model}」はこの接続ではブロックされています。別のモデルを選ぶか、ブロックされたモデルの一覧から削除してください。",
    "ko-KR": "모델 “{model}”은(는) 이 연결에서 차단되었습니다. 다른 모델을 선택하거나 차단된 모델 목록에서 제거하세요.",
    "pt-BR": "O modelo “{model}” está bloqueado para esta conexão. Escolha outro modelo ou remova-o da lista de modelos bloqueados.",
  },
  providerModelPolicyNotEnabled: {
    "zh-CN": "模型“{model}”尚未在这个连接上启用。请从允许列表中选择一个模型，或把它加入该列表。",
    "en-US": "Model '{model}' is not enabled for this connection. Choose a model from the allowed list, or add it there.",
    "es-ES": "El modelo “{model}” no está habilitado para esta conexión. Elige un modelo de la lista permitida o añádelo a ella.",
    "fr-FR": "Le modèle « {model} » n’est pas activé pour cette connexion. Choisissez un modèle dans la liste autorisée, ou ajoutez-le à celle-ci.",
    "de-DE": "Das Modell „{model}“ ist für diese Verbindung nicht freigegeben. Wählen Sie ein Modell aus der erlaubten Liste oder fügen Sie es hinzu.",
    "ja-JP": "モデル「{model}」はこの接続では有効になっていません。許可リストからモデルを選ぶか、そのリストに追加してください。",
    "ko-KR": "모델 “{model}”은(는) 이 연결에서 아직 활성화되지 않았습니다. 허용 목록에서 모델을 선택하거나 그 목록에 추가하세요.",
    "pt-BR": "O modelo “{model}” não está habilitado para esta conexão. Escolha um modelo da lista permitida ou adicione-o a ela.",
  },
  providerModelPolicyChooseModel: {
    "zh-CN": "请先选择一个模型再继续。",
    "en-US": "Choose a model before continuing.",
    "es-ES": "Elige un modelo antes de continuar.",
    "fr-FR": "Choisissez un modèle avant de continuer.",
    "de-DE": "Wählen Sie ein Modell aus, bevor Sie fortfahren.",
    "ja-JP": "続行する前にモデルを選択してください。",
    "ko-KR": "계속하기 전에 모델을 선택하세요.",
    "pt-BR": "Escolha um modelo antes de continuar.",
  },
  providerModelPolicySavedConnectionUnchanged: {
    "zh-CN": "Trainer 没有改动已保存的连接。",
    "en-US": "Trainer did not change the saved connection.",
    "es-ES": "Trainer no cambió la conexión guardada.",
    "fr-FR": "Trainer n’a pas modifié la connexion enregistrée.",
    "de-DE": "Trainer hat die gespeicherte Verbindung nicht geändert.",
    "ja-JP": "Trainer は保存済みの接続を変更しませんでした。",
    "ko-KR": "Trainer가 저장된 연결을 변경하지 않았습니다.",
    "pt-BR": "O Trainer não alterou a conexão salva.",
  },
  providerModelPolicyYourConnectionUnchanged: {
    "zh-CN": "你已保存的连接没有被改动。",
    "en-US": "Your saved connection was not changed.",
    "es-ES": "Tu conexión guardada no se modificó.",
    "fr-FR": "Votre connexion enregistrée n’a pas été modifiée.",
    "de-DE": "Ihre gespeicherte Verbindung wurde nicht geändert.",
    "ja-JP": "保存済みの接続は変更されていません。",
    "ko-KR": "저장된 연결은 변경되지 않았습니다.",
    "pt-BR": "Sua conexão salva não foi alterada.",
  },
  providerTestSavedConnectionUnchanged: {
    "zh-CN": "你已保存的连接没有被改动。",
    "en-US": "Your saved connection was not changed.",
    "es-ES": "Tu conexión guardada no se modificó.",
    "fr-FR": "Votre connexion enregistrée n’a pas été modifiée.",
    "de-DE": "Ihre gespeicherte Verbindung wurde nicht geändert.",
    "ja-JP": "保存済みの接続は変更されていません。",
    "ko-KR": "저장된 연결은 변경되지 않았습니다.",
    "pt-BR": "Sua conexão salva não foi alterada.",
  },
  providerModelPolicyNoConnectionCheck: {
    "zh-CN": "Trainer 没有运行连接检查。",
    "en-US": "Trainer did not run the connection check.",
    "es-ES": "Trainer no ejecutó la comprobación de la conexión.",
    "fr-FR": "Trainer n’a pas effectué le test de connexion.",
    "de-DE": "Trainer hat den Verbindungstest nicht ausgeführt.",
    "ja-JP": "Trainer は接続チェックを実行しませんでした。",
    "ko-KR": "Trainer가 연결 검사를 실행하지 않았습니다.",
    "pt-BR": "O Trainer não executou a verificação de conexão.",
  },
  providerModelPolicyKeptConnectionActive: {
    "zh-CN": "Trainer 保留了当前正在使用的连接。",
    "en-US": "Trainer kept the current connection active.",
    "es-ES": "Trainer mantuvo activa la conexión actual.",
    "fr-FR": "Trainer a conservé la connexion active actuelle.",
    "de-DE": "Trainer hat die aktuelle Verbindung aktiv beibehalten.",
    "ja-JP": "Trainer は現在の接続を有効のまま残しました。",
    "ko-KR": "Trainer가 현재 연결을 그대로 유지했습니다.",
    "pt-BR": "O Trainer manteve a conexão atual ativa.",
  },
  providerModelPolicyRestoredPreviousConnection: {
    "zh-CN": "Trainer 恢复了你之前的连接。切换这个连接之前，请先选择另一个模型。",
    "en-US": "Trainer restored your previous connection. Choose another model before switching this connection.",
    "es-ES": "Trainer restauró tu conexión anterior. Elige otro modelo antes de cambiar esta conexión.",
    "fr-FR": "Trainer a restauré votre connexion précédente. Choisissez un autre modèle avant de changer cette connexion.",
    "de-DE": "Trainer hat Ihre vorherige Verbindung wiederhergestellt. Wählen Sie ein anderes Modell aus, bevor Sie diese Verbindung wechseln.",
    "ja-JP": "Trainer は以前の接続を復元しました。この接続を切り替える前に別のモデルを選んでください。",
    "ko-KR": "Trainer가 이전 연결을 복원했습니다. 이 연결을 전환하기 전에 다른 모델을 선택하세요.",
    "pt-BR": "O Trainer restaurou sua conexão anterior. Escolha outro modelo antes de mudar esta conexão.",
  },
  providerModelPolicySwitchIncomplete: {
    "zh-CN": "Trainer 没能完成切换。使用这个连接之前，请先选择另一个模型。",
    "en-US": "Trainer could not finish the switch. Choose another model before using this connection.",
    "es-ES": "Trainer no pudo completar el cambio. Elige otro modelo antes de usar esta conexión.",
    "fr-FR": "Trainer n’a pas pu terminer le changement. Choisissez un autre modèle avant d’utiliser cette connexion.",
    "de-DE": "Trainer konnte den Wechsel nicht abschließen. Wählen Sie ein anderes Modell aus, bevor Sie diese Verbindung verwenden.",
    "ja-JP": "Trainer は切り替えを完了できませんでした。この接続を使う前に別のモデルを選んでください。",
    "ko-KR": "Trainer가 전환을 완료하지 못했습니다. 이 연결을 사용하기 전에 다른 모델을 선택하세요.",
    "pt-BR": "O Trainer não conseguiu concluir a troca. Escolha outro modelo antes de usar esta conexão.",
  },
  providerModelPolicyNoDiagnostics: {
    "zh-CN": "Trainer 没有对这个连接运行诊断。",
    "en-US": "Trainer did not run diagnostics for this connection.",
    "es-ES": "Trainer no ejecutó el diagnóstico de esta conexión.",
    "fr-FR": "Trainer n’a pas exécuté le diagnostic de cette connexion.",
    "de-DE": "Trainer hat die Diagnose für diese Verbindung nicht ausgeführt.",
    "ja-JP": "Trainer はこの接続の診断を実行しませんでした。",
    "ko-KR": "Trainer가 이 연결에 대한 진단을 실행하지 않았습니다.",
    "pt-BR": "O Trainer não executou o diagnóstico desta conexão.",
  },
  providerModelPolicyNoNewConnection: {
    "zh-CN": "Trainer 没有创建或切换到新的连接。",
    "en-US": "Trainer did not create or switch to a new connection.",
    "es-ES": "Trainer no creó ni cambió a una conexión nueva.",
    "fr-FR": "Trainer n’a pas créé de nouvelle connexion ni changé de connexion.",
    "de-DE": "Trainer hat keine neue Verbindung erstellt und nicht zu ihr gewechselt.",
    "ja-JP": "Trainer は新しい接続を作成も切り替えもしませんでした。",
    "ko-KR": "Trainer가 새 연결을 만들거나 전환하지 않았습니다.",
    "pt-BR": "O Trainer não criou nem mudou para uma nova conexão.",
  },
  providerModelPolicyConnectionNotSaved: {
    "zh-CN": "这个连接没有被保存，你现有的连接也没有被改动。",
    "en-US": "This connection was not saved, and your existing connection was not changed.",
    "es-ES": "Esta conexión no se guardó y tu conexión existente no se modificó.",
    "fr-FR": "Cette connexion n’a pas été enregistrée, et votre connexion existante n’a pas été modifiée.",
    "de-DE": "Diese Verbindung wurde nicht gespeichert, und Ihre bestehende Verbindung wurde nicht geändert.",
    "ja-JP": "この接続は保存されず、既存の接続も変更されていません。",
    "ko-KR": "이 연결은 저장되지 않았고, 기존 연결도 변경되지 않았습니다.",
    "pt-BR": "Esta conexão não foi salva e sua conexão existente não foi alterada.",
  },
  providerModelPolicyKeptCurrentModel: {
    "zh-CN": "Trainer 保留了你当前的模型，没有改动这个连接。",
    "en-US": "Trainer kept your current model and did not change the connection.",
    "es-ES": "Trainer mantuvo tu modelo actual y no cambió la conexión.",
    "fr-FR": "Trainer a conservé votre modèle actuel et n’a pas modifié la connexion.",
    "de-DE": "Trainer hat Ihr aktuelles Modell beibehalten und die Verbindung nicht geändert.",
    "ja-JP": "Trainer は現在のモデルを保持し、接続も変更しませんでした。",
    "ko-KR": "Trainer가 현재 모델을 유지했고 연결은 변경하지 않았습니다.",
    "pt-BR": "O Trainer manteve seu modelo atual e não alterou a conexão.",
  },
  providerModelPolicyKeptCurrentModelShort: {
    "zh-CN": "Trainer 保留了当前的模型。",
    "en-US": "Trainer kept the current model.",
    "es-ES": "Trainer mantuvo el modelo actual.",
    "fr-FR": "Trainer a conservé le modèle actuel.",
    "de-DE": "Trainer hat das aktuelle Modell beibehalten.",
    "ja-JP": "Trainer は現在のモデルを保持しました。",
    "ko-KR": "Trainer가 현재 모델을 유지했습니다.",
    "pt-BR": "O Trainer manteve o modelo atual.",
  },
  providerModelPolicyProviderNotContacted: {
    "zh-CN": "Trainer 没有联系该服务提供方。",
    "en-US": "Trainer did not contact the provider.",
    "es-ES": "Trainer no contactó con el proveedor.",
    "fr-FR": "Trainer n’a pas contacté le fournisseur.",
    "de-DE": "Trainer hat den Anbieter nicht kontaktiert.",
    "ja-JP": "Trainer はプロバイダーに連絡しませんでした。",
    "ko-KR": "Trainer가 공급자에게 연락하지 않았습니다.",
    "pt-BR": "O Trainer não contatou o provedor.",
  },
} as const satisfies Record<string, Record<ComposerLanguage, string>>;

export type ProviderMemoryHostCopyKey = keyof typeof PROVIDER_MEMORY_HOST_COPY;

/**
 * Resolve one copy entry for `language`, falling back to `en-US`. `{name}`
 * style placeholders are replaced from `params`.
 */
export function providerMemoryHostCopy(
  language: ComposerLanguage | undefined,
  key: ProviderMemoryHostCopyKey,
  params?: Record<string, string | number>,
): string {
  const entry = PROVIDER_MEMORY_HOST_COPY[key];
  let text: string = entry[language ?? 'en-US'] ?? entry['en-US'];
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
