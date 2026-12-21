import type { ComposerLanguage } from "../../lib/types";

type ProviderSettingsLocale = {
  modelPicker: {
    currentModel: string;
    onlyCurrentModel: string;
  };
  draftKey: string;
  draftNotApplied: string;
  feedback: {
    save: { failure: string; success: string };
    refresh: { failure: string; success: string };
    test: { failure: string; needsSetup: string; success: string };
    clear: { failure: string; success: string };
    open: { failure: string; success: string };
    coach: { failure: string; restored: string; success: string };
  };
  pending: {
    save: { detail: string; title: string };
    refresh: { detail: string; title: string };
    test: { detail: string; title: string };
    clear: { detail: string; title: string };
    open: { detail: string; title: string };
  };
  menu: {
    chooseModel: string;
    currentConnection: string;
    manageModels: string;
    model: string;
    modelEntry: string;
    savedConnections: string;
    saveConnectionFirst: string;
    switchModel: string;
    switchModelWithConnection: string;
  };
};

const providerSettingsCopy: Record<ComposerLanguage, ProviderSettingsLocale> = {
  "zh-CN": {
    modelPicker: {
      currentModel: "\u5f53\u524d\u6a21\u578b",
      onlyCurrentModel: "\u6b63\u5728\u4f7f\u7528\u8fd9\u4e2a\u6a21\u578b\u3002",
    },
    draftKey: "新密钥",
    draftNotApplied: "当前仍在使用已保存的连接。保存后才会切换到这组草稿。",
    feedback: {
      save: { failure: "未能保存", success: "已保存" },
      refresh: { failure: "未能更新", success: "模型已更新" },
      test: { failure: "未能检查", needsSetup: "还差一步", success: "已检查" },
      clear: { failure: "未能清除", success: "已清除" },
      open: { failure: "未能打开", success: "已打开" },
      coach: { failure: "未能保存", restored: "已恢复默认", success: "已同步" },
    },
    pending: {
      save: { title: "正在保存", detail: "正在保存这组连接。" },
      refresh: { title: "正在查找模型", detail: "正在查看这组连接可用的模型。" },
      test: { title: "正在检查", detail: "正在检查这组连接能否使用。" },
      clear: { title: "正在清除", detail: "正在移除这组已保存的连接。" },
      open: { title: "正在打开", detail: "正在打开此项目的 Trainer 设置。" },
    },
    menu: {
      chooseModel: "选择模型",
      currentConnection: "当前连接",
      manageModels: "管理模型和连接",
      model: "模型",
      modelEntry: "模型入口",
      savedConnections: "已保存的连接",
      saveConnectionFirst: "先在设置中保存一组连接",
      switchModel: "切换模型：{model}",
      switchModelWithConnection: "切换模型：{model} · {connection}",
    },
  },
  "en-US": {
    modelPicker: {
      currentModel: "Current model",
      onlyCurrentModel: "You're using this model.",
    },
    draftKey: "New key",
    draftNotApplied: "The saved connection is still in use. Save this draft to switch.",
    feedback: {
      save: { failure: "Could not save", success: "Saved" },
      refresh: { failure: "Could not update", success: "Models updated" },
      test: { failure: "Could not check", needsSetup: "Setup needed", success: "Checked" },
      clear: { failure: "Could not clear", success: "Cleared" },
      open: { failure: "Could not open", success: "Opened" },
      coach: { failure: "Could not save", restored: "Defaults restored", success: "Synced" },
    },
    pending: {
      save: { title: "Saving", detail: "Saving this connection." },
      refresh: { title: "Finding models", detail: "Looking for models available to this connection." },
      test: { title: "Checking", detail: "Checking whether this connection can be used." },
      clear: { title: "Clearing", detail: "Removing this saved connection." },
      open: { title: "Opening", detail: "Opening Trainer settings for this project." },
    },
    menu: {
      chooseModel: "Choose model",
      currentConnection: "Current connection",
      manageModels: "Manage models and connections",
      model: "Model",
      modelEntry: "Model picker",
      savedConnections: "Saved connections",
      saveConnectionFirst: "Save a connection in Settings first",
      switchModel: "Switch model: {model}",
      switchModelWithConnection: "Switch model: {model} · {connection}",
    },
  },
  "es-ES": {
    modelPicker: {
      currentModel: "Modelo actual",
      onlyCurrentModel: "Est\u00e1s usando este modelo.",
    },
    draftKey: "Nueva clave",
    draftNotApplied: "La conexión guardada sigue en uso. Guarda este borrador para cambiarla.",
    feedback: {
      save: { failure: "No se pudo guardar", success: "Guardado" },
      refresh: { failure: "No se pudo actualizar", success: "Modelos actualizados" },
      test: { failure: "No se pudo comprobar", needsSetup: "Falta configurar", success: "Comprobado" },
      clear: { failure: "No se pudo borrar", success: "Borrado" },
      open: { failure: "No se pudo abrir", success: "Abierto" },
      coach: { failure: "No se pudo guardar", restored: "Valores restaurados", success: "Sincronizado" },
    },
    pending: {
      save: { title: "Guardando", detail: "Guardando esta conexión." },
      refresh: { title: "Buscando modelos", detail: "Buscando modelos para esta conexión." },
      test: { title: "Comprobando", detail: "Comprobando si esta conexión se puede usar." },
      clear: { title: "Borrando", detail: "Eliminando esta conexión guardada." },
      open: { title: "Abriendo", detail: "Abriendo los ajustes de Trainer para este proyecto." },
    },
    menu: {
      chooseModel: "Elegir modelo",
      currentConnection: "Conexión actual",
      manageModels: "Gestionar modelos y conexiones",
      model: "Modelo",
      modelEntry: "Selector de modelo",
      savedConnections: "Conexiones guardadas",
      saveConnectionFirst: "Guarda primero una conexión en Ajustes",
      switchModel: "Cambiar modelo: {model}",
      switchModelWithConnection: "Cambiar modelo: {model} · {connection}",
    },
  },
  "fr-FR": {
    modelPicker: {
      currentModel: "Mod\u00e8le actuel",
      onlyCurrentModel: "Vous utilisez ce mod\u00e8le.",
    },
    draftKey: "Nouvelle clé",
    draftNotApplied: "La connexion enregistrée reste utilisée. Enregistrez ce brouillon pour changer.",
    feedback: {
      save: { failure: "Enregistrement impossible", success: "Enregistré" },
      refresh: { failure: "Mise à jour impossible", success: "Modèles mis à jour" },
      test: { failure: "Vérification impossible", needsSetup: "Configuration requise", success: "Vérifié" },
      clear: { failure: "Suppression impossible", success: "Supprimé" },
      open: { failure: "Ouverture impossible", success: "Ouvert" },
      coach: { failure: "Enregistrement impossible", restored: "Réglages rétablis", success: "Synchronisé" },
    },
    pending: {
      save: { title: "Enregistrement", detail: "Enregistrement de cette connexion." },
      refresh: { title: "Recherche de modèles", detail: "Recherche des modèles pour cette connexion." },
      test: { title: "Vérification", detail: "Vérification de l'utilisation de cette connexion." },
      clear: { title: "Suppression", detail: "Suppression de cette connexion enregistrée." },
      open: { title: "Ouverture", detail: "Ouverture des réglages Trainer pour ce projet." },
    },
    menu: {
      chooseModel: "Choisir un modèle",
      currentConnection: "Connexion actuelle",
      manageModels: "Gérer les modèles et connexions",
      model: "Modèle",
      modelEntry: "Sélecteur de modèle",
      savedConnections: "Connexions enregistrées",
      saveConnectionFirst: "Enregistrez d'abord une connexion dans Réglages",
      switchModel: "Changer de modèle : {model}",
      switchModelWithConnection: "Changer de modèle : {model} · {connection}",
    },
  },
  "de-DE": {
    modelPicker: {
      currentModel: "Aktuelles Modell",
      onlyCurrentModel: "Dieses Modell wird gerade verwendet.",
    },
    draftKey: "Neuer Schlüssel",
    draftNotApplied: "Die gespeicherte Verbindung wird weiter verwendet. Speichere diesen Entwurf zum Wechseln.",
    feedback: {
      save: { failure: "Speichern nicht möglich", success: "Gespeichert" },
      refresh: { failure: "Aktualisierung nicht möglich", success: "Modelle aktualisiert" },
      test: { failure: "Prüfung nicht möglich", needsSetup: "Einrichtung nötig", success: "Geprüft" },
      clear: { failure: "Löschen nicht möglich", success: "Gelöscht" },
      open: { failure: "Öffnen nicht möglich", success: "Geöffnet" },
      coach: { failure: "Speichern nicht möglich", restored: "Standards wiederhergestellt", success: "Synchronisiert" },
    },
    pending: {
      save: { title: "Speichern", detail: "Diese Verbindung wird gespeichert." },
      refresh: { title: "Modelle suchen", detail: "Modelle für diese Verbindung werden gesucht." },
      test: { title: "Prüfen", detail: "Es wird geprüft, ob diese Verbindung funktioniert." },
      clear: { title: "Löschen", detail: "Diese gespeicherte Verbindung wird entfernt." },
      open: { title: "Öffnen", detail: "Trainer-Einstellungen für dieses Projekt werden geöffnet." },
    },
    menu: {
      chooseModel: "Modell wählen",
      currentConnection: "Aktuelle Verbindung",
      manageModels: "Modelle und Verbindungen verwalten",
      model: "Modell",
      modelEntry: "Modellauswahl",
      savedConnections: "Gespeicherte Verbindungen",
      saveConnectionFirst: "Speichere zuerst eine Verbindung in Einstellungen",
      switchModel: "Modell wechseln: {model}",
      switchModelWithConnection: "Modell wechseln: {model} · {connection}",
    },
  },
  "ja-JP": {
    modelPicker: {
      currentModel: "\u73fe\u5728\u306e\u30e2\u30c7\u30eb",
      onlyCurrentModel: "\u3053\u306e\u30e2\u30c7\u30eb\u3092\u4f7f\u7528\u4e2d\u3067\u3059\u3002",
    },
    draftKey: "新しいキー",
    draftNotApplied: "保存済みの接続を使用中です。この下書きを保存すると切り替わります。",
    feedback: {
      save: { failure: "保存できませんでした", success: "保存しました" },
      refresh: { failure: "更新できませんでした", success: "モデルを更新しました" },
      test: { failure: "確認できませんでした", needsSetup: "設定が必要です", success: "確認しました" },
      clear: { failure: "削除できませんでした", success: "削除しました" },
      open: { failure: "開けませんでした", success: "開きました" },
      coach: { failure: "保存できませんでした", restored: "初期設定に戻しました", success: "同期しました" },
    },
    pending: {
      save: { title: "保存中", detail: "この接続を保存しています。" },
      refresh: { title: "モデルを探しています", detail: "この接続で使えるモデルを確認しています。" },
      test: { title: "確認中", detail: "この接続を使えるか確認しています。" },
      clear: { title: "削除中", detail: "この保存済み接続を削除しています。" },
      open: { title: "開いています", detail: "このプロジェクトの Trainer 設定を開いています。" },
    },
    menu: {
      chooseModel: "モデルを選ぶ",
      currentConnection: "現在の接続",
      manageModels: "モデルと接続を管理",
      model: "モデル",
      modelEntry: "モデルの選択",
      savedConnections: "保存済みの接続",
      saveConnectionFirst: "先に設定で接続を保存してください",
      switchModel: "モデルを切り替え: {model}",
      switchModelWithConnection: "モデルを切り替え: {model} · {connection}",
    },
  },
  "ko-KR": {
    modelPicker: {
      currentModel: "\ud604\uc7ac \ubaa8\ub378",
      onlyCurrentModel: "\ud604\uc7ac \uc774 \ubaa8\ub378\uc744 \uc0ac\uc6a9 \uc911\uc785\ub2c8\ub2e4.",
    },
    draftKey: "새 키",
    draftNotApplied: "저장된 연결을 계속 사용 중입니다. 이 초안을 저장하면 전환됩니다.",
    feedback: {
      save: { failure: "저장할 수 없어요", success: "저장했어요" },
      refresh: { failure: "업데이트할 수 없어요", success: "모델을 업데이트했어요" },
      test: { failure: "확인할 수 없어요", needsSetup: "설정이 더 필요해요", success: "확인했어요" },
      clear: { failure: "지울 수 없어요", success: "지웠어요" },
      open: { failure: "열 수 없어요", success: "열었어요" },
      coach: { failure: "저장할 수 없어요", restored: "기본값으로 되돌렸어요", success: "동기화했어요" },
    },
    pending: {
      save: { title: "저장 중", detail: "이 연결을 저장하고 있어요." },
      refresh: { title: "모델을 찾는 중", detail: "이 연결에서 쓸 수 있는 모델을 찾고 있어요." },
      test: { title: "확인 중", detail: "이 연결을 사용할 수 있는지 확인하고 있어요." },
      clear: { title: "지우는 중", detail: "저장된 이 연결을 지우고 있어요." },
      open: { title: "여는 중", detail: "이 프로젝트의 Trainer 설정을 열고 있어요." },
    },
    menu: {
      chooseModel: "모델 선택",
      currentConnection: "현재 연결",
      manageModels: "모델과 연결 관리",
      model: "모델",
      modelEntry: "모델 선택기",
      savedConnections: "저장된 연결",
      saveConnectionFirst: "먼저 설정에서 연결을 저장하세요",
      switchModel: "모델 전환: {model}",
      switchModelWithConnection: "모델 전환: {model} · {connection}",
    },
  },
  "pt-BR": {
    modelPicker: {
      currentModel: "Modelo atual",
      onlyCurrentModel: "Este modelo est\u00e1 em uso.",
    },
    draftKey: "Nova chave",
    draftNotApplied: "A conexão salva continua em uso. Salve este rascunho para trocar.",
    feedback: {
      save: { failure: "Não foi possível salvar", success: "Salvo" },
      refresh: { failure: "Não foi possível atualizar", success: "Modelos atualizados" },
      test: { failure: "Não foi possível verificar", needsSetup: "Falta configurar", success: "Verificado" },
      clear: { failure: "Não foi possível limpar", success: "Limpo" },
      open: { failure: "Não foi possível abrir", success: "Aberto" },
      coach: { failure: "Não foi possível salvar", restored: "Padrões restaurados", success: "Sincronizado" },
    },
    pending: {
      save: { title: "Salvando", detail: "Salvando esta conexão." },
      refresh: { title: "Buscando modelos", detail: "Buscando modelos para esta conexão." },
      test: { title: "Verificando", detail: "Verificando se esta conexão pode ser usada." },
      clear: { title: "Limpando", detail: "Removendo esta conexão salva." },
      open: { title: "Abrindo", detail: "Abrindo as configurações do Trainer deste projeto." },
    },
    menu: {
      chooseModel: "Escolher modelo",
      currentConnection: "Conexão atual",
      manageModels: "Gerenciar modelos e conexões",
      model: "Modelo",
      modelEntry: "Seletor de modelo",
      savedConnections: "Conexões salvas",
      saveConnectionFirst: "Salve primeiro uma conexão em Configurações",
      switchModel: "Trocar modelo: {model}",
      switchModelWithConnection: "Trocar modelo: {model} · {connection}",
    },
  },
};

export function providerSettingsLocale(language: ComposerLanguage): ProviderSettingsLocale {
  return providerSettingsCopy[language] ?? providerSettingsCopy["en-US"];
}
