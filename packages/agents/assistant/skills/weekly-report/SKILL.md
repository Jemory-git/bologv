---
name: weekly-report
uiName: 生成周报
description: 汇总最近一周的代码改动并生成结构化周报。用户要求写周报、周总结、本周进展、阶段汇报时使用。
---

1. 确认目标仓库：先执行 `git rev-parse --show-toplevel`。不是 git 仓库时停下来询问用户目标目录，不要猜测。

2. 取本周提交：`git log --since="7 days ago" --date=short --pretty=format:"%h %ad %s"`。提交信息含糊（如 "fix"、"update"）的先记下 hash，留到第 4 步补细节。

3. 取改动范围：`git diff --stat "@{7 days ago}" HEAD`，按顶层目录归类，找出改动最集中的模块，作为「本周重点」的候选。

4. 需要细节时用 read_file 读关键文件；只有提交信息且无法判断内容时，用 `git show <hash> --stat` 补改动面。不要凭 commit 标题猜测实现。

5. 按以下结构输出 Markdown：

   - **本周概览**：3 条以内，每条一句话，说明做了什么、影响到哪里
   - **按模块分组的改动**：模块 → 关键变更 → 涉及文件
   - **风险与待办**：未完成的改动、被跳过的测试、临时绕过方案、需要用户确认的判断

6. 保存为 `weekly-report-<yyyy-mm-dd>.md` 并给出文件绝对路径。同名文件已存在时不覆盖，按写入工具返回的说明改存待应用区同名路径，汇报时以实际落点为准。明确区分「来自 diff 的事实」与「需要用户确认的推断」。
