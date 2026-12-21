import type { ComposerLanguage } from "../types";

export interface SidePanelBridgeCopy {
  connectInVsCode: string;
  openedSettingsInVsCode: string;
  notConnected: string;
  unsupportedTrainingInBrowser: string;
  unsupportedActionInBrowser: string;
  branchUnavailable: string;
  streamFailed: string;
  streamInterrupted: string;
  sidecarVersionMismatch: string;
}

export const SIDEPANEL_BRIDGE_COPY: Record<ComposerLanguage, SidePanelBridgeCopy> = {
  "zh-CN": {
    connectInVsCode: "请先在 VS Code 中打开 Trainer 完成连接。",
    openedSettingsInVsCode: "已在 VS Code 中打开 Trainer 设置以管理模型连接与工作区。",
    notConnected: "尚未连接到 VS Code，请先在 VS Code 中打开 Trainer。",
    unsupportedTrainingInBrowser: "此练习操作需要在 VS Code 中完成并验证结果，当前未保存。请切回 VS Code 继续。",
    unsupportedActionInBrowser: "此操作需要在 VS Code 中完成，请切回 VS Code 继续。",
    branchUnavailable: "这条支线没有开成：请等当前回复结束，或稍后再试。",
    streamFailed: "回复流中断。",
    streamInterrupted: "回复在完成前中断。",
    sidecarVersionMismatch: "当前连接的本地 Trainer 服务版本与扩展（{detail}）不一致，请打开 VS Code 中的 Trainer 或更新独立服务。",
  },
  "en-US": {
    connectInVsCode: "Open Trainer in VS Code first to connect this workspace.",
    openedSettingsInVsCode: "Opened Trainer Settings in VS Code to manage model and workspace connection.",
    notConnected: "Not connected to VS Code. Open Trainer in VS Code first.",
    unsupportedTrainingInBrowser: "This practice step must be completed and verified in VS Code; nothing was saved. Continue in VS Code.",
    unsupportedActionInBrowser: "This action is only available in VS Code. Open Trainer in VS Code to continue.",
    branchUnavailable: "The side thread could not be opened: wait for the reply to finish, then try again.",
    streamFailed: "Stream failed.",
    streamInterrupted: "Stream interrupted before completion.",
    sidecarVersionMismatch: "Connected Trainer service version does not match this extension ({detail}). Open Trainer in VS Code or update the standalone service.",
  },
  "es-ES": {
    connectInVsCode: "Abre primero Trainer en VS Code para conectar este espacio de trabajo.",
    openedSettingsInVsCode: "Se abrió Ajustes de Trainer en VS Code para gestionar el modelo y el espacio de trabajo.",
    notConnected: "Sin conexión con VS Code. Abre primero Trainer en VS Code.",
    unsupportedTrainingInBrowser: "Este paso de práctica debe completarse y verificarse en VS Code; no se guardó nada. Continúa en VS Code.",
    unsupportedActionInBrowser: "Esta acción solo está disponible en VS Code. Abre Trainer en VS Code para continuar.",
    branchUnavailable: "No se pudo abrir el hilo aparte: espera a que termine la respuesta y vuelve a intentarlo.",
    streamFailed: "El flujo falló.",
    streamInterrupted: "El flujo se interrumpió antes de completarse.",
    sidecarVersionMismatch: "La versión del servicio local de Trainer no coincide con esta extensión ({detail}). Abre Trainer en VS Code o actualiza el servicio independiente.",
  },
  "fr-FR": {
    connectInVsCode: "Ouvrez d'abord Trainer dans VS Code pour connecter cet espace de travail.",
    openedSettingsInVsCode: "Réglages Trainer ouverts dans VS Code pour gérer le modèle et l'espace de travail.",
    notConnected: "Non connecté à VS Code. Ouvrez d'abord Trainer dans VS Code.",
    unsupportedTrainingInBrowser: "Cette étape pratique doit être effectuée et vérifiée dans VS Code ; rien n'a été enregistré. Continuez dans VS Code.",
    unsupportedActionInBrowser: "Cette action est uniquement disponible dans VS Code. Ouvrez Trainer dans VS Code pour continuer.",
    branchUnavailable: "Le fil à part n’a pas pu être ouvert : attendez la fin de la réponse, puis réessayez.",
    streamFailed: "Le flux a échoué.",
    streamInterrupted: "Le flux a été interrompu avant la fin.",
    sidecarVersionMismatch: "La version du service local Trainer ne correspond pas à cette extension ({detail}). Ouvrez Trainer dans VS Code ou mettez à jour le service autonome.",
  },
  "de-DE": {
    connectInVsCode: "Öffne zuerst Trainer in VS Code, um diesen Arbeitsbereich zu verbinden.",
    openedSettingsInVsCode: "Trainer-Einstellungen in VS Code geöffnet, um Modell und Arbeitsbereich zu verwalten.",
    notConnected: "Nicht mit VS Code verbunden. Öffne zuerst Trainer in VS Code.",
    unsupportedTrainingInBrowser: "Dieser Übungsschritt muss in VS Code abgeschlossen und geprüft werden; nichts wurde gespeichert. Fahre in VS Code fort.",
    unsupportedActionInBrowser: "Diese Aktion ist nur in VS Code verfügbar. Öffne Trainer in VS Code, um fortzufahren.",
    branchUnavailable: "Der Seitenfaden konnte nicht geöffnet werden: warte, bis die Antwort fertig ist, und versuche es dann erneut.",
    streamFailed: "Der Stream ist fehlgeschlagen.",
    streamInterrupted: "Der Stream wurde vor Abschluss unterbrochen.",
    sidecarVersionMismatch: "Die Version des lokalen Trainer-Dienstes stimmt nicht mit dieser Erweiterung ({detail}) überein. Öffne Trainer in VS Code oder aktualisiere den eigenständigen Dienst.",
  },
  "ja-JP": {
    connectInVsCode: "先に VS Code で Trainer を開いて接続してください。",
    openedSettingsInVsCode: "モデルとワークスペースを管理するため VS Code で Trainer 設定を開きました。",
    notConnected: "VS Code に接続されていません。先に VS Code で Trainer を開いてください。",
    unsupportedTrainingInBrowser: "この練習ステップは VS Code で完了・検証する必要があります（保存されていません）。VS Code に戻って続けてください。",
    unsupportedActionInBrowser: "この操作は VS Code でのみ利用できます。VS Code で Trainer を開いて続けてください。",
    branchUnavailable: "この脇線を開けませんでした。回答が終わってからもう一度お試しください。",
    streamFailed: "ストリームが失敗しました。",
    streamInterrupted: "ストリームが完了前に中断されました。",
    sidecarVersionMismatch: "接続中のローカル Trainer サービスのバージョンが拡張機能（{detail}）と一致しません。VS Code で Trainer を開くか、スタンドアロンサービスを更新してください。",
  },
  "ko-KR": {
    connectInVsCode: "먼저 VS Code에서 Trainer를 열어 연결을 완료하세요.",
    openedSettingsInVsCode: "모델 및 작업 공간 연결을 관리하기 위해 VS Code에서 Trainer 설정을 열었습니다.",
    notConnected: "VS Code에 연결되지 않았습니다. 먼저 VS Code에서 Trainer를 여세요.",
    unsupportedTrainingInBrowser: "이 연습 단계는 VS Code에서 완료하고 검증해야 하며 저장되지 않았습니다. VS Code에서 계속하세요.",
    unsupportedActionInBrowser: "이 작업은 VS Code에서만 사용할 수 있습니다. VS Code에서 Trainer를 열어 계속하세요.",
    branchUnavailable: "이 가지 대화를 열지 못했습니다. 답변이 끝난 뒤 다시 시도하세요.",
    streamFailed: "스트림이 실패했습니다.",
    streamInterrupted: "스트림이 완료되기 전에 중단되었습니다.",
    sidecarVersionMismatch: "연결된 로컬 Trainer 서비스 버전이 이 확장 프로그램({detail})과 일치하지 않습니다. VS Code에서 Trainer를 열거나 독립 서비스를 업데이트하세요.",
  },
  "pt-BR": {
    connectInVsCode: "Abra primeiro o Trainer no VS Code para conectar este espaço de trabalho.",
    openedSettingsInVsCode: "Configurações do Trainer abertas no VS Code para gerenciar o modelo e o espaço de trabalho.",
    notConnected: "Não conectado ao VS Code. Abra primeiro o Trainer no VS Code.",
    unsupportedTrainingInBrowser: "Esta etapa prática precisa ser concluída e verificada no VS Code; nada foi salvo. Continue no VS Code.",
    unsupportedActionInBrowser: "Esta ação está disponível apenas no VS Code. Abra o Trainer no VS Code para continuar.",
    branchUnavailable: "Não foi possível abrir o ramo: aguarde o fim da resposta e tente de novo.",
    streamFailed: "O stream falhou.",
    streamInterrupted: "O stream foi interrompido antes de concluir.",
    sidecarVersionMismatch: "A versão do serviço local do Trainer não corresponde a esta extensão ({detail}). Abra o Trainer no VS Code ou atualize o serviço independente.",
  },
};

export function resolveBridgeCopy(language: ComposerLanguage): SidePanelBridgeCopy {
  return SIDEPANEL_BRIDGE_COPY[language] ?? SIDEPANEL_BRIDGE_COPY["en-US"];
}
