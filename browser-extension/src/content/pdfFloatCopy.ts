export interface PdfFloatLabels {
  idle: string;
  title: string;
  ask: string;
  askTitle: string;
  askFallback: string;
  snap: string;
  snapTitle: string;
  working: string;
  done: string;
  duplicate: string;
  queued: string;
  needsPair: string;
  failed: string;
}

const PDF_FLOAT_COPY: Record<string, PdfFloatLabels> = {
  zh: {
    idle: "加入资料库",
    title: "将当前 PDF 收录到配对的 Trainer 资料库",
    ask: "问教练",
    askTitle: "打开 Trainer 侧边栏并结合当前 PDF 提问",
    askFallback: "请点扩展图标打开",
    snap: "截图",
    snapTitle: "截取当前 PDF 页面并附到 Trainer 提问",
    working: "正在收录…",
    done: "已加入资料库",
    duplicate: "已在资料库中",
    queued: "已离线暂存",
    needsPair: "请先在扩展弹窗配对",
    failed: "收录失败，点击重试",
  },
  en: {
    idle: "Save PDF",
    title: "Capture this PDF into the paired Trainer library",
    ask: "Ask Coach",
    askTitle: "Open Trainer Side Panel for this PDF",
    askFallback: "Click toolbar icon",
    snap: "Screenshot",
    snapTitle: "Capture this PDF page to ask Trainer",
    working: "Saving…",
    done: "Saved",
    duplicate: "In library",
    queued: "Queued offline",
    needsPair: "Pair Trainer first",
    failed: "Retry save",
  },
  es: {
    idle: "Guardar PDF",
    title: "Captura este PDF en la biblioteca de aprendizaje emparejada de Trainer",
    ask: "Preguntar al Coach",
    askTitle: "Abrir el panel lateral de Trainer para este PDF",
    askFallback: "Haz clic en el icono de la barra de herramientas",
    snap: "Captura",
    snapTitle: "Capturar esta página PDF para preguntar a Trainer",
    working: "Guardando…",
    done: "Guardado",
    duplicate: "En la biblioteca",
    queued: "En cola sin conexión",
    needsPair: "Empareja Trainer primero",
    failed: "Reintentar el guardado",
  },
  fr: {
    idle: "Enregistrer le PDF",
    title: "Capturer ce PDF dans la bibliothèque d’apprentissage appairée de Trainer",
    ask: "Demander au Coach",
    askTitle: "Ouvrir le panneau latéral Trainer pour ce PDF",
    askFallback: "Cliquez sur l’icône de la barre d’outils",
    snap: "Capture",
    snapTitle: "Capturer cette page PDF pour l’envoyer à Trainer",
    working: "Enregistrement…",
    done: "Enregistré",
    duplicate: "Dans la bibliothèque",
    queued: "Mis en attente hors ligne",
    needsPair: "Appairez d’abord Trainer",
    failed: "Réessayer l’enregistrement",
  },
  de: {
    idle: "PDF speichern",
    title: "Dieses PDF in die gekoppelte Trainer-Lernbibliothek aufnehmen",
    ask: "Coach fragen",
    askTitle: "Trainer-Seitenleiste für dieses PDF öffnen",
    askFallback: "Symbol in der Symbolleiste anklicken",
    snap: "Screenshot",
    snapTitle: "Diese PDF-Seite für Trainer aufnehmen",
    working: "Wird gespeichert…",
    done: "Gespeichert",
    duplicate: "In der Bibliothek",
    queued: "Offline in der Warteschlange",
    needsPair: "Trainer zuerst koppeln",
    failed: "Speichern wiederholen",
  },
  ja: {
    idle: "PDFを収録",
    title: "このPDFをペアリング済みのTrainerライブラリに収録します",
    ask: "Coachに質問",
    askTitle: "このPDFでTrainerの学習サイドパネルを開きます",
    askFallback: "ツールバーのアイコンをクリックしてください",
    snap: "スクショ",
    snapTitle: "このPDFページを撮影してTrainerに送信",
    working: "収録中…",
    done: "収録しました",
    duplicate: "ライブラリにあります",
    queued: "オフラインで待機中",
    needsPair: "先にTrainerをペアリングしてください",
    failed: "収録に失敗しました。再試行してください",
  },
  ko: {
    idle: "PDF 수록",
    title: "이 PDF를 페어링된 Trainer 학습 라이브러리에 수록합니다",
    ask: "Coach에게 질문",
    askTitle: "이 PDF로 Trainer 학습 사이드 패널을 엽니다",
    askFallback: "툴바 아이콘을 클릭하세요",
    snap: "캡처",
    snapTitle: "이 PDF 페이지를 캡처해 Trainer에 첨부",
    working: "수록 중…",
    done: "수록했습니다",
    duplicate: "라이브러리에 있습니다",
    queued: "오프라인 대기열에 넣음",
    needsPair: "먼저 Trainer를 페어링하세요",
    failed: "수록에 실패했습니다. 다시 시도하세요",
  },
  pt: {
    idle: "Salvar PDF",
    title: "Capture este PDF na biblioteca de aprendizado pareada do Trainer",
    ask: "Perguntar ao Coach",
    askTitle: "Abrir o painel lateral do Trainer para este PDF",
    askFallback: "Clique no ícone da barra de ferramentas",
    snap: "Captura",
    snapTitle: "Capturar esta página PDF para perguntar ao Trainer",
    working: "Salvando…",
    done: "Salvo",
    duplicate: "Na biblioteca",
    queued: "Na fila offline",
    needsPair: "Emparelhe o Trainer primeiro",
    failed: "Tentar salvar novamente",
  },
};

const PDF_FLOAT_DISMISS: Record<string, string> = {
  zh: "隐藏此工具条",
  en: "Hide this bar",
  es: "Ocultar esta barra",
  fr: "Masquer cette barre",
  de: "Diese Leiste ausblenden",
  ja: "このバーを隠す",
  ko: "이 막대 숨기기",
  pt: "Ocultar esta barra",
};

const LOCALE_PREFIXES = ["zh", "en", "es", "fr", "de", "ja", "ko", "pt"];

export function resolvePdfFloatCopy(language: string): { labels: PdfFloatLabels; dismissLabel: string } {
  const value = String(language || "").trim().toLowerCase();
  const locale = LOCALE_PREFIXES.find((p) => value === p || value.startsWith(`${p}-`) || value.startsWith(`${p}_`)) || "en";
  return {
    labels: Object.assign({}, PDF_FLOAT_COPY.en, PDF_FLOAT_COPY[locale]),
    dismissLabel: PDF_FLOAT_DISMISS[locale] || PDF_FLOAT_DISMISS.en,
  };
}
