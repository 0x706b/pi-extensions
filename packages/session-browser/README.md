# session-browser

A Pi extension that adds a split-pane overlay to browse, search, preview, and switch between saved sessions.

## Installation

Install the root monorepo or this package directly:

```sh
pi install /absolute/path/to/pi-extensions/packages/session-browser
```

## Usage

Open the session browser in interactive terminal mode with either of these triggers:

- Run `/sessions` (optionally with an initial search query, such as `/sessions auth`).
- Press `alt+s`.

If your terminal on macOS does not send Option as Meta, use `/sessions` directly.

## Keybindings

| Key                   | Action                                                     |
| --------------------- | ---------------------------------------------------------- |
| Type / `Backspace`    | Filter sessions by name, messages, and working directory   |
| `↑` / `↓`             | Move selection in the session list                         |
| `PgUp` / `PgDn`       | Scroll preview pane up or down a page                      |
| `Ctrl+U` / `Ctrl+D`   | Scroll preview pane up or down a page                      |
| `Shift+↑` / `Shift+↓` | Scroll preview pane up or down 3 lines                     |
| Mouse wheel           | Scroll the list or preview pane under the cursor           |
| `Tab`                 | Toggle between current folder and all folders              |
| `Enter`               | Switch to the selected session (closes if already current) |
| `Esc` / `Ctrl+C`      | Close without switching sessions                           |
