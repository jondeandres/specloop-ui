# Todo CLI — Specification

> Source of truth for **what** we build. Requirement IDs are stable.

## 1. Overview

**Goal.** A command-line todo manager with a persistent file store.

## 2. Repositories

| name | url | base branch |
|---|---|---|
| todo-cli | https://example.com/todo-cli.git | main |

**Project branch:** `todo-cli-v1`

## 3. Requirements

### R1 — Add and list todos

**Acceptance criteria**
- `todo add "text"` appends an item.
- `todo list` prints every item.

### R2 — Complete a todo

**Acceptance criteria**
- `todo done <index>` flips the item's done state.

## 4. Validation

`cargo test` is the regression suite.
