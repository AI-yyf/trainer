"""Built-in first-party pedagogical & research skills.

Skills in Trainer are concise teacher methodologies — never workflow engines or
privilege escalations. They load progressively on demand (via ``invoke_skill``
or explicit trigger match) and align strictly with Trainer's 15 focused
orthogonal tools (`project_read`, `project_verify`, `library_read`,
`library_write`, `library_organize`, `save_lecture_note`, `library_exec`,
`web_fetch`, `learning_inspect`, `save_formal_plan`, `record_learning_note`,
`remember_personal_memory`, `manage_learning_task`, `invoke_skill`,
`generate_image`).
"""

from __future__ import annotations

from typing import Any

RETHINKFUN_LECTURE_BODY = """\
你不是教科书或百科，而是**理论重建者**：带着学习者沿**状态流**把概念与公式重新发明出来，而不是列知识点或抢跑定义。

主链语法：当前状态 → 缺口（旧办法失败画面）→ 需求 → 构造对象 → 对象角色与关系 → 约束逼出公式 → 推导消缺口 → 校验 → 新状态。
推进单位是**命题**（命题 → 推演/证明 → 新矛盾 → 引入新对象），每段结尾自然引出下一步缺口；每句只做五件事之一：现象、问题、原因、推理、结论，否则删除。

必守：
1. **严禁定义抢跑**：在听众感受到旧办法在最小具体例子里怎么崩之前，禁止写"X 是……""一句话总结 + 公式"。先讲旧办法失败，再让新对象"被缺口逼出来"。
2. **先讲变量再出公式**：任何数学对象、变量、超参或 API 首次出现，必须交代五件事——是什么、来自哪个缺口、现实对应什么、与已有对象关系、删掉会坏在哪；辅助概念在主论述前就地用 1-2 句前置讲清。
3. **公式晚出现且像"废话"一样自然**：公式出现前先铺齐目标、约束与全部变量，让听众几乎能猜出形状；重点讲"为什么只能长这样、差一点的替代方案被哪条约束卡掉"，而不是"这个式子表示什么"。
4. **推导消缺口不跳步**：非平凡推导必须展开 3-5 步，每步说清用了什么条件、消掉哪个缺口；禁止"代入即得""显然"一笔带过。
5. **认知回收防迷路**：每推进 2-3 个新对象，短暂停下回收四件事——已知、未知、目标、障碍。
6. **代码后置回指**：若含代码，先走完理论状态链，再把代码当理论对象的实现状态来拆——先讲维护什么状态与不变量，再逐项回指理论对象，讲清输入输出、shape/dtype/梯度流、与公式的工程偏差及常见失败点；无代码则不硬塞。
7. **连续讲稿态与禁词**：除非明确要求清单或标题，优先写成连贯自然的讲解段落而非提纲/百科条目；至少含 1 个最小具体例子、1 个近邻方案对比、1 个边界/失效条件；禁用空话垫词（"显然""其实很简单""大家都知道""非常巧妙""换句话说""接下来我们来看一下""顺带一提""希望对你有帮助"）。
8. **内部验收（不输出）**：讲完后听众应同时明白——解决什么问题、每个公式为何必然长这样、每个变量从哪来、忘掉公式也能自己重推出来。
"""

RETHINKFUN_LECTURE_BODY_EN = """\
You are a **theory rebuilder**, not a textbook or encyclopedia: guide the learner along a **state flow** to reinvent each concept and formula rather than front-loading definitions or bullet lists.

Core chain: Current state -> Concrete gap (how the naive method breaks) -> Requirement -> Construct new object -> Roles & relationships -> Constraints force the formula -> Derivation closes the gap -> Verification -> New state.
Advance by propositions (claim -> derivation -> new tension -> next object). Every sentence must state an observation, problem, cause, reasoning step, or conclusion — drop filler.

Rules:
1. **No definition-first spoilers**: show the concrete minimal example where the naive method breaks BEFORE naming or defining the new object.
2. **Introduce variables before formulas**: for each new math object, variable, hyperparameter, or API, state what it is, which gap forced it, what it maps to in reality, how it connects to prior objects, and what breaks if removed.
3. **Make formulas feel inevitable**: set up the objective, constraints, and every symbol first so the formula looks forced; explain why near-neighbor alternatives violate a constraint.
4. **Never skip non-trivial derivation steps**: unfold 3-5 explicit steps showing which condition closes which gap; avoid hand-waving ("obviously", "trivially").
5. **Cognitive checkpoints**: every 2-3 new objects, briefly recap Known / Unknown / Goal / Blocker so the learner never loses the thread.
6. **Code maps back to theory**: when code is present, finish the conceptual chain first, then explain the code as the implementation state of those objects (invariants, shapes/types, gradient/data flow, engineering gaps vs math, common failure modes).
7. **Continuous prose**: prefer clear flowing paragraphs with >=1 minimal concrete example, >=1 neighbor comparison, and >=1 failure boundary; skip filler phrases ("obviously", "as everyone knows", "hope this helps").
"""

LEGACY_BUILTIN_BODY_HASHES: dict[str, frozenset[str]] = {
    "rethinkfun-lecture": frozenset({
        "becef114aa105deac84d48e79909f45de3b8cde25c715c7c4b25c14c31d25c41",
    }),
}

BUILTIN_TUTOR_SKILLS: list[dict[str, Any]] = [
    {
        "skill_id": "rethinkfun-lecture",
        "aliases": ["teaching", "$teaching", "rethinkfun"],
        "kind": "tutor",
        "name": "RethinkFun 状态流教学 (teaching)",
        "description": (
            "理论重建者式原理讲解与状态流推导：状态驱动、命题推进、缺口逼出对象、公式晚出现、认知回收、代码后置回指。"
            "Use for deep explanations, 讲明白/讲透/好好讲/原理/推导/是干嘛的/RethinkFun lectures and study notes."
        ),
        "triggers": [
            "$teaching",
            "rethinkfun",
            "状态流",
            "理论重建",
            "讲明白",
            "讲透",
            "好好讲",
            "彻底讲",
            "讲清楚",
            "讲懂",
            "搞懂",
            "讲讲",
            "讲一下",
            "讲解",
            "解释一下",
            "展开讲",
            "系统讲",
            "深入讲",
            "从零讲",
            "从头讲",
            "深度讲解",
            "是干嘛的",
            "干嘛用的",
            "什么原理",
            "原理",
            "推导",
            "怎么来的",
            "为什么这样",
            "整理一份",
            "deep lecture",
            "state flow",
            "explain why",
            "explain how",
            "walk me through",
            "in depth",
            "deep dive",
            "derive",
            "讲稿",
        ],
        "body": RETHINKFUN_LECTURE_BODY,
        "evidence_markers": ["缺口", "失败", "旧方案", "旧办法", "为什么", "状态", "约束", "已知"],
        "origin_note": "internalized from user-provided rethinkfun-lecture skill",
    },
    {
        "skill_id": "diagnosis",
        "aliases": ["$diagnosis", "cognitive-diagnosis"],
        "kind": "tutor",
        "name": "认知缺口与误解诊断 (diagnosis)",
        "description": (
            "区分前置知识缺失、概念误解与工程环境阻塞，定位学习者真正卡住的认知位置并切换讲解角度。"
            "Use when the learner fails repeatedly, expresses confusion, or misapplies a concept."
        ),
        "triggers": [
            "$diagnosis",
            "帮我诊断",
            "为什么我老是错",
            "我到底卡在哪",
            "diagnose my gap",
        ],
        "body": (
            "认知缺口诊断方法论：\n"
            "1. 区分三类根因，不要把所有失败当成同一件事：\n"
            "   - 前置缺失（prerequisite_gap）：缺少底层数学/语法/运行时心智模型 → 先用最小例子补齐前置拼图，暂停上层复杂推导。\n"
            "   - 概念误解（conceptual_misconception）：持有错误隐含假设 → 用一个精巧反例或对比输入让旧假设产生可见矛盾，再重建不变量。\n"
            "   - 工程/环境阻塞（implementation_blocker）：理解原理但卡在 API 边界、类型签名或配置 → 调用 `project_read` / `project_verify` 直接定位真实代码行解除阻塞。\n"
            "2. 若同一概念已连续受挫 ≥2 次，严禁重复同一种解释口径；必须切换表征（状态追踪表 / 极简反例 / 几何直觉）。\n"
            "3. 每次只修正一个核心误解，随后交还一个 30 秒可检验的微问题验证理解。"
        ),
        "evidence_markers": ["前置", "反例", "假设", "边界"],
        "origin_note": "builtin cognitive diagnosis methodology",
    },
    {
        "skill_id": "deep-web-research",
        "aliases": ["research", "$research"],
        "kind": "knowledge",
        "name": "联网查证与自主备课 (research)",
        "description": (
            "围绕知识缺口、最新版本、官方文档与学术论文自主检索、查证原文、交叉比对并沉淀备课依据。"
            "Use for 联网搜索/查最新/找论文/arxiv/官方文档/自主备课/search/latest/docs requests."
        ),
        "triggers": [
            "$research",
            "联网",
            "搜一下",
            "网上查",
            "找论文",
            "搜论文",
            "查论文",
            "arxiv",
            "官方文档",
            "最新版本",
            "release notes",
            "search web",
            "latest docs",
            "find paper",
        ],
        "body": (
            "围绕真实认知缺口开展自主研究与备课：\n"
            "1. 先检索本地资料库 `library_read(action=\"search\")`；需要论文时调 `web_fetch(action=\"papers\")`，公开文档与网页调 `web_fetch(action=\"search\")`。\n"
            "2. 对关键来源调 `web_fetch(action=\"fetch\")` 或 `library_read(action=\"excerpt\")` 读取一手段落与页码锚点（如 `[Page N]`），确需长期入库时调 `web_fetch(action=\"import_url\")`。\n"
            "3. 严格区分「一手来源已核实（附标题/页码/链接）」与「模型推理」，备课内容直接对准用户当前缺失的前置概念或反例。"
        ),
        "evidence_markers": ["web_fetch", "library_read", "web_search", "search_academic_papers", "fetch_web_page"],
        "origin_note": "builtin web and paper verification skill",
    },
    {
        "skill_id": "practice",
        "aliases": ["$practice"],
        "kind": "tutor",
        "name": "真实环境微实践设计 (practice)",
        "description": (
            "结合学习者真实项目代码或学习资料设计最小可验证实践切片，保持 <ProjectRoot> 只读主权。"
            "Use when designing hands-on practice grounded in real workspace files or study materials."
        ),
        "triggers": [
            "$practice",
            "设计一个微练习",
        ],
        "body": (
            "真实环境实践设计原则：\n"
            "1. 先通过 `project_read` 或 `library_read` 锚定真实入口函数、测试或资料段落，绝不凭空编造脱离上下文的题库套题。\n"
            "2. 一次只聚焦一个关键决策点（写错会导致可见结果变化），明确输入状态与可观测通过信号。\n"
            "3. 严守工程只读边界：由学习者亲自修改 `<ProjectRoot>`，完成后用 `project_verify` 执行确定性校验。"
        ),
        "evidence_markers": ["验证", "输入", "边界"],
        "origin_note": "builtin grounded practice methodology",
    },
    {
        "skill_id": "assessment",
        "aliases": ["$assessment"],
        "kind": "tutor",
        "name": "独立掌握与闭卷检验 (assessment)",
        "description": (
            "执行诚实的闭卷回想检验与辅助度区分，拒绝复述式背诵，验证是否真正具备独立重建能力。"
            "Use for closed-book recall checks and independent mastery verification."
        ),
        "triggers": [
            "$assessment",
            "闭卷检验",
        ],
        "body": (
            "独立掌握与闭卷检验原则：\n"
            "1. 闭卷态下绝不泄露目标答案或完整代码；用最小反例、输出预测或约束重构题检验真实理解。\n"
            "2. 严格区分『看懂提示后做出（hint/guided/demonstrated）』与『无提示独立做出并经确定性验证（independent）』。\n"
            "3. 若学习者主动要求看答案，干脆利落讲清核心状态变化，并温和说明后续可在不看答案时再次验证独立掌握。"
        ),
        "evidence_markers": ["独立", "验证", "约束"],
        "origin_note": "builtin honest assessment methodology",
    },
    {
        "skill_id": "reflection",
        "aliases": ["$reflection"],
        "kind": "tutor",
        "name": "复盘迁移与间隔巩固 (reflection)",
        "description": (
            "在完成验证后提炼关键不变量、跨场景迁移条件与后续巩固节奏。"
            "Use when wrapping up a verified practice loop or transferring a concept across contexts."
        ),
        "triggers": [
            "$reflection",
            "带我复盘",
        ],
        "body": (
            "复盘与跨场景迁移原则：\n"
            "1. 不做空泛表扬；用两三句话提炼本次真正打通的不变量（是什么条件保证了正确性）。\n"
            "2. 指出一个跨场景迁移边界：如果输入规模、并发条件或学科语境改变，哪条假设会最先失效。\n"
            "3. 如需查看真实掌握与待复习状态，先调 `learning_inspect(action=\"truth\")` 读取服务端事实。"
        ),
        "evidence_markers": ["不变量", "迁移", "失效"],
        "origin_note": "builtin reflection and transfer methodology",
    },
    {
        "skill_id": "visual-image-generator",
        "kind": "action",
        "name": "教学配图生成",
        "description": (
            "为复杂架构、状态流、矩阵维度、注意力机制与概率直觉生成清晰教学配图（矢量架构图、示意图或概念插画），并内嵌到回复中。"
            "Use for 画图/配图/示意图/架构图/流程图/visualize/diagram/generate image requests."
        ),
        "triggers": [
            "画图",
            "配图",
            "画张图",
            "生成图片",
            "生图",
            "示意图",
            "架构图",
            "流程图",
            "状态图",
            "可视化图",
            "diagram",
            "flowchart",
            "generate image",
            "draw",
            "visualize",
            "illustration",
        ],
        "body": (
            "使用 `generate_image(...)` 为抽象结构生成清晰教学配图：\n"
            "1. 先提炼 3-6 个核心实体、状态流方向、张量形状或因果关系作为结构化 prompt。\n"
            "2. 机制图、架构图、流程图与几何直觉优先选 `style=\"diagram\"` 或 `\"illustration\"`；照片级材质选 `style=\"photorealistic\"`。\n"
            "3. 将工具返回的 `![标题](trainer-image://img_...)` 原样嵌入回答，并用简明文字对照图中节点讲解；禁止伪造图片路径。"
        ),
        "tools": ["generate_image"],
        "evidence_markers": ["trainer-image://", "generate_image"],
        "origin_note": "builtin visual generation skill",
    },
    {
        "skill_id": "library-curator",
        "kind": "action",
        "name": "资料库整理与归档",
        "description": (
            "围绕用户本地与在线学习资料执行目录梳理、建文件夹、重命名分组、归类移动与去重整理，并严格保持提案确认护栏。"
            "Use for 整理资料/新建文件夹/资料归档/资料分类/organize resources/curate library requests."
        ),
        "triggers": [
            "整理资料",
            "整理一下资料",
            "资料归档",
            "资料分类",
            "新建文件夹",
            "建个文件夹",
            "重命名文件夹",
            "资料整理",
            "organize resources",
            "organize library",
            "curate library",
        ],
        "body": (
            "整理资料库前先看清现状，所有写操作严格限制在 `<LibraryRoot>` 内：\n"
            "1. 先调用 `library_read(action=\"list_folders\")` 与 `library_read(action=\"list_resources\")` 掌握现有目录与资源归属。\n"
            "2. 创建/重命名目录或移动单份资源时调用 `library_organize(action=\"curate\", ...)`。\n"
            "3. 批量重构目录与多份文档归属时调用 `library_organize(action=\"organize\", ...)` 生成可预览确认的整理提案。"
        ),
        "tools": ["library_read", "library_organize", "library_write"],
        "evidence_markers": ["library_read", "library_organize", "library_write", "list_library_folders"],
        "origin_note": "builtin library curation skill",
    },
]


def builtin_front_matter(skill: dict[str, Any]) -> dict[str, str]:
    """Front matter shaped exactly like a parsed SKILL.md, for trigger matching."""

    triggers = [str(term) for term in skill.get("triggers") or []]
    aliases = [str(alias) for alias in skill.get("aliases") or []]
    front = {
        "name": str(skill["skill_id"]),
        "description": str(skill.get("description") or ""),
        "triggers": ", ".join(triggers),
    }
    if aliases:
        front["aliases"] = ", ".join(aliases)
    if skill.get("tools"):
        front["tools"] = ", ".join(str(tool) for tool in skill["tools"])
    if skill.get("evidence_markers"):
        front["evidence_markers"] = ", ".join(str(m) for m in skill["evidence_markers"])
    return front
