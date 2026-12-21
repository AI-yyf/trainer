import type { ComposerLanguage } from "../../types";

export interface ErrorBoundaryCopy {
  heading: string;
  message: string;
  retry: string;
}

export const ERROR_BOUNDARY_COPY: Record<ComposerLanguage, ErrorBoundaryCopy> = {
  "zh-CN": {
    heading: "这一部分暂时无法显示",
    message: "其他功能不受影响，可以重试加载这一部分。",
    retry: "重试",
  },
  "en-US": {
    heading: "This section couldn't be displayed right now",
    message: "Other sections are unaffected. You can retry loading this one.",
    retry: "Retry",
  },
  "es-ES": {
    heading: "No se pudo mostrar esta sección por ahora",
    message: "El resto sigue funcionando. Puedes volver a intentarlo.",
    retry: "Reintentar",
  },
  "fr-FR": {
    heading: "Impossible d'afficher cette section pour le moment",
    message: "Les autres sections restent disponibles. Vous pouvez réessayer.",
    retry: "Réessayer",
  },
  "de-DE": {
    heading: "Dieser Bereich kann gerade nicht angezeigt werden",
    message: "Andere Bereiche sind nicht betroffen. Du kannst es erneut versuchen.",
    retry: "Erneut versuchen",
  },
  "ja-JP": {
    heading: "このセクションを表示できません",
    message: "他の機能には影響ありません。再試行してください。",
    retry: "再試行",
  },
  "ko-KR": {
    heading: "이 영역을 표시할 수 없습니다",
    message: "다른 기능에는 영향이 없습니다. 다시 시도해 보세요.",
    retry: "다시 시도",
  },
  "pt-BR": {
    heading: "Não foi possível exibir esta seção agora",
    message: "As outras seções continuam funcionando. Você pode tentar novamente.",
    retry: "Tentar novamente",
  },
};
