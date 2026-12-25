<a id="readme-top"></a>

<div align="center">

<img src="docs/banner.webp" alt="Yggdrasil: a glowing tree rooted in Claude Code, Codex and Antigravity" width="100%">

# Yggdrasil

**One AI, or a whole formation? Settle it on your own work.**

It runs on your own computer (Mac, with Windows in beta). Nine formations put Claude Code, Codex and Antigravity to work in different ways.<br>Two formations do the same job, you get one scorecard, and you keep the winner.

<sub>Formerly ZhongKong (中控), renamed in version 67.</sub>

[简体中文](README.md) | English

<a href="接手以来的新功能.md"><img src="https://img.shields.io/badge/version-75-b8963f?style=flat-square&labelColor=16221f" alt="version 75"></a> <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%28beta%29-4d6660?style=flat-square&labelColor=16221f" alt="platform macOS | Windows (beta)"> <a href="开发说明.md"><img src="https://img.shields.io/badge/tests-1000%2B-3f7d62?style=flat-square&labelColor=16221f" alt="1000+ tests"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-b8963f?style=flat-square&labelColor=16221f" alt="license MIT"></a> <img src="https://img.shields.io/badge/web%20app-0%20npm%20dependencies-3f7d62?style=flat-square&labelColor=16221f&logo=nodedotjs&logoColor=white" alt="web app: 0 npm dependencies"><br><img src="https://img.shields.io/badge/Claude%20Code-D97757?style=flat-square&logo=claude&logoColor=white" alt="Claude Code"> <img src="https://img.shields.io/badge/Codex-3b3f5c?style=flat-square" alt="Codex"> <img src="https://img.shields.io/badge/Antigravity-8E75B2?style=flat-square" alt="Antigravity">

[Quick start](#quick-start) · [Six ideas](#six-ideas) · [Meet the team](#meet-the-team) · [How it works](#how-it-works) · [FAQ](#faq) · [Docs](#docs)

</div>

---

<img src="docs/demo.webp" alt="Demo: one sentence starts a job and a new thread grows from root to branch; a gold light means it is done; look through the changes and accept; drag a branch onto another root to switch AIs" width="100%">

<p align="center"><sub>The interface is real; the projects and content are made up for the demo. The interface is in Chinese for now.</sub></p>

## What it is

Are several AIs better than one? Sometimes. Sometimes you just pay a few times more. Leaderboards can’t tell you which, because someone else’s average isn’t the answer for your project.

**Yggdrasil lets you find out on your own work.**

- **Pick a formation.** Start with what makes the job hard, then choose how to tackle it: one writes and another reviews, two AIs race, or one draws a plan and waits for your nod. There are nine. Click once and it runs to the end.
- **Compare two.** Two formations start from the same point and do the same job. The same AI writes the code on both sides; only the formation differs. The judge doesn’t know which is which. The scorecard shows who got it right, who missed something and what each one cost. Keep the winner, and the job is done too.
- **Bring in outside ones.** Paste the GitHub address of a full harness and it competes as a formation. A formation someone else wrote is a single file you drop in.

Compare a few and each project builds its own record: which jobs one AI can handle, and which are worth a formation.

<table><tr>
<td width="50%"><img src="docs/score-solo.webp" alt="Scorecard: one AI was enough for this job. Both sides got it right; write-review-fix cost 2.3 times as much and added nothing" width="100%"></td>
<td width="50%"><img src="docs/score-harness.webp" alt="Scorecard: careful was worth the money. It cost 1.5 times as much as one AI, but one AI missed a real bug and careful didn’t" width="100%"></td>
</tr></table>

Both scorecards are real, one match each, on a small bookkeeping project we use for testing. On the left, importing a bank statement: both sides got it right, so the extra money bought nothing. On the right, exporting the ledger to a spreadsheet: one AI alone wrote code that could overwrite the ledger itself, and the side carrying an outside harness blocked it. (careful is a tiny example we wrote, with just two skills.)

## Day to day

You talk to the project manager, who splits up the work, assigns it and checks what comes back. The back-end engineer, the reviewer, the copywriter and the rest do their parts. It works for software, research and writing.

Open the overview and you’ll see a moving tree. That’s your control panel. It stays dark until someone starts working, then a light travels from the root to the tip of their branch.

<img src="docs/how.en.webp" alt="How to read the tree: the roots are the three AIs, the trunk is the project manager, the branches are the roles; a moving light means working, a gold light means done and waiting for you" width="100%">

| You want to… | On the tree |
| --- | --- |
| **See** who’s busy | Follow the light to the branch that’s working. Gold means it’s waiting for you, red means a job failed |
| **Hand over** a job | Pick a role at the bottom, write one sentence, click “开工” (Start). A new thread grows from root to tip on the spot |
| **Collect** finished work | Click the branch with the gold light, look through the changes, then click “收下” (Accept) or “不要” (Discard) |
| **Switch** to another AI | Drag the branch’s name onto another root and click “确认更换” (Confirm) |

<sub>To start work straight from the tree, first turn on “派一次活，自己走完” (Assign once, runs itself) under Settings → Quota (设置 → 额度). It’s off by default. Coding roles start right away. Jobs for other roles go onto the task map first; tell the project manager and it sends them out.</sub>

Compared with juggling windows yourself:

| | A few AI windows | With Yggdrasil |
| --- | --- | --- |
| **How many AIs to use** | Go by feel, open a few more | See what makes the job hard, pick a formation, get a one-page receipt at the end |
| **Handing out work** | Copy, paste, repeat | Say it once; the project manager splits and assigns it |
| **Checking progress** | Ask in every window | One page shows who is on what, and how far along |
| **Quota runs out** | Wait, or start over with another AI | If another AI is free, a stand-in continues in the same copy of the code |
| **Changing code** | AIs overwrite each other’s edits | Each works in its own copy, merged only once it passes |
| **Your decisions** | Buried in chat | On one page; when there are options, one click answers |
| **Looking back** | Scroll through chats | One log shows who did what, another shows decisions and why |

Open a project and you get its own tree. Finished work is on the left, one leaf per job. What’s in progress is in the middle, and what comes next is on the right.

<img src="docs/project.webp" alt="The project page is the project’s own tree: finished work on the left, one leaf per job; work in progress in the middle, with light running to the tip; what comes next on the right" width="100%">

## A day with it

Say you want to build a note-taking app called Star Notes.

In the morning you say: “The first version does three things: write notes, link notes, find notes.” The project manager clears up two vague points and lays out a task map in order. The researcher looks at how similar apps do it, and the ideas lead pitches three home pages. You pick one. The front-end and back-end engineers start, each in a separate copy of the code, away from your original files.

At noon, the back-end engineer runs out of quota. A stand-in carries on from the half-finished code.

In the afternoon, an orange number lights up on the pill at the edge of your screen: “Background A or B for the home page?” You click A and go back to what you were doing.

By evening the changes are checked, reviewed and merged. You can look up who did each step and the reasons behind recorded decisions. If you don’t like a merge, you can undo it.

## Six ideas

### 1. If one AI can finish it, don’t send two

More AIs isn’t always better. It depends on what makes the job hard. Find the line that sounds like you, pick that formation (阵型), click “开打” (Start), and it runs to the end and hands you a one-page receipt. Look through the changes, then click “收下” (Accept) or “不要” (Discard).

| What’s hard | Formation | How it works |
| --- | --- | --- |
| Nothing, just do it | **Solo** (单挑) | One AI does it from start to finish. Start here |
| It always stops a little short | **Self-check** (自查) | One AI does it, then checks its own work from the top before handing it in |
| Big project, something might get missed | **Scouts** (探路) | A few clones look around first, then one AI makes the changes |
| Big job that splits cleanly | **Swarm** (蜂群) | A lead splits the job and hands the pieces to its own clones, all writing at once |
| You haven’t figured it out yet | **Blueprint** (图纸) | It draws up what will be built, and nothing starts until you say yes |
| Fix after fix, still wrong | **Loop** (循环) | Runs your project’s own tests after each round; if they fail, a fresh chat picks it up. Up to 4 rounds, and the best one is kept |
| A long list that could drift | **One by one** (逐件) | Split into pieces; each is reviewed before the next one starts |
| You can’t afford to get it wrong | **Write-review-fix** (写审改) | One writes, one reviews, then one round of fixes; writer and reviewer can be different AIs |
| Not sure which way is right | **Race** (赛马) | Two AIs each do the whole job. Whoever passes more checks wins; a judge breaks ties |

Every formation says what not to use it for, and what evidence it has. We haven’t properly compared Scouts, Blueprint or One by one yet, so the page says exactly that: “没比过” (not compared).

**Each formation grows its own tree.** Pick one on the Formations page and the tree weaves itself into that shape. Swarm splits into three strands and joins up again, Loop coils its way up, and Blueprint weaves an empty cage that narrows to a neck where it waits for your yes. The tree stays dark until something is really running. Then the light climbs it, and where the light has got to is where the job has got to.

<img src="docs/formations-nine.webp" alt="Nine formations, each with its own tree" width="100%">

**A formation is one file**: who’s in it, how they work together, and when to stop. Write your own or take someone else’s, click “加一个阵型” (Add a formation) on the Formations page, and it’s ready to use. If a line is wrong, that line gets marked and you’re told how to fix it. The format and how to submit one are in [投稿阵型.md](投稿阵型.md) (in Chinese).

<img src="docs/formation-loop.webp" alt="Loop: it keeps fixing until the tests pass. One bar per round, and the best one is kept" width="100%">

We asked a swarm to add sign-in, sign-up and password-reset pages to a small website. The lead saw that all three shared the same styles and validation script, so each clone would only be copying the same thing. It wrote them itself. Then we asked for the home page in English, Japanese and Korean. Those had nothing to do with each other, so three clones went to work at once.

<img src="docs/formation-swarm.webp" alt="Swarm: one lead and three clones, each writing its own piece" width="100%">

We gave Blueprint one line for a small bookkeeping project: “I want to stay under 3,000 a month, warn me when I’m close.” Instead of writing code, it drew up a plan and asked: rent alone is 3,200 this month, does that count? We added “leave rent out”, and only then did it start.

<img src="docs/formation-blueprint.webp" alt="The Formations page: the blueprint is ready, and the light on the tree has stopped at the neck, waiting for your yes" width="100%">

We raced two AIs on reading amounts of money written every which way in Chinese. Both passed the tests. The judge picked the first one, because it could also read everyday forms like “五毛钱” (fifty cents) and “100元整” (100 yuan even), and the other couldn’t.

We compared formations once on five of our own past jobs. Solo got all five right. Adding a reviewer cost about 1.5 times as much and turned up nothing that had to be fixed. That’s only five jobs, and the AIs were shown the tests up front, so don’t treat it as the final word.

**Go solo first. Compare only when you have doubts.** Normally one AI does the job once, and you pay for it once. If the result doesn’t convince you, click “再来一份比比” (Get another one to compare). The version you already have counts as one side and isn’t redone; you only pay for one more version from another formation, plus one judge, and you see an estimate before you start. This also works for the everyday jobs your project manager hands out, as long as you haven’t accepted the result yet. Both sides start from the same commit with the same brief and the same model. The scorecard says exactly what would go wrong and what each side cost, and you look at the changes before keeping one. Every result is kept, so next time you first see how past comparisons in this project turned out, and often you won’t need another.

<img src="docs/solo-first.webp" alt="A solo job is done: look at the changes and keep it, or click “再来一份比比” to get another one to compare" width="100%">

**Outside harnesses can compete too.** Paste a GitHub address and you get a formation with the same name, with Claude Code doing the writing. We take only its skills, subagents and command notes. None of its scripts run, and nothing gets installed into your own Claude Code. Turn on “让它自己跑测试” (Let it run the tests) and it can run the tests you’ve registered while it writes. Other commands and anything online are still skipped, so you aren’t seeing everything it can do. We ran superpowers against a single AI twice on the same job, and the two sides came out equally good both times. In the second match it could run tests: it ran them 4 times and cost 1.7 times as much. That’s one small job, so don’t treat it as a verdict. Send us your own scorecard.

**Running tests is off by default.** It can only run the commands you’ve registered, at most 10 times per job, and we still check the result ourselves afterwards. On a Mac, the code it wrote runs in a sandbox: it can’t change files outside its own copy, read your keys or go online. Windows has no such sandbox, and you’re told so before you turn it on.

Pick a formation and the first thing on the right is how it has done here, on your own work: how many jobs it got right and what it cost compared with Solo. If you haven’t run it, it says so. Someone else’s average isn’t the answer for your project.

**Your own history speaks up.** On the Solo tree, every leaf is a job you’ve handed out before: green if it landed the first time, amber if it had to be sent back. When the next job comes in, you’re told how jobs of that size have gone in this project, so you know whether a quick look is enough. If a job names a file that keeps getting sent back, whoever writes it is told why it went wrong last time. It’s counted from your own records and costs no quota.

<img src="docs/track-record.webp" alt="The Solo tree: every leaf is a past job, green if it was right the first time, amber if it was sent back. The panel shows how often each size of job was sent back, and why certain files keep coming back" width="100%">

Formations are off by default. Turn on “派一次活，自己走完” (Assign once, runs itself) under Settings → Quota (设置 → 额度). Loop needs the project manager to register your test command and turn on automatic checks first. Only Claude Code can lead a swarm or send scouts for now. Each run stops at 3 million tokens by default, and finished work is kept.

### 2. You hire a role, not a model

“Back-end engineer” is a job with a description and a standard for what counts as done. Codex may sit in that chair today, Antigravity or Claude Code tomorrow. If one of them is having a bad day, switch it off in a click and the work it was assigned moves to the others. Save a line-up you like and bring it back any time. When you’re unsure, have several AIs do the same task separately and compare.

Each has its own look: orange-haired Claude Code, silver-haired Codex with horns, Antigravity with blue-violet cat ears. Change who sits in a chair and the portrait changes too, so you can tell at a glance who is working.

<img src="docs/team.webp" alt="Team page: every role has its own badge" width="100%">

### 3. Someone drops out, the work goes on

Running out of quota isn’t an accident. It happens every day. There are four layers of cover:

- **Running low**: at 85% of the 5-hour quota it starts asking for handover notes, then swaps someone in or asks you first, whichever you chose.
- **Nearly full**: at 90% that AI gets no new work, so what’s left goes to the jobs already running.
- **Used up**: if another AI is available, a stand-in continues in the same copy of the code instead of starting over. A handover card shows who stopped, who took over and which files came along.
- **Offline**: it retries after 1, 3 and 10 minutes, and finished edits are still there.

<img src="docs/time.webp" alt="Timeline: the back-end engineer is rate-limited and a stand-in takes over" width="100%">

### 4. Small things don’t bother you, big things can be undone

| Decision | For example | What happens |
| --- | --- | --- |
| **Small** | Technical details, review suggestions | The project manager decides and makes a note |
| **Big** | Merging code | It saves a version to go back to first, so you can undo it later |
| **Yours** | Deleting, spending, publishing, changing direction | It stops and waits for you |

If the project manager is about to run something you can’t take back, such as a force push or deleting files outside the project, Yggdrasil stops it and asks you first.

Everything waiting on you, from every project, sits in one list: click “今天” (Today) at the top right of the overview. Click an option, or type a reply if you have more to say. No digging through chats.

<img src="docs/overview.webp" alt="Overview: everything waiting on you across all projects" width="100%">

### 5. Work lives on a map, not at the bottom of a chat

Each task is a card. From left to right you see what’s in progress, what’s ready, what’s next and what comes later, with lines showing what waits for what. Switch to the by-person view (按人) and drag a card to another row to change its owner, or freeze it if it shouldn’t start yet. Several chats can push the same project forward, and a task claimed by one won’t be repeated by another.

<img src="docs/flow.webp" alt="Task map: in progress, next and later from left to right, with finished work tucked away on the left" width="100%">

### 6. Nobody signs off their own work

Every coding role works in an isolated copy that is merged only after it passes. “Tests pass” isn’t enough: Yggdrasil has to see the check run and keeps it on a receipt. Anything unchecked can’t be merged. The project manager checks it against the agreed criteria, and only changes you can’t afford to get wrong go to the reviewer, who blocks only what would really hurt and leaves the rest as suggestions. Work goes back at most twice by default. If they still disagree, the disagreement comes to you.

## Park it at the edge of your screen

<img src="docs/sidebar.en.webp" alt="A pill at the screen edge shows what needs you, who is working and how much quota is left; open it to reply" width="100%">

## Meet the team

- **Running things**: the **project manager** plans, assigns and signs off, with a **secretary** to help check work when it gets busy. With several projects open, you can talk only to the **chief secretary**, who carries messages between them.
- **Building software**: the **front-end designer** sets the look, the **front-end engineer** builds the pages, the **back-end engineer** and **back-end partner** build the back end, and the **sage** steps in only for the big architectural calls.
- **Research and writing**: the **researcher** finds sources, the **fact-checker** goes through them one by one, the **ideas lead** pitches plans and picks holes in them, the **editor** sets the angle, and the **copywriter** makes it plain to anyone.
- **Safety net**: the **reviewer** guards the merge, the **stand-in** takes over for whoever is down, and the **finance officer** reports usage and points at the waste.

For a hard call, pull several roles into the **meeting room**. You get minutes afterwards, and the items you tick go straight onto the task map.

A new installation uses these defaults when all three tools are available. Existing role settings are preserved. When a newer model in the same series comes out, roles you haven’t pinned move to it, and you can undo that.

| Tool | Roles and default models |
| --- | --- |
| Claude Code | The project manager, editor, front-end designer, stand-in, secretary and chief secretary use Opus 5.5. The front-end engineer and reviewer use Opus 5.5 (xhigh), the researcher uses Sonnet 5.5 (high), and the sage uses Fable 5.2 (xhigh). |
| Codex | The back-end engineer uses GPT-6.3 Astra (xhigh). The fact-checker and finance officer use GPT-6.2 Sol with xhigh and medium effort respectively. |
| Antigravity | The back-end partner uses Gemini Helium (xhigh). The ideas lead and copywriter use Gemini 4 Neon (high). |

<details>
<summary><b>See what they look like</b></summary>
<br>

<table>
<tr>
<td align="center" width="300"><img src="docs/team/pm.webp" width="84" alt="Project manager"><br><b>Project manager</b><br><sub>The only one you talk to.<br>Plans, assigns, signs off</sub></td>
<td align="center" width="300"><img src="docs/team/sage.webp" width="84" alt="Sage"><br><b>Sage</b><br><sub>Architecture and long-term<br>trade-offs, big calls only</sub></td>
<td align="center" width="300"><img src="docs/team/editor.webp" width="84" alt="Editor"><br><b>Editor</b><br><sub>Sets the angle,<br>reviews the drafts</sub></td>
</tr>
<tr>
<td align="center" width="300"><img src="docs/team/designer.webp" width="84" alt="Front-end designer"><br><b>Front-end designer</b><br><sub>How it looks and feels</sub></td>
<td align="center" width="300"><img src="docs/team/frontend.webp" width="84" alt="Front-end engineer"><br><b>Front-end engineer</b><br><sub>Turns designs into pages</sub></td>
<td align="center" width="300"><img src="docs/team/backend.webp" width="84" alt="Back-end engineer"><br><b>Back-end engineer</b><br><sub>Back end, data, debugging</sub></td>
</tr>
<tr>
<td align="center" width="300"><img src="docs/team/partner.webp" width="84" alt="Back-end partner"><br><b>Back-end partner</b><br><sub>Shares the coding load</sub></td>
<td align="center" width="300"><img src="docs/team/reviewer.webp" width="84" alt="Reviewer"><br><b>Reviewer</b><br><sub>Guards the merge, blocks only<br>what would really hurt</sub></td>
<td align="center" width="300"><img src="docs/team/checker.webp" width="84" alt="Fact-checker"><br><b>Fact-checker</b><br><sub>Checks every fact,<br>number and date</sub></td>
</tr>
<tr>
<td align="center" width="300"><img src="docs/team/research.webp" width="84" alt="Researcher"><br><b>Researcher</b><br><sub>Answers with sources,<br>or says there are none</sub></td>
<td align="center" width="300"><img src="docs/team/ideas.webp" width="84" alt="Ideas lead"><br><b>Ideas lead</b><br><sub>Pitches its own plans,<br>pokes holes in yours</sub></td>
<td align="center" width="300"><img src="docs/team/copywriter.webp" width="84" alt="Copywriter"><br><b>Copywriter</b><br><sub>Makes it plain<br>to anyone</sub></td>
</tr>
<tr>
<td align="center" width="300"><img src="docs/team/cfo.webp" width="84" alt="Finance officer"><br><b>Finance officer</b><br><sub>Reports usage and<br>points at the waste</sub></td>
<td align="center" width="300"><img src="docs/team/secretary.webp" width="84" alt="Secretary, chief secretary"><br><b>Secretary, chief secretary</b><br><sub>Helps check work, carries<br>messages between projects</sub></td>
<td align="center" width="300"><img src="docs/team/temp.webp" width="84" alt="Stand-in"><br><b>Stand-in</b><br><sub>Picks up for whoever<br>is down or too busy</sub></td>
</tr>
</table>

</details>

Names, models, job descriptions and portraits can all be changed, and you can add roles of your own.

<div align="right"><a href="#readme-top">Back to top ↑</a></div>

## Quick start

You’ll need:

- A Mac, or a Windows 10 1809 (Build 17763) / Windows 11 PC (Windows support is currently in **beta**, runs natively without WSL).
- The [Claude desktop app](https://claude.com/download) and a Claude subscription. Claude Code plays the project manager.
- Codex (sign in with ChatGPT) is recommended. Antigravity (sign in with Google) works too, but read “Could my account get suspended?” in the FAQ below first. You can start without them: later, click “成员” (Members) at the top right, then “安装” (Install) next to either one, and it switches on once you’ve signed in.
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`, DeepSeek’s own coding tool) works too. It’s pay-as-you-go, so it stays off until you open the “团队” (Team) page, click “打开” (Turn on) and give it a role. It takes jobs; it can’t be the project manager.

### Mac

Open Terminal, paste this line and press Return:

```bash
curl -fsSL https://github.com/SenmuuuuW/zhongkong/releases/latest/download/install.sh | bash
```

It downloads the app, verifies it, puts it in Applications and opens it.

### Windows (beta)

Download the installer that starts with `ZhongKong-Setup` from [Releases](https://github.com/SenmuuuuW/zhongkong/releases/latest) and double-click it. It isn’t signed, so the first time Windows warns you, click “More info” → “Run anyway”.

### First launch

1. It asks where to put Yggdrasil. Click “放这里” (put it here); your projects go in the same `General` folder inside your home folder.
2. If Claude Code or Git is missing, one click installs it and one more signs you in. The page ticks itself off when you’re done.
3. Create a project, then follow the page to say your first sentence to the project manager.

No Homebrew or Node.js needed: the app brings its own. **Updating** works the same way. On Mac, run that line again; on Windows, run the new installer. Your tasks, roles and settings stay put.

<details>
<summary><b>Want to change the code, or update with <code>git pull</code>? Install from source</b></summary>

#### Mac

Install [Homebrew](https://brew.sh) and Git first.

**Step 1: download and install.** The script checks for Node.js and the three command-line tools, and asks before installing anything.

```bash
mkdir -p ~/Documents/General && cd ~/Documents/General
git clone https://github.com/SenmuuuuW/zhongkong.git _zhongkong
cp -n _zhongkong/templates/主控规则.md CLAUDE.md
bash _zhongkong/安装.command
```

If `General` already has a `CLAUDE.md`, the third line skips it and you’ll need to merge in the contents of `主控规则.md` yourself.

**Step 2: sign in once to each.** In a terminal, run the ones you installed: `claude`, `codex login`, `agy`. If a command isn’t found, check that `~/.local/bin` is in your `PATH`.

**Step 3: open Yggdrasil.** Double-click `_zhongkong/启动中控.command`. Your browser opens `http://127.0.0.1:7788`.

#### Windows

**Step 1: get Git and clone the repo.** Install Git first: run `winget install Git.Git` in PowerShell, or download it from [git-scm.com](https://git-scm.com), then open a new window. Keep the folder out of OneDrive and keep the path under 80 characters (for example `%USERPROFILE%\General\_zhongkong`). Then run:

```powershell
mkdir $HOME\General -Force; cd $HOME\General
git clone https://github.com/SenmuuuuW/zhongkong.git _zhongkong
if (!(Test-Path CLAUDE.md)) { Copy-Item _zhongkong\templates\主控规则.md CLAUDE.md }
```

If `General` already has a `CLAUDE.md`, the third line skips it and you’ll need to merge in the contents of `主控规则.md` yourself.

**Step 2: install.** Double-click `_zhongkong\安装.cmd`. It checks Node.js and the three command-line tools, asks before installing anything, and offers to add `_zhongkong\bin` to your user `PATH` so new terminal windows can run `zk` and `zk-check`.

**Step 3: sign in once to each.** In a new terminal window, run the ones you installed: `claude`, `codex login`, `agy` (or `agy login`).

**Step 4: open Yggdrasil.** Double-click `_zhongkong\启动中控.cmd`. Your browser opens `http://127.0.0.1:7788`.

For the desktop app and the pill at the screen edge: on Mac, double-click `_zhongkong/打包Mac软件.command`; on Windows, run `npm install` and `npm run build:win` inside `mac/`, then look in `mac/dist/`.

</details>

### Start talking

Click “＋” in the left column to create a project, open that folder in the **Code** tab of the Claude desktop app, and start talking.

> [!TIP]
> You can add an existing project without moving it. To write code in it, the folder has to be a Git repository with at least one commit.

## How it works

```mermaid
%%{init: {"theme": "base", "themeVariables": {"fontSize": "15px", "lineColor": "#8fa39a", "primaryColor": "#16221f", "primaryTextColor": "#eceee6", "primaryBorderColor": "#4d6f66", "clusterBkg": "transparent", "clusterBorder": "#8fa39a", "titleColor": "#8fa39a", "edgeLabelBackground": "#22332f", "tertiaryTextColor": "#eceee6"}}}%%
flowchart TB
  you(["You"]) -- "talk, decide" --> pm["Project manager<br/>Claude desktop app"]
  you -- "see it all, reply in a click" --> ui["Web page · Desktop app · pill"]
  pm -- "assign" --> team
  subgraph team ["Roles at work"]
    direction LR
    a["Claude Code"] ~~~ b["Codex"] ~~~ c["Antigravity"]
  end
  ui <--> server["Yggdrasil<br/>127.0.0.1:7788"]
  server <--> state[("state/<br/>local files")]
  team -- "write code" --> copy["Isolated copy<br/>Git worktree"]
  team -- "progress, results" --> state
  copy -- "merged once it passes" --> repo["Your project"]
  pm <-. "tasks, results, your replies" .-> state
  classDef hot fill:#8a6c2a,stroke:#dcc27c,color:#ffffff
  classDef vio fill:#1f5a52,stroke:#7fc7b8,color:#ffffff
  class you,repo hot
  class pm,server vio
```

- **No remote server, no database.** The back end listens only on your own machine and uses only Node.js built-in modules. Yggdrasil’s own task map, job records and decisions are plain files in `_zhongkong/state/`, and any roles you’ve edited are in `roles.json`. None of them go into the repository.
- **Connects by itself.** It adds a few hooks to `~/.claude/settings.json` so new chats know about Yggdrasil. Your existing settings stay as they are.
- **Where data goes.** Yggdrasil itself doesn’t upload usage analytics. A task brief goes to whichever AI takes the job. For a meeting, recent chats and the task map are summarised for the roles taking part. For the daily report, totalled usage figures go to the finance officer and the copywriter. All of this is handled under the terms of Claude Code, Codex or Antigravity.

## FAQ

<details>
<summary><b>Does it cost extra?</b></summary>
<br>

Yggdrasil itself is free. If you sign in as described in Quick start, it uses the quota you already have in each account, with no separate API keys. If your command-line tools are already set up with an API key, they bill the way that setup says. Several AIs working together will use quota faster; the usage page shows where it went.

</details>

<details>
<summary><b>Could my account get suspended?</b></summary>
<br>

Nobody can promise it won’t. Yggdrasil only starts the three official command-line tools under your own sign-in. It doesn’t read login tokens or call their APIs directly.

**Be careful with Antigravity: our own account was suspended on December 23, 2026.** Its [terms](https://antigravity.google/terms) allow other tools to call the unmodified `agy`, yet forum users have been suspended after doing just that, and no reason was made public. Only Antigravity is affected, not the whole Google account. You can appeal, but [only once per account](https://github.com/google-antigravity/antigravity-cli/issues/1597). Don’t connect an account you can’t afford to lose.

Codex and Claude Code don’t say which side a local tool like this falls on (checked 2026-12-21). So far we’ve had no warnings or suspensions from either. Send one job at a time at first. You can turn any of the three off on the Team page (团队), and Yggdrasil stops calling it in the background too.

Sources and safer habits are in [the reply to issue 1](https://github.com/SenmuuuuW/zhongkong/issues/1) (in Chinese).

</details>

<details>
<summary><b>Can I use it with only Claude Code?</b></summary>
<br>

Yes. If you start with just Claude Code, Yggdrasil automatically disables Codex and Antigravity and assigns their roles to Claude Code. You lose the relay, though: when its quota runs out, there is nobody to take over.

</details>

<details>
<summary><b>Could it break my code?</b></summary>
<br>

Coding roles only edit isolated copies. By default, a merge requires a passing check for the current contents. Skipping the check requires a recorded reason. It records the version from before the merge, so you can undo it under decisions on the Records page (记录 → 决定记录). The project manager does make very small edits directly, such as one word or one config value.

</details>

<details>
<summary><b>If I close Yggdrasil, does the work stop?</b></summary>
<br>

Jobs that have started keep going. Each one is its own process, so closing the page or the back end doesn’t stop it, and the result is saved on your machine. While the back end is off, queued jobs don’t start, meetings are cut short, and reminders and scheduled reports wait until you open it again.

</details>

<details>
<summary><b>Windows or Linux?</b></summary>
<br>

Windows 10/11 works natively (no WSL) and is currently in **beta**. On GitHub’s Windows runners, automated tests, the install and start scripts, the packaged app, system notifications, the Recycle Bin, the folder picker and conversation hooks have all passed, and someone has tried it on their own Windows PC without running into problems. A full end-to-end dispatch on a real Windows PC signed in to all three accounts has **not been verified yet**.

The installer is on [Releases](https://github.com/SenmuuuuW/zhongkong/releases/latest): download the file that starts with `ZhongKong-Setup` and double-click it. It is unsigned, so Windows may show a security warning the first time.

Linux and WSL are not supported.

</details>

<details>
<summary><b>Something’s off. Where do I look?</b></summary>
<br>

Start with Settings → System check (设置 → 系统检查). It covers models, quota data, the daily report and failed jobs, and says how to fix each. For anything else, see [troubleshooting in the user guide](使用说明.md#出问题时) (in Chinese).

</details>

<details>
<summary><b>Is there an English interface?</b></summary>
<br>

Not yet. The interface, role names and docs are in Chinese. Only this page has been translated.

</details>

## Docs

All in Chinese for now.

| Document | What’s in it |
| --- | --- |
| [User guide](使用说明.md) | Every page, plus what happens with quota, network drops and swaps |
| [What’s new since I took over](接手以来的新功能.md) | What I’ve added since version 26, and why |
| [Developer notes](开发说明.md) | Modules, endpoints, data formats and tests |

## Origins and thanks

The first version, called ZhongKong (中控, “control room”), was made by [HowToBeAWafer](https://github.com/HowToBeAWafer). The three-way split, the roles and their portraits, the task map, the meeting room, the to-do inbox and the daily report all started there.

I took over at version 26 and made another 140 commits by version 56. The quota and network relay, three levels of decisions with undo, the chief secretary, several chats claiming tasks on one project, switching an AI off and saving line-ups, separate portraits for each AI, the pill, the overview and today’s page layout came after that. Version 67 brought the tree and the name Yggdrasil; the repository address, the `zk` command and the `_zhongkong` folder keep their old names.

Some of the rules for handing out work (reporting the evidence, no passing a job on, having several AIs do the same task to compare) are borrowed from [Agent Cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast), an open-source project by 数字生命卡兹克 (KKKKhazix).

The characters in the current portraits come from [ZipZipPipe](https://space.bilibili.com/4168597), a creator on Bilibili. The role portraits are my fan-made versions of them. Thank you to the original artist.

Claude Code, Codex, ChatGPT and Antigravity are trademarks of their respective owners. Yggdrasil is an independent personal project with no connection to Anthropic, OpenAI or Google, and the portraits are personifications, not official characters.

## License

[MIT](LICENSE). Use it, change it, share it, sell it; just keep the copyright notice. Company names and logos belong to their owners, and the portrait characters belong to their original creator. Neither is covered.

<br>

<div align="center">

<img src="docs/logo.svg" width="56" alt="Yggdrasil">

**Talk to one. See the whole tree.**

<a href="#readme-top">Back to top ↑</a>

</div>
