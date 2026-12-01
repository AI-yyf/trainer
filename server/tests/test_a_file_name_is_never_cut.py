"""A file name in stored text is never cut.

Seen with a real model on 2026-11-28, all on one learner turn —
``我在 refunds.py 里也碰到类似的超时重试问题，这次我想自己修，只给我一句提示就好。``:

* the stored next step read ``下一步：围绕 `refunds.py`、「里也碰到类似的超时重试问」 ，先在 `refunds.`
  里查看…`` (``先在 `refun` 里查看`` in a run whose temporary folder had a longer name): the open
  file's path was cut to 80 characters *before* its file name was taken, and the Chinese phrase was
  cut at twelve characters;
* the stored focus read ``当前聚焦点：我在 refunds``: the first clause was split at the dot of
  ``refunds.py``.

A file name is one token: neither a length cap nor a sentence end may fall inside it.
"""

from __future__ import annotations

import pytest

from app.api.router_domains.guided_focus import GuidedFocusDomainMixin
from app.specs.service import TaskSpecGenerator

THURSDAY_TURN = "我在 refunds.py 里也碰到类似的超时重试问题，这次我想自己修，只给我一句提示就好。"


def _focus_domain() -> GuidedFocusDomainMixin:
    return object.__new__(GuidedFocusDomainMixin)


# --- the stored focus & task title ------------------------------------------------


def test_the_focus_hint_keeps_a_file_name_whole() -> None:
    focus = _focus_domain().extract_focus_hint_from_message(THURSDAY_TURN)

    assert focus == "refunds.py 里也碰到类似的超时重试问题"


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        ("帮我看看 app.py", "帮我看看 app.py"),
        ("v3.11 的 match 语法该怎么理解？先给个例子", "v3.11 的 match 语法该怎么理解"),
        ("Fix app.py. Then run the tests", "Fix app.py"),
        ("Add retries to payments.py", "Add retries to payments.py"),
        ("为什么 example.com 解析失败, 我该先看哪里", "为什么 example.com 解析失败"),
        ("这是什么？", "这是什么"),
    ],
)
def test_a_dot_inside_a_word_is_not_the_end_of_the_clause(message: str, expected: str) -> None:
    assert _focus_domain().extract_focus_hint_from_message(message) == expected


def test_a_task_title_keeps_a_file_name_whole() -> None:
    generator = TaskSpecGenerator()

    assert generator._derive_title("Add retries to payments.py") == "Add retries to payments.py"
    assert generator._derive_title("给 payments.py 的 charge 加上超时重试。不要改测试。") == "给 payments.py 的 charge 加上超时重试"
    assert generator._derive_title("Write the handler. Cover the empty input.") == "Write the handler"
