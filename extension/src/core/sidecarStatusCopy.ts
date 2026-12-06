import type { ComposerLanguage } from '../../../shared/src/types';
import type { SidecarDetailCode, SidecarStatus } from './types';

/**
 * Localized sentences for the learner-visible sidecar status.
 *
 * The sidecar manager reports a machine code (`SidecarStatus.detailCode`) and
 * keeps only raw technical text in `SidecarStatus.detail`; this table is the
 * single place where that code becomes prose a learner reads.
 *
 * Term of art: "Sidecar" is the local backend service the extension runs.
 * The shipped tables (`commands/hostCommandCopy.ts`, `commands/providerHostCopy.ts`,
 * `webview/src/lib/i18n/**`) already translate it as "本地服务 / el servicio local /
 * le service local / der lokale Dienst / ローカルサービス / 로컬 서비스 / o serviço local",
 * so this table reuses that vocabulary instead of inventing a second one.
 * "Trainer" stays untranslated everywhere.
 *
 * A template may contain the `{detail}` placeholder; every occurrence is
 * replaced with the technical text the status carries.
 */
export const SIDECAR_STATUS_COPY = {
  "notStarted": {
    "zh-CN": "本地服务尚未启动。",
    "en-US": "Sidecar not started yet.",
    "es-ES": "El servicio local todavía no se ha iniciado.",
    "fr-FR": "Le service local n’a pas encore été démarré.",
    "de-DE": "Der lokale Dienst wurde noch nicht gestartet.",
    "ja-JP": "ローカルサービスはまだ起動していません。",
    "ko-KR": "로컬 서비스를 아직 시작하지 않았습니다.",
    "pt-BR": "O serviço local ainda não foi iniciado.",
  },
  "healthProbeMissed": {
    "zh-CN": "本地服务仍在运行，可能正在处理某个请求。它的健康检查还没有回应；重启前会再检查一次。",
    "en-US": "Sidecar is still running and may be processing a request. Its health check did not answer yet; it will be checked again before a restart.",
    "es-ES": "El servicio local sigue en ejecución y puede estar procesando una solicitud. Su comprobación de salud todavía no ha respondido; se volverá a comprobar antes de reiniciar.",
    "fr-FR": "Le service local fonctionne toujours et traite peut-être une requête. Son contrôle de santé n’a pas encore répondu ; il sera à nouveau vérifié avant un redémarrage.",
    "de-DE": "Der lokale Dienst läuft noch und verarbeitet möglicherweise eine Anfrage. Seine Gesundheitsprüfung hat noch nicht geantwortet; sie wird vor einem Neustart erneut ausgeführt.",
    "ja-JP": "ローカルサービスは稼働中で、リクエストを処理している可能性があります。ヘルスチェックはまだ応答していません。再起動の前に、もう一度確認します。",
    "ko-KR": "로컬 서비스가 계속 실행 중이며 요청을 처리하고 있을 수 있습니다. 상태 확인이 아직 응답하지 않았습니다. 재시작 전에 다시 확인합니다.",
    "pt-BR": "O serviço local continua em execução e pode estar processando uma solicitação. A verificação de saúde ainda não respondeu; ela será verificada novamente antes de uma reinicialização.",
  },
  "notRunning": {
    "zh-CN": "本地服务未在运行。",
    "en-US": "Sidecar is not running.",
    "es-ES": "El servicio local no está en ejecución.",
    "fr-FR": "Le service local n’est pas en cours d’exécution.",
    "de-DE": "Der lokale Dienst läuft nicht.",
    "ja-JP": "ローカルサービスは実行されていません。",
    "ko-KR": "로컬 서비스가 실행 중이 아닙니다.",
    "pt-BR": "O serviço local não está em execução.",
  },
  "stopTimedOut": {
    "zh-CN": "在工作区数据操作超时之前，本地服务没有停止。",
    "en-US": "Sidecar did not stop before the workspace data operation timed out.",
    "es-ES": "El servicio local no se detuvo antes de que la operación de datos del espacio de trabajo agotara el tiempo de espera.",
    "fr-FR": "Le service local ne s’est pas arrêté avant l’expiration du délai de l’opération de données de l’espace de travail.",
    "de-DE": "Der lokale Dienst wurde nicht beendet, bevor der Vorgang für die Arbeitsbereichsdaten das Zeitlimit überschritt.",
    "ja-JP": "ワークスペースのデータ処理がタイムアウトする前に、ローカルサービスは停止しませんでした。",
    "ko-KR": "작업 영역 데이터 작업이 시간 초과되기 전에 로컬 서비스가 중지되지 않았습니다.",
    "pt-BR": "O serviço local não parou antes que a operação de dados do espaço de trabalho expirasse.",
  },
  "stopped": {
    "zh-CN": "本地服务已停止。",
    "en-US": "Sidecar stopped.",
    "es-ES": "El servicio local se detuvo.",
    "fr-FR": "Le service local s’est arrêté.",
    "de-DE": "Der lokale Dienst wurde gestoppt.",
    "ja-JP": "ローカルサービスが停止しました。",
    "ko-KR": "로컬 서비스가 중지되었습니다.",
    "pt-BR": "O serviço local foi parado.",
  },
  "launchUnavailable": {
    "zh-CN": "未找到 Trainer 本地服务的可执行文件或服务器源码。",
    "en-US": "No Trainer sidecar binary or server source could be found.",
    "es-ES": "No se encontró ningún binario del servicio local de Trainer ni código fuente del servidor.",
    "fr-FR": "Aucun binaire du service local Trainer ni source du serveur n’a été trouvé.",
    "de-DE": "Es wurde weder eine Binärdatei des lokalen Trainer-Dienstes noch Serverquellcode gefunden.",
    "ja-JP": "Trainer のローカルサービス実行ファイルもサーバーソースも見つかりませんでした。",
    "ko-KR": "Trainer 로컬 서비스 실행 파일이나 서버 소스를 찾지 못했습니다.",
    "pt-BR": "Nenhum binário do serviço local do Trainer nem código-fonte do servidor foi encontrado.",
  },
  "launchRuntimeMissing": {
    "zh-CN": "此 Trainer 安装包不包含适用于 {detail} 的已验证运行时。请安装为 {detail} 构建的 Trainer VSIX，然后重新打开 Trainer。",
    "en-US": "This Trainer package does not include a verified runtime for {detail}. Install the Trainer VSIX built for {detail}, then reopen Trainer.",
    "es-ES": "Este paquete de Trainer no incluye un entorno de ejecución verificado para {detail}. Instala el VSIX de Trainer compilado para {detail} y vuelve a abrir Trainer.",
    "fr-FR": "Ce paquet Trainer ne contient pas d’environnement d’exécution vérifié pour {detail}. Installez le VSIX Trainer compilé pour {detail}, puis rouvrez Trainer.",
    "de-DE": "Dieses Trainer-Paket enthält keine geprüfte Laufzeitumgebung für {detail}. Installieren Sie das für {detail} erstellte Trainer-VSIX und öffnen Sie Trainer erneut.",
    "ja-JP": "この Trainer パッケージには {detail} 用の検証済みランタイムが含まれていません。{detail} 向けにビルドされた Trainer VSIX をインストールしてから、Trainer を開き直してください。",
    "ko-KR": "이 Trainer 패키지에는 {detail}용으로 검증된 런타임이 포함되어 있지 않습니다. {detail}용으로 빌드된 Trainer VSIX를 설치한 뒤 Trainer를 다시 열어 주세요.",
    "pt-BR": "Este pacote do Trainer não inclui um runtime verificado para {detail}. Instale o VSIX do Trainer compilado para {detail} e reabra o Trainer.",
  },
  "startFailed": {
    "zh-CN": "无法启动本地服务。",
    "en-US": "Unable to start sidecar.",
    "es-ES": "No se puede iniciar el servicio local.",
    "fr-FR": "Impossible de démarrer le service local.",
    "de-DE": "Der lokale Dienst kann nicht gestartet werden.",
    "ja-JP": "ローカルサービスを起動できません。",
    "ko-KR": "로컬 서비스를 시작할 수 없습니다.",
    "pt-BR": "Não foi possível iniciar o serviço local.",
  },
  "waitingForHealth": {
    "zh-CN": "正在等待本地服务的健康检查。",
    "en-US": "Waiting for sidecar health check.",
    "es-ES": "Esperando la comprobación de salud del servicio local.",
    "fr-FR": "En attente du contrôle de santé du service local.",
    "de-DE": "Warten auf die Gesundheitsprüfung des lokalen Dienstes.",
    "ja-JP": "ローカルサービスのヘルスチェックを待っています。",
    "ko-KR": "로컬 서비스의 상태 확인을 기다리는 중입니다.",
    "pt-BR": "Aguardando a verificação de saúde do serviço local.",
  },
  "stopFailedAfterInterrupt": {
    "zh-CN": "本地服务在中断后未能停止。",
    "en-US": "Sidecar failed to stop after interruption.",
    "es-ES": "El servicio local no pudo detenerse tras la interrupción.",
    "fr-FR": "Le service local n’a pas pu s’arrêter après l’interruption.",
    "de-DE": "Der lokale Dienst konnte nach der Unterbrechung nicht beendet werden.",
    "ja-JP": "ローカルサービスは中断後に停止できませんでした。",
    "ko-KR": "로컬 서비스가 중단 후 중지되지 못했습니다.",
    "pt-BR": "O serviço local não pôde ser parado após a interrupção.",
  },
  "startFailedDirtyStop": {
    "zh-CN": "本地服务启动失败，且未能干净停止。",
    "en-US": "Sidecar failed to start and did not stop cleanly.",
    "es-ES": "El servicio local no se inició y no se detuvo limpiamente.",
    "fr-FR": "Le service local n’a pas démarré et ne s’est pas arrêté proprement.",
    "de-DE": "Der lokale Dienst konnte nicht gestartet werden und wurde nicht sauber beendet.",
    "ja-JP": "ローカルサービスは起動に失敗し、正常に停止できませんでした。",
    "ko-KR": "로컬 서비스가 시작되지 못했으며 정상적으로 중지되지도 못했습니다.",
    "pt-BR": "O serviço local não iniciou e não parou de forma limpa.",
  },
  "exited": {
    "zh-CN": "本地服务已退出。",
    "en-US": "Sidecar exited.",
    "es-ES": "El servicio local ha finalizado.",
    "fr-FR": "Le service local s’est terminé.",
    "de-DE": "Der lokale Dienst ist ausgestiegen.",
    "ja-JP": "ローカルサービスが終了しました。",
    "ko-KR": "로컬 서비스가 종료되었습니다.",
    "pt-BR": "O serviço local foi encerrado.",
  },
  "ready": {
    "zh-CN": "本地服务已就绪。",
    "en-US": "Sidecar ready.",
    "es-ES": "El servicio local está listo.",
    "fr-FR": "Le service local est prêt.",
    "de-DE": "Der lokale Dienst ist bereit.",
    "ja-JP": "ローカルサービスの準備ができました。",
    "ko-KR": "로컬 서비스가 준비되었습니다.",
    "pt-BR": "O serviço local está pronto.",
  },
} as const satisfies Record<SidecarDetailCode, Record<ComposerLanguage, string>>;

/**
 * Learner-facing sentence for a sidecar status.
 *
 * - No `detailCode` (legacy or hand-built status): the raw `detail` is returned
 *   as-is so existing callers and tests keep working.
 * - With a `detailCode`: the localized template is used; a `{detail}` placeholder
 *   is replaced by the technical text, otherwise the technical text is appended
 *   in parentheses so nothing is lost.
 */
export function sidecarStatusMessage(
  status: SidecarStatus,
  language: ComposerLanguage,
): string | undefined {
  const code = status.detailCode;
  if (!code) {
    return status.detail;
  }
  const entry = SIDECAR_STATUS_COPY[code];
  const template = entry[language] ?? entry['en-US'];
  const detail = status.detail?.trim() ?? '';
  if (template.includes('{detail}')) {
    return template.split('{detail}').join(detail);
  }
  if (detail) {
    return `${template} (${detail})`;
  }
  return template;
}
