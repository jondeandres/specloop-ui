# Todo CLI — Design

> Source of truth for **how** we build it.

## 1. Overview

A single Rust binary over a JSON file store. Commands parse, mutate the store and
persist it.

## 2. Components

```mermaid
flowchart LR
  cli[CLI parser] --> store[JSON store]
  store --> disk[(todos.json)]
```

## 3. Loop states

This block is intentionally malformed so the view can show a parse error.

```mermaid
stateDiagram-v2
  idle --> running : Start
  running -->
```

## 4. Notes

The rest of the document keeps rendering when one diagram fails.
