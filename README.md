<a id="readme-top"></a>

<div align="center">

<img src="docs/banner.webp" alt="Yggdrasil：一棵发光的树，根是 Claude Code、Codex、Antigravity" width="100%">

# Yggdrasil

**一个 AI 干，还是摆个阵型？拿你自己的活比一比。**

装在你自己电脑上的软件（Mac；Windows 是测试版）。9 种阵型，让 Claude Code、Codex、Antigravity 按不同的打法配合。<br>两种打法做同一件活，出一张成绩单，你收下赢的那份。

<sub>原来叫「中控」，67 版起改名。</sub>

简体中文 | [English](README.en.md)

<a href="接手以来的新功能.md"><img src="https://img.shields.io/badge/version-75-b8963f?style=flat-square&labelColor=16221f" alt="version 75"></a> <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%28beta%29-4d6660?style=flat-square&labelColor=16221f" alt="platform macOS | Windows (beta)"> <a href="开发说明.md"><img src="https://img.shields.io/badge/tests-1000%2B-3f7d62?style=flat-square&labelColor=16221f" alt="1000+ tests"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-b8963f?style=flat-square&labelColor=16221f" alt="license MIT"></a> <img src="https://img.shields.io/badge/web%20app-0%20npm%20dependencies-3f7d62?style=flat-square&labelColor=16221f&logo=nodedotjs&logoColor=white" alt="web app: 0 npm dependencies"><br><img src="https://img.shields.io/badge/Claude%20Code-D97757?style=flat-square&logo=claude&logoColor=white" alt="Claude Code"> <img src="https://img.shields.io/badge/Codex-3b3f5c?style=flat-square" alt="Codex"> <img src="https://img.shields.io/badge/Antigravity-8E75B2?style=flat-square" alt="Antigravity">

[快速开始](#快速开始) · [使用说明](使用说明.md) · [六个想法](#六个想法) · [认识团队](#认识一下这支团队) · [工作原理](#工作原理) · [常见问题](#常见问题) · [微信群](#微信群) · [更新记录](接手以来的新功能.md)

</div>

---

<img src="docs/demo.webp" alt="演示：写一句就开工，一根新的丝从根长到枝头；做完亮金灯，看过改动点收下；把枝拖到另一条根上就换一家做" width="100%">

<p align="center"><sub>界面是真的，项目和内容是演示用的虚构数据。</sub></p>

## 它是什么

几个 AI 一起上，就比一个强吗？有时候是，有时候只是多花了几倍的钱。排行榜答不了这个问题：别人的平均值，不等于你这个项目的答案。

**Yggdrasil 让你用自己的活试出来。**

- **挑一种阵型。** 先看活难在哪，再选怎么打：一个写一个审，两个 AI 赛马，先画图纸等你点头……一共 9 种，点一下，它自己走完。
- **比一比。** 两种阵型从同一个起点做同一件活，写代码的是同一个 AI，只有阵型不同。裁判不知道哪份是谁做的。成绩单上写清谁做对了、谁漏了、花了多少，你收下赢的那份，活也就做完了。
- **外面的也能上场。** 网上整套的 harness，粘一个 GitHub 地址，就能当一个阵型来比。别人写的阵型，放一个文件进来就能用。

比得多了，每个项目都攒出自己的战绩：什么活一个 AI 就够，什么活值得摆阵。

<table><tr>
<td width="50%"><img src="docs/score-solo.webp" alt="成绩单：这件活，单挑就够了。两份都做对了，写审改花了 2.3 倍的钱，没多换来什么" width="100%"></td>
<td width="50%"><img src="docs/score-harness.webp" alt="成绩单：careful 值这个钱。花了单挑 1.5 倍的钱，但单挑漏了 1 处会出错的地方，它没漏" width="100%"></td>
</tr></table>

这两张是真跑出来的，在一个试验用的记账小项目上，各比了一场。左边那件活是导入银行账单，两份都做对，多花的钱白花了。右边那件是把账本导出成表格：单挑那份会把账本自己盖掉，带着一套外置 harness 做的那份拦住了。（careful 是我们写的小例子，只有两条技能。）

## 平时怎么用

你只跟项目经理说话，拆活、派活、验收都归它。后端大师、审查官、文案高手这些职位各干各的，写软件、做调研、写稿子都行。

打开总览，你会看到一棵会动的树，它就是操作台。平时很安静，有人干活，才有一道光从根走到枝头。

<img src="docs/how.webp" alt="怎么看这棵树：根是三家 AI，主干是项目经理，枝是各个职位；光表示正在干活，金灯表示做完了等你收" width="100%">

| 你想…… | 在树上怎么做 |
| --- | --- |
| **看**谁在忙 | 找光。亮到哪根枝，就是谁在干活；金灯是等你，发红是没做成 |
| **交**一件活 | 在最底下选好职位，写一句要做什么，点「开工」，一根新的丝当场从根长到枝头 |
| **收**做完的活 | 点亮着金灯的枝，看过改动，再点「收下」或「不要」 |
| **换**一家来做 | 把枝的名字拖到另一条根上，点「确认更换」 |

<sub>从树上直接开工，要先在「设置 → 额度」打开「派一次活，自己走完」，默认关着。写代码的职位能直接开工；交给其他职位的，会先记到任务图上，跟项目经理说一声就派。</sub>

跟自己开几个窗口比，差在这几处：

| | 自己开几个窗口 | 有了 Yggdrasil |
| --- | --- | --- |
| **该上几个 AI** | 凭感觉，多开几个试试 | 看活难在哪，挑一种打法，走完给你一页验收单 |
| **派活** | 来回复制粘贴 | 说一句，项目经理拆好再派 |
| **看进度** | 一个个点开问 | 一页看清谁在做、做到哪 |
| **额度用完** | 干等，或者换一家从头讲 | 只要还有别家能接，小时工就在同一份副本里接着写；连项目经理也能点一下换到别家 |
| **改代码** | 几家改同一份文件，互相盖掉 | 各改各的副本，合格了才合并 |
| **要你定的事** | 埋在聊天记录里 | 排在同一页，给了选项的点一下就回 |
| **事后想查** | 翻对话 | 执行记录查谁做的，决定记录查为什么 |

点进一个项目，看到的是它自己的树：左边是做完的，一片叶子一件活；中间是正在做的；右边是接下来的。

<img src="docs/project.webp" alt="项目页是这个项目自己的树：左边是做完的，一片叶子一件活；中间正在做，光走到枝头；右边是接下来的" width="100%">

## 一天是怎么过的

比如你想做一个笔记软件，叫「星图笔记」。

早上你说一句：「首版只做三件事，记笔记、连笔记、找笔记。」项目经理问清两个含糊的地方，排出一张有先后的任务图。调研员去看同类软件怎么做，点子王出三个首页方案。你挑了一个，前端大师和后端大师就各自在一份独立的代码副本里动手，碰不到你的原文件。

中午，后端大师的额度用完了。小时工接着它写到一半的代码往下做。

下午，屏幕边上的胶囊亮起一个橙色的数字：「首页的背景用 A 还是 B？」你点了 A，接着忙自己的。

晚上你回来，这批改动验过、审过、合好了。哪一步是谁做的、记下的决定为什么这么定，都查得到。哪次合并不满意，还能撤回。

## 六个想法

### 1. 一个 AI 能干完的活，不上两个

多开几个 AI，不一定更好，得看活难在哪。先找到像你的那一句，再挑阵型：选一种，点「开打」，它自己走完，给你一页验收单。看过改动，再点「收下」或「不要」。

| 你的难处 | 阵型 | 怎么打 |
| --- | --- | --- |
| 不难，直接做 | **单挑** | 一个 AI 从头做到尾。先用它 |
| 总是差一点就交了 | **自查** | 一个 AI 做完，自己从头查一遍再交 |
| 项目太大，怕改漏 | **探路** | 先派几个分身分头看清楚，再由一个 AI 动手 |
| 活太大，拆得开 | **蜂群** | 一个主将把活拆开，交给自己的几个分身同时写 |
| 自己也没想清楚 | **图纸** | 先画清楚要做成什么，你点头了再动手 |
| 改来改去老不对 | **循环** | 写完就跑项目自己的测试，没过换个新对话接着改，最多 4 轮，留最好的一轮 |
| 一长串事，怕做歪 | **逐件** | 拆成几件，做一件审一件，审过了再做下一件 |
| 错不起 | **写审改** | 一个写，一个审，再改一次；写和审可以是两家 |
| 说不准哪条路对 | **赛马** | 两个 AI 各做一份，谁过得多收谁的；一样多，请裁判挑 |

每个阵型都写着什么活别用它、凭什么说它有用。探路、图纸、逐件还没正经比过，页面上就写「没比过」。

**每种阵型，树都长得不一样。** 在「阵型」页选一种，那棵树就重新编成它的样子：蜂群分成三股再合拢，循环盘着往上，图纸先编一个空笼子、收进「你点头」那个窄口。平时树是暗的，有活在跑才亮，光走到哪一步，就是做到哪一步。

<img src="docs/formations-nine.webp" alt="九种阵型，树各长成一个样子" width="100%">

**一个阵型就是一个文件**，写清谁上、怎么配合、什么时候停。自己写一个，或者拿别人写的，在「阵型」页点「加一个阵型」放进来，马上能用；哪一行写错了，会标出来，告诉你怎么改。格式和投稿办法看 [投稿阵型](投稿阵型.md)。

<img src="docs/formation-loop.webp" alt="循环：没过就接着改，一轮一根柱子，标着「最好」的会留下" width="100%">

我们让蜂群给一个小网站补登录、注册、找回密码三页。主将看完说，样式和校验脚本都一样，分出去也是各抄一份，就自己写完了。换成英文、日文、韩文三版首页，互不相干，三个分身才一起动手。

<img src="docs/formation-swarm.webp" alt="蜂群：一个主将带着三个分身，各写一块" width="100%">

我们拿图纸给一个记账小项目加了句「每个月想控制在 3000 块以内，快超了提醒我」。它没急着写，先画出来问：这个月光房租就 3200，算不算进去？补一句「房租不算」，它才动手。

<img src="docs/formation-blueprint.webp" alt="阵型页：图纸画好了，树上的光停在「你点头」那个窄口，等你点头" width="100%">

我们让赛马去读各种写法的金额，像「¥32.5」「一万二」「五毛」。两份都过了测试，裁判挑了第 1 份：它还读得懂「五毛钱」「100元整」，另一份读不懂。

我们拿自己做过的 5 件活比了一次：单挑，5 件全做对；写审改，花费约 1.5 倍，没审出必须修的。只有 5 件，测试也事先给它看了，别当定论。

**先单挑，不放心再比一比。** 平时让一个 AI 做一份，只花一份的额度。做完看着不放心，点「再来一份比比」：做好的那份直接算一边，不用重做，只补另一种阵型的一份，再请一次裁判，开之前会写大概还要花多少。项目经理平时派出去的活也一样，做完还没收的都能补一份来比。两边从同一个提交开始，拿同一份派活单，写代码的是同一个模型。做完出成绩单，写明哪一处会出错、花了多少，你看过改动再收。比过的都记着，下次先告诉你这个项目以前比出来什么结果，多半就不用再比了。

<img src="docs/solo-first.webp" alt="单挑做完了：右边能看改动、收下，不放心就点「再来一份比比」" width="100%">

**外面的 harness 也能拉进来比。** 粘一个 GitHub 地址，它就多出一个同名的阵型，由 Claude Code 带着它写。只拿它的技能、分身和命令说明，自带的脚本一个都不跑，也不会装进你自己的 Claude Code。打开「让它自己跑测试」，它写的时候就能跑你登记过的那几条测试；别的命令、上网的步骤还是会跳过，所以比出来的不是它的全部本事。同一件活，我们拿 superpowers 和单挑比过两场，都是两份一样好。第二场它能自己跑测试了，跑了 4 次，花了 1.7 倍的钱。只是一件小活，别当定论。欢迎把你的成绩单发来。

**让它自己跑测试，默认是关的。** 只能跑你登记过的那几条，一张单最多 10 次，写完我们照样再验一遍。在 Mac 上，它写的代码是关起来跑的：改不了副本外面的文件，读不到你的密钥，上不了网。Windows 上没有这层保护，打开之前会先告诉你。

选中一种阵型，右边最上面先说「在你这里」：你自己跑出来的，做对几件、花了单挑的几倍。没跑过就写「还没跑过」。别人测出来的平均值，不等于你这个项目的答案。

**老账会说话。** 「单挑」那棵树上，每片叶子都是你以前派过的一件活：绿的一次就成，黄的返工过。下一件活交回来时，它会告诉你同样大小的活以前怎么样，是看一眼就能收，还是该多看一眼。派活时碰到老返工的文件，还会把上次为什么返工先告诉写的人。全从你自己的记录里数，不花额度。

<img src="docs/track-record.webp" alt="「单挑」那棵树：每片叶子是一件派过的活，绿的一次就成，黄的返工过；右边写着每种大小返工几件，老返工的文件点开看上次为什么" width="100%">

阵型默认是关的，在「设置 → 额度」打开「派一次活，自己走完」。循环要先让项目经理登记测试命令、打开自动验收；蜂群、探路目前只有 Claude Code 带得了。每局默认最多花 300 万 token，到了就停，写好的留着。

### 2. 你雇的是职位，不是模型

「后端大师」是一份工作，有职责说明，有交活的标准。今天坐这把椅子的是 Codex，明天可以换成 Antigravity 或 Claude Code。哪家状态不好，点一下停用，它名下的外派职位就换到别家；喜欢的一套分工可以存成方案，随时换回来。拿不准的活，还能让几家背靠背各做一份，再对着看。

三家各有自己的样子：橙发的 Claude Code、银发带角的 Codex、蓝紫色猫耳的 Antigravity。换一家坐，员工照跟着换，你一眼就知道现在是谁在干活。

<img src="docs/team.webp" alt="团队页：每个职位一张工牌" width="100%">

### 3. 有人倒下，活不停

额度见底不是意外，是每天都会发生的事。Yggdrasil 按四步兜底：

- **快用完**：5 小时的额度用到 85%，开始提醒写交接，按你的预设换人顶班，或者先问你。
- **快满了**：到 90%，不再给这一家派新活，把最后一点留给正在跑的。
- **真用完**：有别家能接，小时工就在同一份代码副本里接着改，不从头来。一张交接卡写明谁停了、换了谁、带过去几个文件。
- **断网了**：隔 1、3、10 分钟各重试一次，改好的文件都还在。

<img src="docs/time.webp" alt="时间轴：后端大师被限流，小时工接着做" width="100%">

### 4. 小事不打扰，大事留退路

| 决定 | 比如 | 怎么办 |
| --- | --- | --- |
| **小** | 技术细节、审查里的建议 | 项目经理自己定，记一笔 |
| **大** | 合并代码 | 先留好能退回的版本再做，事后能撤回 |
| **必须问你** | 删东西、花钱、对外发布、改方向 | 停下来，等你点头 |

项目经理要跑强推、删项目外的文件这类收不回来的命令，也会先被拦下来，问你一声。

所有项目里等你的事排在一起，点总览右上角的「今天」就看得到。给了选项的点一下，想多说两句就直接打字，不用回去翻对话。

<img src="docs/overview.webp" alt="总览：所有项目里等你处理的事排在一起" width="100%">

### 5. 活在图上走，不在聊天记录里沉底

每件事是任务图上的一张卡片，从左往右是正在做、可以开始、接着做、再往后，谁要等谁用线连着。切到「按人」看，把卡片拖到另一行就换了负责人；不想现在开工的，冻住。同一个项目可以开几个对话一起推进，已经有人认领的任务，别的对话不会重复做。

<img src="docs/flow.webp" alt="任务图：从左往右是正在做、接着做、再往后，做完的收在左边" width="100%">

### 6. 动手的人，不给自己过关

写代码的职位各用一份隔离副本，合格了才并进你的项目。AI 说「测好了」不算数，Yggdrasil 要亲眼看着检查跑过，记在验收单上；没验过的，合不进去。项目经理对着标准逐条验，错不起的改动再交给审查官。审查官只拦会出大事的，其余写成建议。默认最多返工两轮，再谈不拢，就把分歧摆到你面前。

## 放在屏幕边上就行

<img src="docs/sidebar.webp" alt="屏幕边上的胶囊：有几件事等你、谁在干活、三家额度够不够；展开就能直接回复" width="100%">

## 认识一下这支团队

- **管事和传话**：**项目经理**拆活、派活、验收，忙的时候有**秘书**帮着审活。几个项目同时开，可以只跟**总秘书**说话，由它在各个项目之间递话。
- **写软件**：**前端设计师**定样子，**前端大师**写页面，**后端大师**和**后端搭档**写后台，**大贤者**只在大事上出来定方向。
- **查资料、写东西**：**调研员**找出处，**核查员**逐条核对，**点子王**出方案也挑毛病，**主编**定方向审稿，**文案高手**把话写得谁都看得懂。
- **把关和兜底**：**审查官**守在合并前，**小时工**替倒下的人接着干，**财务官**出用量报告，指出哪里花得冤枉。

拿不准的大事，把几个职位拉进**会议室**当场讨论。散会出纪要，你勾选的事项直接进任务图。

三家工具都能用时，新装 Yggdrasil 默认这样分工。已有的职位表会保留。哪家出了同系列的新款，没固定的职位会自动换上，不合意还能撤回。

| 工具 | 职位和默认模型 |
| --- | --- |
| Claude Code | 项目经理、主编、前端设计师、小时工、秘书、总秘书用 Opus 5.5。前端大师和审查官用 Opus 5.5（xhigh），调研员用 Sonnet 5.5（high），大贤者用 Fable 5.2（xhigh）。 |
| Codex | 后端大师用 GPT-6.3 Astra（xhigh），核查员和财务官用 GPT-6.2 Sol，思考强度分别为 xhigh 和 medium。 |
| Antigravity | 后端搭档用 Gemini Helium（xhigh），点子王和文案高手用 Gemini 4 Neon（high）。 |

<details>
<summary><b>看看他们长什么样</b></summary>
<br>

<table>
<tr>
<td align="center" width="300"><img src="docs/team/pm.webp" width="84" alt="项目经理"><br><b>项目经理</b><br><sub>你唯一需要说话的人。<br>拆活、派活、验收</sub></td>
<td align="center" width="300"><img src="docs/team/sage.webp" width="84" alt="大贤者"><br><b>大贤者</b><br><sub>定架构方向和长期取舍，<br>只在大事上请</sub></td>
<td align="center" width="300"><img src="docs/team/editor.webp" width="84" alt="主编"><br><b>主编</b><br><sub>定内容方向，审稿</sub></td>
</tr>
<tr>
<td align="center" width="300"><img src="docs/team/designer.webp" width="84" alt="前端设计师"><br><b>前端设计师</b><br><sub>定界面的样子和手感</sub></td>
<td align="center" width="300"><img src="docs/team/frontend.webp" width="84" alt="前端大师"><br><b>前端大师</b><br><sub>把设计写成页面代码</sub></td>
<td align="center" width="300"><img src="docs/team/backend.webp" width="84" alt="后端大师"><br><b>后端大师</b><br><sub>写后台、处理数据、查错</sub></td>
</tr>
<tr>
<td align="center" width="300"><img src="docs/team/partner.webp" width="84" alt="后端搭档"><br><b>后端搭档</b><br><sub>和后端大师分担写代码</sub></td>
<td align="center" width="300"><img src="docs/team/reviewer.webp" width="84" alt="审查官"><br><b>审查官</b><br><sub>合并前把关，<br>只拦会出大事的</sub></td>
<td align="center" width="300"><img src="docs/team/checker.webp" width="84" alt="核查员"><br><b>核查员</b><br><sub>逐条核对事实、数字和日期</sub></td>
</tr>
<tr>
<td align="center" width="300"><img src="docs/team/research.webp" width="84" alt="调研员"><br><b>调研员</b><br><sub>查资料，结论带出处，<br>查不到就直说</sub></td>
<td align="center" width="300"><img src="docs/team/ideas.webp" width="84" alt="点子王"><br><b>点子王</b><br><sub>独立出方案，<br>也专挑方案的毛病</sub></td>
<td align="center" width="300"><img src="docs/team/copywriter.webp" width="84" alt="文案高手"><br><b>文案高手</b><br><sub>把话写得谁都看得懂</sub></td>
</tr>
<tr>
<td align="center" width="300"><img src="docs/team/cfo.webp" width="84" alt="财务官"><br><b>财务官</b><br><sub>出用量报告，<br>指出哪里花得冤枉</sub></td>
<td align="center" width="300"><img src="docs/team/secretary.webp" width="84" alt="秘书、总秘书"><br><b>秘书、总秘书</b><br><sub>帮项目经理审活，<br>替你在几个项目之间传话</sub></td>
<td align="center" width="300"><img src="docs/team/temp.webp" width="84" alt="小时工"><br><b>小时工</b><br><sub>谁倒下了，就接谁的活；<br>忙不过来时也来帮忙</sub></td>
</tr>
</table>

</details>

名字、模型、职责、头像都能改，也能自己新建职位。

<div align="right"><a href="#readme-top">回到顶部 ↑</a></div>

## 快速开始

要准备：

- 一台 Mac，或者 Windows 10 1809（Build 17763）/ Windows 11 电脑（Windows 版目前为**测试版**，原生运行，不用 WSL）。
- [Claude 桌面软件](https://claude.com/download)和一个 Claude 订阅，项目经理由 Claude Code 担任。
- 推荐再配上 Codex（用 ChatGPT 账号登录）。Antigravity（用 Google 账号登录）也能接，接之前先看下面常见问题里的「用 Yggdrasil 会不会被封号？」。没有也能先用，以后点右上角的「成员」，在「额度」那栏点「安装」就行，装好登录后自动启用。
- 也接了 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DeepSeek 自己出的写代码工具，命令叫 `dsh`）。它按用量收费，所以默认关着：装好以后去「团队」页点「打开」，再把某个职位换给它。只干活，不当项目经理。

### Mac

打开「终端」，粘贴这一行，按回车：

```bash
curl -fsSL https://github.com/SenmuuuuW/zhongkong/releases/latest/download/install.sh | bash
```

它会下载、核对、放进「应用程序」、打开。

### Windows（测试版）

去 [Releases](https://github.com/SenmuuuuW/zhongkong/releases/latest) 下载 `ZhongKong-Setup` 开头的安装包，双击安装。安装包没有签名，第一次弹出安全提醒时，点「更多信息」→「仍要运行」。

### 第一次打开

1. 它问放在哪，点「放这里」就行，你的项目以后也放在 `个人文件夹/General`。
2. 缺 Claude Code 或 Git，页面上点一下就装，再点一下就登录。登录好了，页面自己打勾。
3. 新建一个项目，照页面提示去跟项目经理说第一句话。

不用先装 Homebrew 和 Node.js，软件自带。**更新**也一样：Mac 再跑一次那行命令，Windows 装新的安装包。你的任务、职位和设置都会留着。

<details>
<summary><b>想改代码，或者想用 <code>git pull</code> 更新：从源码装</b></summary>

#### Mac

需要装好 [Homebrew](https://brew.sh) 和 Git。

**第 1 步：下载并安装。** 脚本会检查 Node.js 和三家的命令行，缺什么问你一句再装。

```bash
mkdir -p ~/Documents/General && cd ~/Documents/General
git clone https://github.com/SenmuuuuW/zhongkong.git _zhongkong
cp -n _zhongkong/templates/主控规则.md CLAUDE.md
bash _zhongkong/安装.command
```

`General` 里已经有 `CLAUDE.md` 的话，第三行会跳过它，你要自己把 `主控规则.md` 的内容并进去。

**第 2 步：各登录一次。** 装了哪家，就在终端里运行哪家的：`claude`、`codex login`、`agy`。提示找不到命令，就看看 `~/.local/bin` 在不在 `PATH` 里。

**第 3 步：打开 Yggdrasil。** 双击 `_zhongkong/启动中控.command`，浏览器会打开 `http://127.0.0.1:7788`。

#### Windows

**第 1 步：准备 Git 并下载仓库。** 先装好 Git：在 PowerShell 里运行 `winget install Git.Git`，或者去 [git-scm.com](https://git-scm.com) 下载，装完新开一个窗口。建议把 Yggdrasil 放在 `%USERPROFILE%\General\_zhongkong`，别放 OneDrive 里，路径尽量短于 80 个字符。然后运行：

```powershell
mkdir $HOME\General -Force; cd $HOME\General
git clone https://github.com/SenmuuuuW/zhongkong.git _zhongkong
if (!(Test-Path CLAUDE.md)) { Copy-Item _zhongkong\templates\主控规则.md CLAUDE.md }
```

`General` 里已经有 `CLAUDE.md` 的话，第三行会跳过它，你要自己把 `主控规则.md` 的内容并进去。

**第 2 步：安装。** 双击 `_zhongkong\安装.cmd`。它会检查 Node.js 和三家的命令行，缺什么先问你再装，也会问你要不要把 `_zhongkong\bin` 加进用户 `PATH`，新开终端就能直接用 `zk` 和 `zk-check`。

**第 3 步：各登录一次。** 装了哪家，就在新开的终端里运行哪家的：`claude`、`codex login`、`agy`（或 `agy login`）。

**第 4 步：打开 Yggdrasil。** 双击 `_zhongkong\启动中控.cmd`，浏览器会打开 `http://127.0.0.1:7788`。

想要桌面软件和屏幕边上那枚胶囊：Mac 上双击 `_zhongkong/打包Mac软件.command`；Windows 在 `mac` 目录里运行 `npm install` 和 `npm run build:win`，安装包在 `mac/dist/`。

</details>

### 开始用

在 Yggdrasil 左栏点「＋」新建项目，再到 Claude 桌面软件的 **Code** 页打开这个文件夹，开口就行。

> [!TIP]
> 以前的项目可以选「用已有的文件夹」，不用搬家；要在里面写代码，它得是个提交过的 Git 仓库。

## 工作原理

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontSize": "15px", "lineColor": "#8fa39a", "primaryColor": "#16221f", "primaryTextColor": "#eceee6", "primaryBorderColor": "#4d6f66", "clusterBkg": "transparent", "clusterBorder": "#8fa39a", "titleColor": "#8fa39a", "edgeLabelBackground": "#22332f", "tertiaryTextColor": "#eceee6"}}}%%
flowchart TB
  you(["你"]) -- "说话、拍板" --> pm["项目经理<br/>Claude 桌面软件"]
  you -- "看全局、点一下回复" --> ui["网页 · 桌面软件 · 胶囊"]
  pm -- "派活" --> team
  subgraph team ["外派的职位"]
    direction LR
    a["Claude Code"] ~~~ b["Codex"] ~~~ c["Antigravity"]
  end
  ui <--> server["Yggdrasil 后台<br/>127.0.0.1:7788"]
  server <--> state[("state/<br/>本机文件")]
  team -- "写代码" --> copy["隔离副本<br/>Git 工作树"]
  team -- "进度、结果" --> state
  copy -- "验收合格才合并" --> repo["你的项目"]
  pm <-. "任务、交回、你的回复" .-> state
  classDef hot fill:#8a6c2a,stroke:#dcc27c,color:#ffffff
  classDef vio fill:#1f5a52,stroke:#7fc7b8,color:#ffffff
  class you,repo hot
  class pm,server vio
```

- **没有远程服务器，也没有数据库。** 后台只监听本机地址，只用 Node.js 自带的模块。Yggdrasil 自己的任务图、工单和决定记录是 `_zhongkong/state/` 里的普通文件，你改过的职位表在 `roles.json`，都不会进代码仓库。
- **自动接上。** 为了让新对话认得 Yggdrasil，它会在 `~/.claude/settings.json` 里加几条钩子，你原来的设置不动。
- **数据去哪。** Yggdrasil 自己不上传用量统计。派活单会发给接活的那家；开会时，会整理近期对话和任务图给参会的职位；写日报时，汇总好的用量数字会发给财务官和文案高手。这些都按 Claude Code、Codex、Antigravity 各家自己的条款处理。

## 常见问题

<details>
<summary><b>要另外花钱吗？</b></summary>
<br>

Yggdrasil 自己不收费。照「快速开始」用账号登录，用的就是你各家账号里已有的额度，不用另配 API；如果你的命令行工具本来就配了 API key，会照那份配置计费。几家一起干活，额度会用得更快，「用量报表」页看得到花在了哪。

</details>

<details>
<summary><b>用 Yggdrasil 会不会被封号？</b></summary>
<br>

没人能保证不会。Yggdrasil 只启动三家的官方命令行，用你自己登录的账号，不读登录令牌，也不直接调它们的接口。

**Antigravity 要当心：我们自己的账号，2026 年 12 月 23 日就被停用了。** 它的[条款](https://antigravity.google/terms)写明允许别的工具调用没改过的 `agy`，可论坛上也有人这样用过之后被停，原因没有公布。停的只是 Antigravity，不影响整个 Google 账号；可以申诉，但[每个账号只有一次](https://github.com/google-antigravity/antigravity-cli/issues/1597)。丢不起的账号，别接进 Yggdrasil。

Codex 和 Claude Code 没有明说这种本地工具算哪一类（2026-12-21 查的），我们用到现在没收到过警告或封号。刚开始一次只派一件。不放心哪家，在「团队」页停用它，Yggdrasil 在后台也不再叫它。

官方原文、出处和更稳的用法，见 [1 号 Issue 的回复](https://github.com/SenmuuuuW/zhongkong/issues/1)。

</details>

<details>
<summary><b>只有 Claude Code，能用吗？</b></summary>
<br>

能。首次使用时，没装或没登录的 Codex 和 Antigravity 会自动停用，它们名下的职位会换成 Claude Code 来坐。只是额度用完时没有别家能接，接力这部分就用不上了。

</details>

<details>
<summary><b>会不会把我的代码改坏？</b></summary>
<br>

写代码的职位只在隔离副本里改。默认要有针对当前内容的验收记录才能合并，跳过验收要写原因。它会记下合并前的版本，不满意可以在「记录」页的「决定记录」里撤回。项目经理自己也会直接改一些很小的地方，比如一个词、一个配置值。

</details>

<details>
<summary><b>关掉 Yggdrasil，派出去的活会停吗？</b></summary>
<br>

已经开工的不会停。每件外派的活都是单独的进程，关掉网页或后台，它也接着做，结果存在本机。后台关着时，排队的活不会开工，会议会中断，提醒和定时报表也要等你再打开。

</details>

<details>
<summary><b>Windows 和 Linux 能用吗？</b></summary>
<br>

Windows 10/11 可以原生运行（不用 WSL），目前是**测试版**。已经在 GitHub 的 Windows 机器上跑通了自动测试、安装和启动脚本、打包好的软件、系统通知、回收站、选文件夹和对话钩子，也有人在自己的 Windows 电脑上试过，没碰到问题。**还没逐项验证**在登录了三家账号的真 Windows 电脑上完整派一次活。

安装包在 [Releases](https://github.com/SenmuuuuW/zhongkong/releases/latest)：下载 `ZhongKong-Setup` 开头的那个，双击安装。安装包没有签名，第一次打开 Windows 可能会弹安全提醒。

不支持 Linux，也不支持在 WSL 里跑。

</details>

<details>
<summary><b>哪里不对劲，去哪看？</b></summary>
<br>

先看「设置 → 系统检查」，模型、额度数据、日报和外派失败它都会查，并写清怎么修。其他情况看使用说明里的[出问题时](使用说明.md#出问题时)。

</details>

## 微信群

用着卡住了、想出了新打法，或者只想看看别人怎么用，都可以进来聊。

<img src="docs/wechat-group.png" alt="Yggdrasil 微信群的二维码" width="220">

二维码 2026 年 12 月 30 日前有效。扫不了就[提个 Issue](https://github.com/SenmuuuuW/zhongkong/issues) 说一声，我们换新的。

## 文档

| 文档 | 讲什么 |
| --- | --- |
| [使用说明](使用说明.md) | 每一页怎么用，额度、断网、换人怎么处理 |
| [接手以来的新功能](接手以来的新功能.md) | 从 26 版起，我加了什么、为什么加 |
| [开发说明](开发说明.md) | 模块、接口、数据格式和测试 |

## 来历和致谢

第一版叫「中控」，是 [HowToBeAWafer](https://github.com/HowToBeAWafer) 做的：三家分工、职位和员工照、任务图、会议室、待处理、日报，底子都在那一版里。

我从 26 版接手，到 56 版又做了 140 次提交。额度和断网的接力、三级决定和撤回、总秘书、多个对话分头认领任务、停用一家和团队方案、三家各自的员工照、胶囊侧边栏、总览，还有现在的页面组织，是接手以后做的。67 版换成这棵树，改名 Yggdrasil；仓库地址、`zk` 命令和 `_zhongkong` 文件夹还是原来的名字。

派活的几条规矩（交回写清依据、外派不再转派、几家各做一份对照）借鉴了数字生命卡兹克的开源项目 [Agent Cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast)。

现在这套员工照的人物形象，来自 B 站 UP 主 [ZipZipPipe](https://space.bilibili.com/4168597)。我在这些形象上做了二次创作，画成了每个职位的样子。谢谢原作者。

Claude Code、Codex、ChatGPT、Antigravity 是各自公司的商标。Yggdrasil 是独立的个人项目，和 Anthropic、OpenAI、Google 没有关系；员工照是拟人形象，不是任何一家的官方形象。

## 许可证

[MIT](LICENSE)。可以用、改、转发、商用，保留版权声明就行。各家公司的名称和标志归各自公司所有，员工照的人物形象归原作者所有，都不在许可范围内。

<br>

<div align="center">

<img src="docs/logo.svg" width="56" alt="Yggdrasil">

**开口找一个人，全局看一棵树。**

<a href="#readme-top">回到顶部 ↑</a>

</div>
