<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Pull Request Workflow

For every code or configuration task in this repository, deliver changes via a GitHub Pull Request for approval (matching the Devin workflow):

1. **Branch off latest `origin/main`:** Before making edits, run `git fetch origin main` and create a fresh feature branch named `gemini/<short-slug>` from `origin/main`. Never commit or push directly to `main`.
2. **Verify before pushing:** For code or config changes, run `npm run typecheck`, `npm run lint`, and `npm run build` and make sure they pass before committing.
3. **Open a PR:** Commit with a clear message, push the branch (`git push -u origin <branch>`), and open a ready-for-review PR against `main` via `gh pr create` with a concise summary of changes and verification results.
4. **Wait for approval:** Share the PR link with the user and never merge the PR unless explicitly asked. If review feedback is given, push follow-up commits to the same branch.

