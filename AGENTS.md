# Repository Guidelines

## Project Structure

ClipRecipe is a Tauri desktop app for batch video processing. Start with [the architecture guide](docs/architecture.md) when adding a pipeline module or standalone tool.

- `src/` contains the React and TypeScript frontend. Screens live in `views/`, shared controls in `components/ui/`, and Zustand stores in `state/`.
- `src-tauri/src/` contains the Rust backend. Put batch processing steps in `pipeline/modules/`, standalone tools in `tools/`, and Tauri command handlers in `commands/`. Pass structured parameters from the frontend and assemble FFmpeg commands in Rust.
- `src-tauri/tests/` holds integration tests. App icons and bundled resources live in `src-tauri/icons/` and `src-tauri/resources/`.

## Build and Development Commands

Run these commands from the repository root.

- `npm ci` installs locked dependencies, including FFmpeg and FFprobe for development and testing.
- `npm run tauri dev` launches the desktop app. Use `npm run dev` for the Vite frontend alone.
- `npm run typecheck` checks TypeScript. `npm run build` also produces the frontend bundle.
- `npm run tauri build` packages the desktop app for the current platform.

## Coding Style and Naming

Use two-space indentation in TypeScript, PascalCase for React components, and camelCase for functions and variables. Write UI labels in Chinese, use shadcn/ui controls, and take colors from `src/index.css`.

Use four-space indentation and snake_case for Rust functions and modules. Serialize parameter fields as camelCase and keep frontend defaults aligned with Rust `Default` implementations. From `src-tauri/`, run `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings`.

## Testing Guidelines

Cover each module or tool with Rust unit tests that assert generated filters or arguments and an integration test that runs FFmpeg on media generated with `lavfi`. Name integration files `pipeline_<name>.rs` or `tool_<name>.rs`. From `src-tauri/`, run `cargo test --test pipeline_trim` for one target or `cargo test` for the suite.

## Commits and Pull Requests

Use short imperative commit subjects, such as `Memoize queue rows`. For new features, open an issue first and agree on a feature ID such as `pipe.crop`. Use that ID in the backend, `src/features/registry.ts`, and `docs/specs/`.

In the PR, describe the behavior change, link the relevant issue, and list the checks you ran. Record user-visible changes in `CHANGELOG.md`.
