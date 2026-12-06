# Todo CLI — Specification

> Source of truth for **what** we build. Requirement IDs are stable.

## 1. Overview

**Problem.** A small team tracks todos in scattered notes.

**Goal.** A command-line todo manager with a persistent file store.

**Non-goals.** Sync, multi-user, a GUI.

## 2. Repositories

| name | url | base branch |
|---|---|---|
| todo-cli | https://example.com/todo-cli.git | main |

**Project branch:** `todo-cli-v1`

## 3. Requirements

### R1 — Add and list todos

The user can add a todo and list all todos.

**Acceptance criteria**
- `todo add "text"` appends an item to the store.
- `todo list` prints every item with its index and done state.

### R2 — Complete a todo

The user can mark a todo done.

**Acceptance criteria**
- `todo done <index>` flips the item's done state and persists it.

## 4. Validation

`cargo test` is the regression suite.
