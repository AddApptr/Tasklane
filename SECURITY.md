# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: **Security → Report a vulnerability**
on this repository. Do not open a public issue or pull request for a suspected vulnerability.

Include the affected version or commit, what an attacker can do, and steps to reproduce.
You will get an acknowledgement, and we will coordinate a fix and disclosure with you.

Only the latest release and `main` receive security fixes.

## What to know when running Tasklane

- **Claude execution runs execute code.** Implement-mode runs work with permission prompts
  disabled and can run any command inside the container with the configured repository
  credentials. Keep the container unprivileged, scope git tokens to the repositories Claude
  should touch, restrict who may run Claude per project, and review every pull request.
- **Untrusted text can reach Claude.** Issue descriptions, comments and Slack messages are
  model input. This is why the remote MCP connector does not offer `run_claude`.
- **Tasklane does not rate-limit.** Put it behind a reverse proxy that does, particularly the
  sign-in and `/tasklane/mcp/*` routes if they are reachable from the internet.
- **Secrets** set in the UI (API keys, tokens) are stored in the SQLite database in the data
  volume. Protect that volume and its backups.
