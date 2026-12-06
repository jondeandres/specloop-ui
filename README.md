<div align="center">

# Specloop UI

### Describe it. Review it. Watch it get built.

A desktop app for spec-driven development with Claude. You write the spec with an agent, approve every change to it, then watch an autonomous loop build, test and commit your project one task at a time.

**macOS** · Built on [Specloop](https://github.com/jondeandres/specloop) and [Claude Code](https://docs.anthropic.com/en/docs/claude-code)

</div>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/implementation-dark.png">
  <img alt="Specloop UI: the Implementation view during a run, with the current task, the activity feed and the project status" src="docs/images/implementation-light.png">
</picture>

<br>

## Stay in charge of what gets built

AI agents write code fast. The hard part is keeping them aimed at the right thing, and knowing when to trust the result. Specloop UI gives you three things:

- **You own the intent.** The specification is the single source of truth, and the agent never changes it without your approval.
- **Nothing counts as done until it's proven.** Every task runs through its tests and an independent validator before it's committed.
- **You see what's happening.** Progress, decisions and questions are all on one screen, live.

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-works-dark.png">
  <img alt="How it works: describe, review the spec, plan the work, build in a loop, ship a validated pull request" src="docs/images/how-it-works-light.png">
</picture>

<br>

## What you can do

### Shape the spec together

Talk through what you want to build with the agent. Select any sentence in the spec to leave a comment, then send your comments as feedback in one go. Every edit the agent proposes arrives as a **clear diff you accept or reject**, so nothing changes behind your back. The architecture view shows the design and its diagrams next to it.

### See the plan

The spec turns into small, ordered tasks. Each one has acceptance criteria and the exact commands that prove it works. Open any task for its full detail. When the spec changes, a banner says the tasks are out of date, and one click brings them back in sync.

### Let it build, and watch every step

Press **Start**. The loop picks the next task, implements it in a fresh session, runs the tests, has an independent validator check the result, and commits. Then it moves on to the next task. The activity feed turns all of that into a calm, readable timeline: files edited, commands run, verdicts and commits, grouped by task.

### Step in only when it matters

When the agent needs a decision, the question appears with selectable answers, and the run carries on as soon as you reply. If the loop gets blocked or reaches an architecture checkpoint, it stops and tells you why. Projects waiting on you are flagged in the sidebar, so a question never sits unanswered while you work elsewhere.

### Ship with evidence

When every task passes, the project closes with a pull request that lists the requirements delivered, the tasks, the validation results and the decisions made along the way.

## Built for real work

- **Plain files, no lock-in.** Specs, designs and tasks live as Markdown and YAML in your own repository. Edit them in any editor; the app updates live.
- **Works with your setup.** It uses your installed Claude Code, your login and the Specloop plugin. A loop started from the terminal and one started in the app share the same rules and never collide.
- **Resilient runs.** Network hiccups are retried, usage limits are waited out, and your Mac stays awake while a run is in progress.
- **Private by default.** Everything runs and is stored on your machine.
- **Feels native.** Light and dark themes, keyboard-first navigation with a ⌘K command palette, and an accessible interface.

## Get started

You'll need **macOS** on Apple Silicon, **Node.js 20+**, and **[Claude Code](https://docs.anthropic.com/en/docs/claude-code) 2.1.337+** with the **[Specloop plugin](https://github.com/jondeandres/specloop)** installed.

**Download** the latest `.dmg` from [Releases](https://github.com/jondeandres/specloop-ui/releases/latest), or **build from source** (also needs Rust):

```bash
git clone git@github.com:jondeandres/specloop-ui.git
cd specloop-ui
corepack enable && pnpm install
pnpm tauri dev
```

Create a new project or open an existing Specloop workspace, and start describing what you want to build.

## Under the hood

Specloop UI is a [Tauri](https://tauri.app) app with a React interface, a Rust core and a Node process that talks to Claude through the Agent SDK. For the architecture, design decisions, project layout and test suite, see **[docs/architecture.md](docs/architecture.md)**.

## Built with Specloop

This app was built with Specloop itself. Its specification, design decisions and all 39 tasks were written and reviewed in a Specloop workspace, then implemented, validated and committed by the loop, one commit per task.
