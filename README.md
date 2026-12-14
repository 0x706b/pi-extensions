# Pi extensions

A pnpm monorepo for Pi extensions. Each directory under `packages/` is a separate local Pi package.

| Package                                               | Purpose                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------ |
| `compact-tools`                                       | Compact tool output, with optional overrides for external renderers.     |
| `herdr-subagents`                                     | Read-only child terminals for background subagent runs in desktop Herdr. |
| `side-by-side-diff`                                   | Before-and-after views for expanded edit results.                        |
| [`sidebar`](packages/sidebar/README.md)                | Slate’s session dashboard and resources, without replacing the editor.   |
| `working-wipe`                                        | Bold Working text with a repeating left-to-right highlight.              |
| [`working-styles`](packages/working-styles/README.md) | Slate's four working animations, with a `/working-style` picker.         |

## Development

Use Node.js 22.19.0 or newer and pnpm 11.2.2. The root `package.json` pins the pnpm version.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm --filter compact-tools test
```

`pnpm typecheck` runs strict TypeScript checks on all `.ts` files under `packages/`, including tests, without generating files. Imported JavaScript modules are allowed but are not checked. Dependency declaration files are skipped because Pi's published declarations contain JSON imports without the attributes required by NodeNext.

The tests use Node's test runner. The compact-tools tests also load Pi's internal renderer APIs from the pinned development dependency. No global Pi installation is needed for the default tests.

Pi provides the runtime packages declared in each extension's `peerDependencies`. The workspace installs Pi 1.10.0 for development and tests. The workspace disables the transitive `protobufjs` build script, which the default tests do not need.

Run `pnpm format` to format the repository. See [herdr-subagents](packages/herdr-subagents/README.md) for its runtime requirements and optional integration tests.

## Current installation

The extraction keeps these links active:

```text
~/.pi/agent/extensions/compact-tools     -> ~/dev/pi-extensions/packages/compact-tools
~/.pi/agent/extensions/herdr-subagents   -> ~/dev/pi-extensions/packages/herdr-subagents
~/.pi/agent/extensions/side-by-side-diff  -> ~/dev/pi-extensions/packages/side-by-side-diff
```

Run `/reload` in Pi after changes. Keep the repository at this location or update the links when you move it.

## Other installations

To install all extensions from another checkout, use the root Pi manifest:

```sh
pi install /absolute/path/to/pi-extensions
```

To install one extension, use its package directory instead:

```sh
pi install /absolute/path/to/pi-extensions/packages/compact-tools
```

Use either the existing links or `pi install`, not both. Installing the root package loads all extensions.

`working-wipe` is not included in the existing links above. To install it separately:

```sh
pi install /absolute/path/to/pi-extensions/packages/working-wipe
```

Run `/reload` after installation. The extension replaces the working spinner with bold `Working` text and sweeps a three-letter highlight across it every second. It uses the current theme's muted and accent colors. Pi runs and stops the animation through its built-in loader. Other extensions that change the working message or indicator can override this appearance.

All packages are private. This repository does not configure publishing, a remote, or release automation.
