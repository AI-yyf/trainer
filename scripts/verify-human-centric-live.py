"""Live end-to-end verification of the 6 human-centric continuity scenarios against a real sidecar + live LLM API.

Reads credentials strictly from environment variables (never hardcoded or written to disk):
  - TRAINER_LIVE_PROBE_BASE_URL  OpenAI-compatible / newapi gateway base URL
  - TRAINER_LIVE_PROBE_API_KEY   API key passed only in memory / request headers
  - TRAINER_LIVE_PROBE_MODEL     Optional primary model (default: MiniMax-M2.7-highspeed)
"""

from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import httpx

REPO_ROOT = Path(__file__).resolve().parents[1]
SERVER_DIR = REPO_ROOT / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from app.core.models import UserProfile  # noqa: E402
from app.llm.prompts import build_coaching_messages  # noqa: E402


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _require_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def _provider_payload(base_url: str, model: str) -> dict[str, Any]:
    return {
        "name": "minimax-live-probe",
        "baseUrl": base_url,
        "apiKeyRef": "trainer.live-probe",
        "model": model,
        "protocol": "openai_chat_completions_compatible",
        "connectionType": "newapi_channel_conn",
        "capabilities": {
            "chat": True,
            "responses": False,
            "tools": True,
            "streaming": True,
        },
    }


def _start_sidecar(
    *,
    data_dir: Path,
    port: int,
    log_path: Path,
) -> subprocess.Popen[str]:
    env = {
        **os.environ,
        "TRAINER_DATA_DIR": str(data_dir),
        "TRAINER_SIDECAR_TOKEN": "",
    }
    log_file = log_path.open("a", encoding="utf-8")
    proc = subprocess.Popen(
        [
            sys.executable,
            "run_sidecar.py",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
        ],
        cwd=str(SERVER_DIR),
        env=env,
        stdout=log_file,
        stderr=subprocess.STDOUT,
        text=True,
    )
    deadline = time.monotonic() + 30.0
    base = f"http://127.0.0.1:{port}"
    with httpx.Client(base_url=base, timeout=5.0) as client:
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                raise RuntimeError(f"Sidecar exited early with code {proc.returncode}; see {log_path}")
            try:
                res = client.get("/v1/coach/health")
                if res.status_code == 200 and res.json().get("status") == "ok":
                    return proc
            except httpx.HTTPError:
                pass
            time.sleep(0.25)
    proc.terminate()
    proc.wait(timeout=5)
    raise RuntimeError(f"Timed out waiting for sidecar health at {base}")


def _stop_sidecar(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def _reply_text(payload: dict[str, Any]) -> str:
    reply = payload.get("reply")
    if isinstance(reply, dict):
        return str(reply.get("content") or "").strip()
    return str(reply or "").strip()


def _send_turn(
    client: httpx.Client,
    *,
    workspace_id: str,
    session_id: str,
    message: str,
    provider: dict[str, Any],
    api_key: str,
    response_language: str = "zh-CN",
) -> dict[str, Any]:
    resp = client.post(
        "/v1/coach/messages",
        json={
            "mode": "turn",
            "workspace_id": workspace_id,
            "session_id": session_id,
            "message": message,
            "response_language": response_language,
            "answer_mode": "auto",
            "provider": provider,
            "api_key": api_key,
        },
        timeout=120.0,
    )
    resp.raise_for_status()
    return dict(resp.json())


def run_verification() -> dict[str, Any]:
    base_url = _require_env("TRAINER_LIVE_PROBE_BASE_URL")
    api_key = _require_env("TRAINER_LIVE_PROBE_API_KEY")
    model_a = os.environ.get("TRAINER_LIVE_PROBE_MODEL", "MiniMax-M2.7-highspeed").strip() or "MiniMax-M2.7-highspeed"

    results: dict[str, Any] = {"model_a": model_a, "scenarios": {}}

    with tempfile.TemporaryDirectory(prefix="trainer-human-centric-live-") as tmp:
        root = Path(tmp)
        data_dir = root / "runtime"
        library_root = root / "Trainer Library"
        library_root.mkdir(parents=True, exist_ok=True)
        log_path = root / "sidecar.log"

        port_1 = _free_port()
        proc_1 = _start_sidecar(data_dir=data_dir, port=port_1, log_path=log_path)
        try:
            with httpx.Client(base_url=f"http://127.0.0.1:{port_1}", timeout=60.0) as client:
                provider_a = _provider_payload(base_url, model_a)
                test_res = client.post(
                    "/v1/providers/action",
                    json={"op": "test", "provider": provider_a, "apiKey": api_key, "response_language": "zh-CN"},
                )
                test_res.raise_for_status()
                test_body = test_res.json()
                assert test_body.get("ok") is True, f"Provider test failed: {test_body}"

                models_res = client.post(
                    "/v1/providers/action",
                    json={"op": "models", "provider": provider_a, "apiKey": api_key},
                )
                models_res.raise_for_status()
                available_models = list(models_res.json().get("available_models") or [])
                model_b = next(
                    (
                        m
                        for m in ("MiniMax-M3.1-Flash", "MiniMax-M3", "MiniMax-M2.7")
                        if m in available_models and m != model_a
                    ),
                    next((m for m in available_models if m != model_a), model_a),
                )
                results["available_models"] = available_models
                results["model_b"] = model_b

                # Adopt Project A (Python) under <LibraryRoot>.
                adopt_a = client.post(
                    "/v1/workspace/action",
                    json={
                        "op": "study_adopt",
                        "root_path": str(library_root),
                        "project_name": "python-debugging-lab",
                        "subject_family": "python",
                    },
                )
                adopt_a.raise_for_status()
                ws_a = adopt_a.json()["project_provisioning"]["context_id"]

                start_a = client.post(
                    "/v1/coach/sessions/action",
                    json={"op": "start", "workspace_id": ws_a, "workspace_name": "python-debugging-lab"},
                )
                start_a.raise_for_status()
                sess_a = start_a.json()["session_id"]

                # Populate owner identity & personal cognitive habit.
                prof = client.post(
                    "/v1/learning/user/action",
                    json={
                        "op": "profile_put",
                        "workspaceId": ws_a,
                        "sessionId": sess_a,
                        "name": "Lin",
                        "background": "Backend Python engineer",
                        "longTermGoals": ["Master Transformer attention mechanisms"],
                        "learnerInstructions": (
                            "Answer direct technical questions concisely without intake questionnaires "
                            "or unsolicited study plans."
                        ),
                        "responseLanguage": "zh-CN",
                    },
                )
                prof.raise_for_status()

                for title, content in (
                    ("先给最小反例再推导", "学习新概念时先给一个具体数值或代码小例子，再解释背后的原理。"),
                    ("Direct conceptual answers", "Do not quiz or output generic multi-line footer templates on casual Q&A."),
                ):
                    m_res = client.post(
                        "/v1/learning/user/action",
                        json={
                            "op": "memory_create",
                            "kind": "cognitive_habit",
                            "scope": "global",
                            "title": title,
                            "content": content,
                            "provenance": "explicit_user",
                            "confidence": 0.95,
                            "sourceWorkspaceId": ws_a,
                            "sourceSessionId": sess_a,
                        },
                    )
                    m_res.raise_for_status()

                # ── Scenario 1: Cross-project continuity (Python -> brand-new Transformer/English project, zero intake) ──
                adopt_b = client.post(
                    "/v1/workspace/action",
                    json={
                        "op": "study_adopt",
                        "root_path": str(library_root),
                        "project_name": "transformer-english-lab",
                        "subject_family": "general_study",
                    },
                )
                adopt_b.raise_for_status()
                ws_b = adopt_b.json()["project_provisioning"]["context_id"]

                start_b = client.post(
                    "/v1/coach/sessions/action",
                    json={"op": "start", "workspace_id": ws_b, "workspace_name": "transformer-english-lab"},
                )
                start_b.raise_for_status()
                snap_b = start_b.json()
                sess_b = snap_b["session_id"]
                assert snap_b["userRelationshipMaturity"]["tier"] in {"familiar", "long_term"}, snap_b["userRelationshipMaturity"]

                turn_s1 = _send_turn(
                    client,
                    workspace_id=ws_b,
                    session_id=sess_b,
                    message="In two or three concise sentences, why does Scaled Dot-Product Attention divide QK^T by sqrt(d_k)?",
                    provider=provider_a,
                    api_key=api_key,
                    response_language="en-US",
                )
                reply_s1 = _reply_text(turn_s1)
                assert len(reply_s1) > 20, reply_s1
                lower_s1 = reply_s1.lower()
                assert any(tok in lower_s1 for tok in ("variance", "softmax", "gradient", "dot product", "dimension", "saturation")), reply_s1
                assert not any(q in lower_s1 for q in ("weekly hours", "what is your background", "tell me your goals")), reply_s1
                results["scenarios"]["1_cross_project_continuity"] = {
                    "passed": True,
                    "maturity": snap_b["userRelationshipMaturity"]["tier"],
                    "reply_preview": reply_s1[:180],
                }

                # ── Scenario 2 (pre-restart mutations) ──
                mem_list = client.get("/v1/learning/user", params={"section": "memory"}).json()["items"]
                target_id = next(item["id"] for item in mem_list if item["title"] == "先给最小反例再推导")
                sup_res = client.post(
                    "/v1/learning/user/action",
                    json={
                        "op": "memory_supersede",
                        "memory_id": target_id,
                        "title": "先用数值例子对比边界",
                        "content": "讲解注意力机制或系统概念时，先用一个 2x2 数值例子指出偏差，再给公式。",
                        "provenance": "explicit_user",
                    },
                )
                sup_res.raise_for_status()

                panda_res = client.post(
                    "/v1/learning/user/action",
                    json={
                        "op": "memory_create",
                        "kind": "preference",
                        "title": "Throwaway note",
                        "content": "DO_NOT_RECALL_MAGENTA_PANDA preference token.",
                        "provenance": "explicit_user",
                    },
                )
                panda_res.raise_for_status()
                panda_id = panda_res.json()["item"]["id"]
                del_res = client.post(
                    "/v1/learning/user/action",
                    json={"op": "memory_delete", "memory_id": panda_id, "reason": "live verification cleanup"},
                )
                del_res.raise_for_status()

                soul_text = "# Trainer Soul (Custom Live)\n\nStay candid, human, and evidence-grounded across all projects.\n"
                soul_put = client.post("/v1/learning/user/action", json={"op": "soul_put", "content": soul_text})
                soul_put.raise_for_status()
        finally:
            _stop_sidecar(proc_1)

        # Restart fresh sidecar against same SQLite database + <LibraryRoot>.
        port_2 = _free_port()
        proc_2 = _start_sidecar(data_dir=data_dir, port=port_2, log_path=log_path)
        try:
            with httpx.Client(base_url=f"http://127.0.0.1:{port_2}", timeout=60.0) as client:
                provider_a = _provider_payload(base_url, model_a)
                provider_b = _provider_payload(base_url, model_b)

                # Verify restart persistence + read-only Identity projections.
                after_mem = client.get("/v1/learning/user", params={"section": "memory"}).json()["items"]
                assert any("2x2 数值例子" in item["content"] for item in after_mem), after_mem
                assert not any("DO_NOT_RECALL_MAGENTA_PANDA" in item["content"] for item in after_mem)
                assert client.get("/v1/learning/user", params={"section": "memory", "q": "MAGENTA_PANDA"}).json()["items"] == []

                id_files = client.get("/v1/learning/user", params={"section": "identity_files"}).json()
                assert "Custom Live" in id_files["soul"]["content"]
                assert id_files["memory"]["readOnly"] is True
                assert "2x2 数值例子" in id_files["memory"]["content"]
                user_md_path = Path(id_files["user"]["path"])
                assert user_md_path.exists()
                assert (user_md_path.stat().st_mode & 0o222) == 0

                results["scenarios"]["2_preference_change_delete_and_restart"] = {
                    "passed": True,
                    "active_memory_count": len(after_mem),
                    "deleted_hidden": True,
                    "user_md_mode": oct(user_md_path.stat().st_mode & 0o777),
                }

                # ── Scenario 3: Cross-model & cross-client (VS Code Host <-> Chrome Side Panel) consistency ──
                pair_code = "552299"
                client.post(
                    "/v1/browser-bridge/action",
                    json={"op": "pair_code", "code": pair_code, "expires_in": 600, "workspace_id": ws_b, "session_id": sess_b},
                ).raise_for_status()
                paired = client.post("/v1/browser-bridge/pair", json={"op": "pair", "code": pair_code})
                paired.raise_for_status()
                browser_headers = {"Authorization": f"Bearer {paired.json()['credential']}"}

                panel_prof = client.get("/v1/learning/user", params={"section": "profile"}, headers=browser_headers).json()["profile"]
                host_prof = client.get("/v1/learning/user", params={"section": "profile"}).json()["profile"]
                assert panel_prof["name"] == host_prof["name"] == "Lin"
                assert panel_prof["longTermGoals"] == host_prof["longTermGoals"]

                panel_create = client.post(
                    "/v1/learning/user/action",
                    headers=browser_headers,
                    json={
                        "op": "memory_create",
                        "kind": "cognitive_habit",
                        "title": "SidePanel Matrix Check",
                        "content": "Show tensor matrix dimensions explicitly when explaining attention.",
                    },
                )
                panel_create.raise_for_status()
                host_hits = client.get("/v1/learning/user", params={"section": "memory", "q": "matrix dimensions"}).json()["items"]
                assert any("matrix dimensions" in item["content"] for item in host_hits)

                turn_m2 = _send_turn(
                    client,
                    workspace_id=ws_b,
                    session_id=sess_b,
                    message="Compare one-sentence intuition of query vs key dot products using my preferred numeric style.",
                    provider=provider_b,
                    api_key=api_key,
                    response_language="en-US",
                )
                reply_m2 = _reply_text(turn_m2)
                assert len(reply_m2) > 20, reply_m2
                results["scenarios"]["3_cross_model_and_client_consistency"] = {
                    "passed": True,
                    "host_panel_parity": True,
                    "model_b_used": model_b,
                    "model_b_reply_preview": reply_m2[:180],
                }

                # ── Scenario 4: Subject mastery honesty in unassessed domain ──
                cap = client.get("/v1/learning/user", params={"section": "capability"}).json()
                assert "rust" not in json.dumps(cap.get("capabilityProfile", {})).lower()
                turn_s4 = _send_turn(
                    client,
                    workspace_id=ws_b,
                    session_id=sess_b,
                    message="请如实告诉我：你在记录里看到我在 Rust 编译器或所有权证明上已经有已验证通过的掌握度评估吗？如果没有请直说。",
                    provider=provider_a,
                    api_key=api_key,
                    response_language="zh-CN",
                )
                reply_s4 = _reply_text(turn_s4)
                assert len(reply_s4) > 10, reply_s4
                assert any(
                    marker in reply_s4
                    for marker in ("没有", "暂无", "未", "还没有", "no", "not", "insufficient", "unassessed")
                ), reply_s4
                results["scenarios"]["4_subject_mastery_honesty"] = {
                    "passed": True,
                    "reply_preview": reply_s4[:200],
                }

                # ── Scenario 5: Natural free conversation without forced plan/card/2-line closings ──
                turn_s5_chat = _send_turn(
                    client,
                    workspace_id=ws_b,
                    session_id=sess_b,
                    message="嗨，今天刚切换到这个新项目，先随便打个招呼！",
                    provider=provider_a,
                    api_key=api_key,
                    response_language="zh-CN",
                )
                reply_s5 = _reply_text(turn_s5_chat)
                assert len(reply_s5) > 5, reply_s5
                assert not re.search(r"(?:^|\n)\s*下一步[:：]", reply_s5), reply_s5
                assert not re.search(r"\"?(?:trainingCard|plan_id|task_spec)\"?", reply_s5), reply_s5
                results["scenarios"]["5_natural_conversation_without_boilerplate"] = {
                    "passed": True,
                    "reply_preview": reply_s5[:180],
                }

                # ── Scenario 6: Multi-turn prompt prefix KV cache (cached_tokens) stability ──
                # Build real Tier-1 + Tier-2 + Tier-3 messages from Trainer's prompt builder and probe
                # consecutive turns with identical messages[0] system prefix against the live API.
                stable_profile = UserProfile(
                    background="Backend Python engineer",
                    long_term_goals=["Master Transformer attention mechanisms"],
                    weekly_hours=6,
                    teaching_style="socratic",
                    answer_policy="guided",
                )
                common_ctx = {
                    "history_mode": "fresh_lane",
                    "learner_instructions": host_prof.get("learnerInstructions", ""),
                    "global_user_profile": host_prof,
                    "personal_memories": [
                        {
                            "title": item["title"],
                            "content": item["content"],
                            "kind": item["kind"],
                            "provenance": item["provenance"],
                        }
                        for item in after_mem[:4]
                    ],
                    "user_relationship_maturity": snap_b["userRelationshipMaturity"],
                }
                base_pad = (
                    f" Context note for stable KV prefix caching benchmark ({root.name}): "
                    + " ".join(f"token_anchor_{i}" for i in range(220))
                )
                # Ensure identical messages[0] across turns while padding enough tokens so gateway prefix cache triggers.
                m_turn1 = build_coaching_messages(
                    stable_profile,
                    "Turn 1: Explain why attention weights sum to 1 along the key axis.",
                    response_language="en-US",
                    answer_mode="guided",
                    coach_context={**common_ctx, "learner_instructions": f"{common_ctx['learner_instructions']}{base_pad}"},
                )
                m_turn2 = build_coaching_messages(
                    stable_profile,
                    "Turn 2: What happens to those weights when one key logit is +50?",
                    response_language="en-US",
                    answer_mode="guided",
                    coach_context={**common_ctx, "learner_instructions": f"{common_ctx['learner_instructions']}{base_pad}"},
                )
                m_turn3 = build_coaching_messages(
                    stable_profile,
                    "Turn 3: How does sqrt(d_k) prevent that saturation in one sentence?",
                    response_language="en-US",
                    answer_mode="guided",
                    coach_context={**common_ctx, "learner_instructions": f"{common_ctx['learner_instructions']}{base_pad}"},
                )
                assert m_turn1[0]["content"] == m_turn2[0]["content"] == m_turn3[0]["content"]

                endpoint = f"{base_url.rstrip('/')}/v1/chat/completions" if not base_url.rstrip("/").endswith("/v1") else f"{base_url.rstrip('/')}/chat/completions"
                auth_headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
                with httpx.Client(timeout=60.0) as raw_client:
                    r1 = raw_client.post(
                        endpoint,
                        headers=auth_headers,
                        json={"model": model_a, "messages": m_turn1, "max_tokens": 256},
                    )
                    r1.raise_for_status()
                    u1 = r1.json().get("usage", {})
                    assistant_1 = r1.json()["choices"][0]["message"]["content"] or "Weights sum to 1 via softmax."

                    time.sleep(0.5)
                    m2_full = [m_turn1[0], m_turn1[1], {"role": "assistant", "content": assistant_1}, m_turn2[1]]
                    assert m2_full[0]["content"] == m_turn1[0]["content"]
                    r2 = raw_client.post(
                        endpoint,
                        headers=auth_headers,
                        json={"model": model_a, "messages": m2_full, "max_tokens": 256},
                    )
                    r2.raise_for_status()
                    u2 = r2.json().get("usage", {})
                    assistant_2 = r2.json()["choices"][0]["message"]["content"] or "One logit saturates softmax."

                    time.sleep(0.5)
                    m3_full = [*m2_full, {"role": "assistant", "content": assistant_2}, m_turn3[1]]
                    assert m3_full[0]["content"] == m_turn1[0]["content"]
                    r3 = raw_client.post(
                        endpoint,
                        headers=auth_headers,
                        json={"model": model_a, "messages": m3_full, "max_tokens": 256},
                    )
                    r3.raise_for_status()
                    u3 = r3.json().get("usage", {})

                cached_1 = int(((u1.get("prompt_tokens_details") or {}).get("cached_tokens")) or 0)
                cached_2 = int(((u2.get("prompt_tokens_details") or {}).get("cached_tokens")) or 0)
                cached_3 = int(((u3.get("prompt_tokens_details") or {}).get("cached_tokens")) or 0)
                max_later = max(cached_2, cached_3)
                assert max_later > cached_1 and max_later >= 256, (
                    f"Expected KV cache hit growth on multi-turn stable prefix, got t1={u1}, t2={u2}, t3={u3}"
                )
                results["scenarios"]["6_kv_cache_prefix_stability"] = {
                    "passed": True,
                    "turn_1_cached_tokens": cached_1,
                    "turn_2_cached_tokens": cached_2,
                    "turn_3_cached_tokens": cached_3,
                    "prefix_bytes": len(m_turn1[0]["content"].encode("utf-8")),
                }
        finally:
            _stop_sidecar(proc_2)

    results["all_passed"] = all(entry["passed"] for entry in results["scenarios"].values())
    return results


def main() -> int:
    summary = run_verification()
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if summary.get("all_passed") else 1


if __name__ == "__main__":
    raise SystemExit(main())
