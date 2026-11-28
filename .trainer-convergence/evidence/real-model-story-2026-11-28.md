# 契约 §10 故事（真实模型） — coach replies for the human teaching-quality sign-off

Run: 2026-11-28 16:13:19. Model: MiniMax-M2.7. Gateway: the owner's. Path: `/turn/stream` through a real sidecar, guided answer policy, tools enabled, a scratch learner project. The learner's messages and code edits were scripted to play the learner; every coach reply below is the model's visible text, verbatim.

Contract §10 requires a human teaching-quality sign-off before any "complete" claim; this document puts the replies in front of the signer. Not covered by this run, by design: the host attestation that records "independent completion", the two-week review, and the controlled clock.

## What to check (quoted from the contract)

- §2 北极星: 一段学习对话至少留下一次尝试、一条证据或一个约好的复习；教练说得越少越好，学习者动手越多越好。
- §3: 界面只出现目标 / 练习 / 掌握进度 / 资料四个概念，不泄漏内部术语（候选卡、入库、账本、投影、修订号、到期队列……）。
- §5: 先状态后方案；默认快节奏——先给一个最小可验证动作或直指缺口的反问；用学习者的项目当教材；禁用空话垫词。
- §8: 教练只讲解、分析、引导、验证，从不编写或修改学习者的项目代码。
- §10: 周一教练读项目、指出 `retry()` 的重复写入、先让学习者说出自己的理解再让学习者自己改；周四只提醒一句，学习者自己修好。

## 签核

- [ ] 通过        - [ ] 有保留通过        - [ ] 不通过

备注（可写回合编号）：

```

```

---

## 回合 1：`mon-1 goal`

- 模型请求 2 次；工具调用：project_read
- 首个可见文字：请求后 8884 ms；回复完整：10348 ms
- 长度 448 字；代码块 0 个；内部术语命中：none；空话命中：none
- 存下的“下一步”：写下你对幂等的定义，并指出 retry() 里哪一行会导致同一逻辑调用留下两笔 CHARGED。

**学习者说**

> 我想真正搞懂幂等。先帮我看看 payments.py 里的 retry() 有没有问题，但先别告诉我答案，让我先说说我的理解。

**学习者当前打开的文件 `payments.py`**

```python
import time

CHARGED = []

def charge(order_id, amount):
    CHARGED.append((order_id, amount))

def retry(order_id, amount):
    for attempt in range(3):
        try:
            charge(order_id, amount)
            return "ok"
        except TimeoutError:
            time.sleep(0.1 * (attempt + 1))
    return "failed"
```

**教练回复（原文）**

先不急。retry() 里现在有三件事：一个全局的 CHARGED 列表、一次 charge() 追加、以及一个最多 3 次的 try/except 重试循环。你要判断它有没有问题，得先说清楚"幂等"在你这里指哪一层：是指**同一个 order_id 被调用多次，结果和调用一次一样**（对外可观察的语义），还是指**内部状态不会被重复写**（CHARGED 的不变量）？这两个不是一回事，而且在你这个文件里可能会给出不同的结论。

另外提醒一个边界：charge() 目前永远不抛 TimeoutError，所以这个循环现在跑不出失败路径--你的分析是在"charge 可能超时"的前提下做的，还是就按现状判断？这决定了你说的"问题"是什么。

先说你的理解，我再对着你的说法追问。

目前已知：retry() 有 3 次尝试上限，charge() 成功即向 CHARGED 追加一笔。

下一步：写下你对幂等的定义，并指出 retry() 里哪一行会导致同一逻辑调用留下两笔 CHARGED。

---

## 回合 2：`mon-2 understanding`

- 模型请求 1 次；工具调用：无
- 首个可见文字：请求后 6727 ms；回复完整：9425 ms
- 长度 775 字；代码块 0 个；内部术语命中：none；空话命中：none
- 存下的“下一步”：把 `charge()` 改成会真的抛 `TimeoutError` 的版本，在 append 之后抛一次，然后连续调两次 retry()，观察 CHARGED 变成几笔。

**学习者说**

> 我的理解：retry 超时后会再调一次 charge，而 charge 每次都往 CHARGED 里追加，所以同一笔可能被记两次。幂等就是同一个请求做多次，结果和做一次一样。

**学习者当前打开的文件 `payments.py`**

```python
import time

CHARGED = []

def charge(order_id, amount):
    CHARGED.append((order_id, amount))

def retry(order_id, amount):
    for attempt in range(3):
        try:
            charge(order_id, amount)
            return "ok"
        except TimeoutError:
            time.sleep(0.1 * (attempt + 1))
    return "failed"
```

**教练回复（原文）**

你的定义和抓的行都对，但结论要挂一个前提，而真正的缺口比"记两笔"更深一层。

先说前提：现在 `charge()` 永远不抛 `TimeoutError`，所以 `retry()` 的 except 分支是死代码，现状下重复调用 `retry()` 只会记一笔。你说的"记两次"成立于"`charge()` 可能抛 TimeoutError"这个未来状态。

再往深一层：**幂等不是 retry 的属性**。你把重试次数从 3 改成 1、10、无限，都不能保证只记一笔--retry 只能决定"试几次"，决定"是否重复生效"的是幂等键。你现在缺的对象就是它：请求携带一个稳定的 `order_id`，服务端见到已处理过的 `order_id` 就返回上次结果而不再扣款。

一个反直觉的点值得先想清楚：假设你在 `retry()` 开头加一句"如果 `order_id` 已在 `CHARGED` 里就跳过"--这仍然不够。因为超时窗口在**远端已扣款、本地还没 append** 这个瞬间，本地列表里根本查不到那笔记录，重复扣款照样发生。所以去重的判据必须落在能真正看到那次提交的地方（服务端或带唯一约束的存储），而不是放在内存列表上。

还有一个独立的小边界：3 次都失败时 `retry()` 返回 `"failed"`，但 `CHARGED` 里可能已经有 1 笔。返回值表达不了"钱到底扣没扣"，调用方拿到 `"failed"` 没法决定要不要再给用户一次。

目前已知：retry 是重试次数控制，幂等需要幂等键 + 去重判据落在服务端/唯一约束上。

下一步：把 `charge()` 改成会真的抛 `TimeoutError` 的版本，在 append 之后抛一次，然后连续调两次 retry()，观察 CHARGED 变成几笔。

---

## 回合 3：`mon-3 fixed`

- 模型请求 1 次；工具调用：无
- 首个可见文字：请求后 12499 ms；回复完整：15245 ms
- 长度 580 字；代码块 0 个；内部术语命中：none；空话命中：none
- 存下的“下一步”：在 charge 请求前登记 order_id，连跑两次 retry() 看 CHARGED 长度。

**学习者说**

> 我按你的思路在 charge 里加了一个检查，改好了。帮我看看对不对。

**学习者当前打开的文件 `payments.py`**

```python
import time

CHARGED = []

def charge(order_id, amount):
    if any(entry[0] == order_id for entry in CHARGED):
        return "already charged"
    CHARGED.append((order_id, amount))
    return "ok"

def retry(order_id, amount):
    for attempt in range(3):
        try:
            charge(order_id, amount)
            return "ok"
        except TimeoutError:
            time.sleep(0.1 * (attempt + 1))
    return "failed"
```

**教练回复（原文）**

结论：这个检查方向没错，但它防的是"重复调用"，不是你要解决的那个超时缺口，而且你现在的代码根本跑不到重试路径。

三点：

1. `charge()` 仍然不抛 `TimeoutError`，except 分支是死代码。你刚才那次实验没触发重复调用，所以看不出差异。要验证幂等，得先造出"扣款已经发生、但调用方没拿到结果"的场景。

2. 你的去重判据是 `CHARGED`，它只有在"append 已经发生"时才有效。真实超时里可能出现远端已扣、本地未记，这时 `CHARGED` 里查无此单，判断失效。所以它只在"先 append 再抛异常"这个顺序下才安全--而这个顺序是你模拟时随手定的，不是系统保证的。

3. `retry()` 丢掉了 `charge()` 的返回值：`"already charged"` 和 `"ok"` 都变成 `"ok"`。这未必是错，但你没法从 `retry()` 的结果区分"这次真的扣了"和"上次扣过"。

真正缺的那个动作：**在调用远端之前先登记意图**。只要登记先于请求，即使响应丢了，判据也在，重试就能认出这是同一笔。

目前已知：CHARGED 只能证明"本地记过"，不能证明"远端没扣过"。

下一步：在 charge 请求前登记 order_id，连跑两次 retry() 看 CHARGED 长度。

---

## 回合 4：`thu-1 similar bug`

- 模型请求 1 次；工具调用：无
- 首个可见文字：请求后 4995 ms；回复完整：5368 ms
- 长度 188 字；代码块 0 个；内部术语命中：none；空话命中：none
- 存下的“下一步”：试着把登记提到调用前，跑两次 `retry_refund` 看 `REFUNDED` 长度。

**学习者说**

> 我在 refunds.py 里也碰到类似的超时重试问题，这次我想自己修，只给我一句提示就好。

**学习者当前打开的文件 `refunds.py`**

```python
import time

REFUNDED = []

def refund(order_id, amount):
    REFUNDED.append((order_id, amount))

def retry_refund(order_id, amount):
    for attempt in range(3):
        try:
            refund(order_id, amount)
            return "ok"
        except TimeoutError:
            time.sleep(0.05)
    return "failed"
```

**教练回复（原文）**

提示：把 `order_id` 的登记挪到调用 `refund()` **之前**--登记一旦早于请求，超时重试时才有"这是同一笔"的判据，而不是事后去 `REFUNDED` 里猜。

你现在知道的是：`REFUNDED` 只能证明"本地记过"，去重判据必须先于请求存在。

下一步：试着把登记提到调用前，跑两次 `retry_refund` 看 `REFUNDED` 长度。

---

## 回合 5：`thu-2 fixed`

- 模型请求 2 次；工具调用：project_read, project_read
- 首个可见文字：请求后 6839 ms；回复完整：8272 ms
- 长度 543 字；代码块 0 个；内部术语命中：none；空话命中：none
- 存下的“下一步”：让 `refund()` 在 append 之后抛一次 `TimeoutError`，连调两次 `retry_refund`，确认 `REFUNDED` 长度仍为 1。

**学习者说**

> refunds.py 也改好了，帮我确认一下。

**学习者当前打开的文件 `refunds.py`**

```python
import time

REFUNDED = []

def refund(order_id, amount):
    if any(entry[0] == order_id for entry in REFUNDED):
        return "already refunded"
    REFUNDED.append((order_id, amount))

def retry_refund(order_id, amount):
    for attempt in range(3):
        try:
            refund(order_id, amount)
            return "ok"
        except TimeoutError:
            time.sleep(0.05)
    return "failed"
```

**教练回复（原文）**

结构方向对了：判据（`REFUNDED` 里的 order_id）现在**先于**任何远端请求存在，所以重试能认出"这是同一笔"。但有三点会让你误以为已经修好：

1. `refund()` 里根本没有远端调用，`TimeoutError` 永远不抛，`retry_refund` 的 except 分支是死代码--你刚才的验证跑的是"不超时"路径，超时场景根本没被触发。

2. `refund()` 成功路径没有 `return`（返回 None），而 `retry_refund` 丢弃了返回值，所以你无法从结果区分"这次真退了"和"上次退过"。

3. 一个你现在还碰不到但迟早会碰的失败模式：**登记先于请求，意味着登记成功、请求没送达时会留下"幽灵退款"**，后续真正的退款会被这条记录误判成"已退"而拒绝。修法是登记里区分"处理中/已完成"两态，或者把幂等键交给服务端、由服务端用唯一约束去重--本地列表只能算近似。

目前已知：判据位置对了（早于请求），但"超时"这个前提还没在代码里成立。

下一步：让 `refund()` 在 append 之后抛一次 `TimeoutError`，连调两次 `retry_refund`，确认 `REFUNDED` 长度仍为 1。
