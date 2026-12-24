<div align="center">

<img src="assets/banner.png" alt="Trainer — VS Code와 브라우저 속 나만의 AI 학습 코치" width="100%" />

# Trainer

### 감으로만 하는 바이브 코딩은 그만. VS Code와 브라우저에서 진짜 엔지니어링 실력을 키우세요.

*내 실제 프로젝트를 읽되 코드는 단 한 줄도 건드리지 않고, 개념을 직접 작성하고 테스트로 검증하는 실습으로 바꾸며, 잊기 직전에 복습을 챙겨주는 AI 학습 코치.*

<p>
  <a href="https://github.com/AI-yyf/trainer/releases"><img src="https://img.shields.io/badge/source-v1.6.8-1f6feb?style=flat-square" alt="버전 v1.6.8" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea043?style=flat-square" alt="MIT 라이선스" /></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-555?style=flat-square" alt="macOS · Windows · Linux" />
  <img src="https://img.shields.io/badge/languages-8개%20네이티브%20언어-8957e5?style=flat-square" alt="8개 네이티브 언어 지원" />
</p>

<p>
  <a href="README.md">English</a> ·
  <a href="README_zh-CN.md">简体中文</a> ·
  <a href="README_es-ES.md">Español</a> ·
  <a href="README_fr-FR.md">Français</a> ·
  <a href="README_de-DE.md">Deutsch</a> ·
  <a href="README_ja-JP.md">日本語</a> ·
  <strong>한국어</strong> ·
  <a href="README_pt-BR.md">Português</a>
</p>

<p>
  <a href="#60초-만에-시작하기"><strong>다운로드 및 빠른 시작</strong></a> ·
  <a href="#trainer-미리보기">실제 화면 보기</a> ·
  <a href="#3-웹-어디서나-배우는-브라우저-확장">브라우저 확장</a> ·
  <a href="#다른-도구와의-차이">왜 Trainer인가</a> ·
  <a href="#개인정보-및-보안">보안 약속</a>
</p>

</div>

---

## “AI에게 다 맡기기”가 실력을 비우는 이유

최신 AI 코딩 도구는 코드를 순식간에 만들어 주지만, 조용히 기본기를 무너뜨립니다. 변경 사항을 수락하고 기능을 배포해도 이틀 뒤엔 처음부터 다시 쓰지 못하고, 오류가 나도 스스로 디버깅하기 어렵습니다.

**Trainer는 정반대의 목표를 위해 만들어졌습니다 — *당신*을 더 강하게 만드는 것.**

VS Code 사이드바와 브라우저 사이드 패널에 머물며 실제 코드베이스를 바탕으로 직관부터 수식, 실행 코드까지 명쾌하게 설명하고, 직접 풀 수 있는 실습 과제를 제시하며, 실제 테스트와 컴파일러로 검증하고, 잊기 직전에 핵심 개념을 다시 꺼내 줍니다.

<br />

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/feat-youwrite.png" alt="모든 코드를 직접 작성" width="100%" />
      <p><strong>모든 코드는 당신의 손으로</strong><br />Trainer는 맥락에 맞게 가르치기 위해 프로젝트를 읽지만, 저장소 파일은 <em>절대 수정하지 않습니다</em>.</p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/feat-verify.png" alt="실제 코드와 테스트로 검증" width="100%" />
      <p><strong>자가 체크가 아닌 실제 테스트 검증</strong><br />형식적인 “완료 표시” 버튼은 없습니다. 7개 언어의 실제 테스트·컴파일러로 검증하며 힌트 도움과 독립 숙달을 구분합니다.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/feat-memory.png" alt="장기 기억과 간격 반복" width="100%" />
      <p><strong>내가 아는 것과 약점을 기억하는 코치</strong><br />이해·구현·디버깅·응용 4가지 차원으로 성장을 추적하고, 몰입을 깨지 않는 시점에 FSRS 복습을 제안합니다.</p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/feat-library.png" alt="나만의 깔끔한 로컬 지식 폴더" width="100%" />
      <p><strong>Git 저장소를 오염시키지 않는 지식 폴더</strong><br />강의 노트, 저장한 글, 논문 PDF가 모두 <code>~/TrainerLibrary</code> 한 곳에 모여 내 프로젝트 저장소는 100% 깨끗합니다.</p>
    </td>
  </tr>
</table>

---

## Trainer 미리보기

### 1. 깊은 설명에서 곧바로 실전 실습까지

알고리즘, 논문 수식, 프로젝트의 까다로운 코드에 대해 물어보세요. Trainer는 직관에서 KaTeX 수식, 구문 강조 코드, 투명한 사고 과정까지 차근차근 설명하고 Markdown 강의 노트를 자동으로 라이브러리에 저장합니다.

바로 손에 익히고 싶다면 대화 속 **인라인 실습 카드**를 열어 에디터에서 직접 작성하고 **현재 파일 검증**을 클릭하세요. **Python, TypeScript, JavaScript, Go, Rust, C, C++** 코드 검증은 물론 수식 유도와 논문 정독까지 지원합니다.

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/ko-KR/coach-teach.png" alt="KaTeX 수식과 코드가 담긴 심화 설명" width="370" />
      <br /><sub><strong>깊이 있는 설명</strong> — 직관, KaTeX 수식, 하이라이트 코드, 투명한 추론 단계와 자동 노트 저장.</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/ko-KR/training.png" alt="채팅 내 인라인 실습 카드와 실제 테스트 검증" width="370" />
      <br /><sub><strong>실전 검증 실습</strong> — 명확한 완료 기준, 단계별 힌트, 원클릭 실제 테스트 검증.</sub>
    </td>
  </tr>
</table>
</div>

---

### 2. 성장 로드맵과 나만의 개인 지식 라이브러리

**학습 서랍**을 열면 단계별 목표, 예정된 복습, **4차원 숙달도 막대**(**이해 · 구현 · 디버깅 · 응용**)를 한눈에 확인할 수 있습니다.

Trainer가 저장한 강의 노트, PDF 논문, 웹 클립, 프로젝트 파일은 모두 **리소스**에 통합되어 즉시 검색하고 휴지통에서 안전하게 복구할 수 있습니다.

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/ko-KR/plan.png" alt="학습 서랍: 단계별 목표, 복습 및 4차원 숙달도" width="370" />
      <br /><sub><strong>학습 서랍</strong> — 단계별 로드맵, FSRS 복습 대기열, 4차원 실검증 숙달 현황.</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/ko-KR/resources.png" alt="통합 개인 라이브러리" width="370" />
      <br /><sub><strong>개인 라이브러리</strong> — 노트, PDF, 프로젝트 참조를 한 폴더에서 검색·복구·질문까지.</sub>
    </td>
  </tr>
</table>
</div>

---

### 3. 웹 어디서나 배우는 브라우저 확장

**Chrome, Edge, Arc, Brave, Opera, Vivaldi**용 **브라우저 확장 & 사이드 패널**과 함께하세요:

- **브라우저 사이드 패널에서 바로 질문**: arXiv 논문, 공식 문서, GitHub 저장소를 보면서 VS Code 프로젝트와 동기화된 Trainer에게 즉시 물어보세요.
- **원클릭 저장(쿠키 접근 없음)**: 웹 문서, 선택한 문단, PDF를 클릭 한 번으로 라이브러리에 저장하며 사이트 쿠키를 읽거나 동기화하지 않습니다.
- **한 번 설치하면 영구 자동 업데이트**: 설정에서 고정 폴더 `~/.trainer/browser-capture`를 한 번만 불러오면, 앞으로 Trainer를 업그레이드할 때마다 브라우저 확장도 자동으로 동기화·업데이트됩니다.

<div align="center">
<table>
  <tr>
    <td align="center" width="54%">
      <img src="assets/screenshots/ko-KR/settings-browser.png" alt="설정 화면의 자동 업데이트 브라우저 확장 안내" width="370" />
      <br /><sub><strong>한 번 설치로 자동 업데이트</strong> — 설정에서 고정 폴더를 준비해 한 번만 로드하면 끝.</sub>
    </td>
    <td align="center" width="46%" valign="middle">
      <img src="assets/screenshots/ko-KR/browser-capture.png" alt="브라우저 확장 팝업" width="280" />
      <br /><sub><strong>브라우저 팝업</strong> — 사이드 패널 열기 및 페이지/PDF 저장을 1클릭으로.</sub>
    </td>
  </tr>
</table>
</div>

---

### 4. 원하는 AI 모델 자유 연결 & `$` 맞춤 스킬

- **47개 AI 제공자 기본 내장**: OpenAI, Anthropic, Gemini, DeepSeek, Kimi, MiniMax, Qwen, OpenRouter, Ollama, LM Studio, Azure AI Foundry, AWS Bedrock 및 모든 OpenAI 호환 엔드포인트 지원.
- **쾌적한 네트워크 제어**: 시스템 프록시 우회 토글, 엔드포인트 속도 측정, 사고 강도 조절, 실시간 컨텍스트 미터 제공.
- **`$` 퀵 스킬 팔레트**: 입력창에 `$`를 입력해 원리 설명, 심층 해설, 현재 파일 리뷰, 다이어그램 생성 등을 바로 호출하고 나만의 스킬을 만들어 공유할 수 있습니다.
- **좁은 사이드바 & Remote-SSH 완벽 지원**: 340px 너비에서도 깔끔하며 **VS Code Remote-SSH**에서도 동일하게 동작합니다.

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/ko-KR/settings-connected.png" alt="설정 화면의 모델 연결 상태" width="370" />
      <br /><sub><strong>원하는 모델 자유 연결</strong> — 깔끔한 연결 확인, 빠른 모델 전환, OS 키체인에 안전한 키 보관.</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/ko-KR/skill-deck.png" alt="입력창의 $ 스킬 팔레트" width="370" />
      <br /><sub><strong><code>$</code> 스킬 팔레트</strong> — 내장 또는 직접 만든 코칭 워크플로를 입력창에서 즉시 실행.</sub>
    </td>
  </tr>
</table>
</div>

---

## 60초 만에 시작하기

1. **VS Code에 Trainer 설치**: **[GitHub Releases](https://github.com/AI-yyf/trainer/releases)**에서 OS에 맞는 `.vsix` (`macOS Apple Silicon`, `Windows x64`, `Linux x64`)를 내려받아 **확장 → `⋯` → VSIX에서 설치…**로 설치합니다. *(Python이나 Node를 따로 설치할 필요가 없습니다.)*
2. **AI 모델 연결**: **Trainer → 설정 → 연결**에서 **47개 제공자** 중 선택(또는 URL + API 키 입력) 후 **테스트**를 눌러 시작하세요.
3. **(선택) 브라우저 확장 추가**: **설정 → 브라우저 확장**에서 **자동 업데이트 폴더 준비**를 클릭 → `chrome://extensions`(또는 `edge://extensions`)에서 **개발자 모드** 켜기 → **압축해제된 확장 프로그램을 로드합니다**로 `~/.trainer/browser-capture`를 선택하면 완료됩니다.

---

## 다른 도구와의 차이

| 필요한 기능 | AI 코딩 에이전트 | 일반 AI 채팅 | 플래시카드 앱 | **Trainer** |
|---|:---:|:---:|:---:|:---:|
| 직접 코드를 쓰며 실력을 키움 | — | 수동 관리 | — | **지원 (저장소 읽기 전용)** |
| 실제 코드베이스와 문서 기반 | 지원 | 복사-붙여넣기 | — | **지원 (자동·실시간)** |
| 실제 테스트와 컴파일러로 검증 | AI가 대행 | — | 자가 채점 | **지원 (7개 언어 + 기준표)** |
| 약점 기억 및 과학적 복습 예약 | — | — | 수동 카드 제작 | **지원 (자동 FSRS + 4차원)** |
| VS Code와 브라우저 모두 지원 | 에디터만 | 웹만 | 단독 앱 | **지원 (사이드 패널 + 1클릭 저장)** |
| Git 저장소를 100% 깨끗하게 유지 | 저장소 수정 | 해당 없음 | 해당 없음 | **지원 (숨김 파일 0개)** |

---

## 개인정보 및 보안

- **프로젝트 저장소는 철저히 읽기 전용**: Trainer는 격리된 임시 디렉터리에서 검증을 수행하며(macOS `sandbox-exec`·Linux `bwrap`에서는 커널 읽기 전용 보호 적용, Windows에서는 커널 보호 없는 임시 복사본 격리로 정직하게 표시), 소스 코드를 수정하거나 숨김 설정 폴더를 만들지 않습니다.
- **API 키 안전 보호(쿠키 접근 없음)**: API 키는 VS Code `SecretStorage`에 보관되어 평문으로 디스크에 기록되지 않으며, 브라우저 사이트 쿠키는 읽거나 저장·동기화하지 않습니다.
- **OS 샌드박스 기반 학습 공간**: 학습 라이브러리 내 실행은 macOS(`sandbox-exec`)와 Linux(`bwrap`) 커널 샌드박스 아래에서만 수행되며, 커널 샌드박스가 없는 Windows에서는 `echo` 외 실행이 안전하게 차단(fail-closed)됩니다.
- **기본 텔레메트리 완전 비활성화**: 명시적으로 켜지 않는 한 꺼져 있으며, 소스 코드·경로·프롬프트는 절대 수집하지 않습니다.
- **완전한 파일 소유권**: 모든 노트와 자료는 `~/TrainerLibrary`에 표준 로컬 파일로 저장됩니다.

---

<details>
<summary><strong>개발자용 — 아키텍처 및 소스에서 빌드하기</strong></summary>

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer
npm install && npm --prefix extension install && npm --prefix extension/webview install
uv sync --project server --frozen --extra dev --python 3.12
npm run build && npm run verify
```

상세 아키텍처와 자동 검증 게이트(`v1.6.8`)는 [`AGENTS.md`](AGENTS.md)를 참고하세요.

</details>

---

## 라이선스

**[MIT 라이선스](LICENSE)**로 배포됩니다. **[RethinkFun](https://rethink.fun)**의 상태 흐름 교육법과 **[py-fsrs](https://github.com/open-spaced-repetition/py-fsrs)** 간격 반복에서 영감을 받았습니다.

<div align="center">

**Train Your AI · Grow With Your AI**

</div>
