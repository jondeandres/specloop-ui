# Changelog

All notable changes to Specloop UI. Versions follow `YYYY.MM.X` (calendar versioning).

## 2026.12.1 — 2026-12-06

### Features

- feat: manual release pipeline with calendar versions and changelog
- feat: ship the agent sidecar inside release builds
- [T039] Contain Mermaid error output and enforce the 980×640 minimum window
- [T038] Full regression and hardening across all requirements
- [T037] Close the visual gaps with the prototype on the Implementation screens
- [T036] Move dialogs, tabs, tooltips and the palette onto Radix UI and cmdk
- [T035] A sidecar crash during a run ends the run with an error
- [T034] Hold spec edits in a PreToolUse hook so allow rules cannot bypass approval
- [T033] Permission replies the real claude accepts (updatedInput on every allow)
- [T031] Implementation: project status panel
- [T030] Questions during runs, waiting indicator and unblock
- [T029] Implementation: current task and condensed activity feed
- [T028] Command palette (⌘K)
- [T027] Implementation: start, resume and stop the loop
- [T026] Loop runner in the sidecar
- [T025] Real-claude smoke for questions and spec edits; stop after a rejected edit
- [T024] Close the visual gaps with the prototype on the built screens
- [T022] Architecture view: design.md with Mermaid diagrams
- [T021] Accept or reject proposed spec edits
- [T020] Send comments to the agent
- [T019] Comment on selected spans of the spec
- [T018] Render the spec in the Plan section
- [T017] Show and answer agent questions (AskUserQuestion)
- [T016] Plan chat with the agent: stream, persist, resume, cancel
- [T015] Agent sidecar skeleton, protocol types from Rust and fake sidecar
- [T014] Tasks section in the new design (S6)
- [T013] Shell, home and dialogs in the new design: project rail, header tabs, settings
- [T012] Design system foundation: tokens, Tailwind, themes, fonts, status components
- [T011] Resolve node and claude paths (login shell + settings override)
- [T010] Watch every registered project and keep the list live
- [T009] Open the project right after New project and Open project
- [T007] Live updates when workspace files change on disk
- [T006] Tasks section: sidebar and task details (read-only)
- [T005] Create new projects and add the project shell navigation
- [T004] Project list: open, remove and persist projects
- [T003] Read and summarize Specloop workspaces in Rust, with generated IPC types
- [T002] Set up the test harness and pnpm test:all
- [T001] Create the repo and scaffold the Tauri + React + sidecar project

### Fixes

- fix: release workflow runs on macos-latest (macos-14 runner retired)

### Documentation

- Add README, architecture guide and product images

### Other changes

- test: build the e2e bundle once per run; skip Rust tests on frontend-only changes
