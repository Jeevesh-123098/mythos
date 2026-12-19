# Security

Mythos runs only on your own computer: it listens on `127.0.0.1`, requires a per-launch token, and checks the `Host`/`Origin` headers. It makes no network requests unless you configure an AI provider, and then only to the URL you set.

**Reporting a vulnerability:** please use GitHub's *Security → Report a vulnerability* (private advisory) on this repository rather than a public issue. Include steps to reproduce and the version.

Things worth knowing:
- The AI API key is stored **unencrypted** in the app's local settings database (by design — it is your machine). Don't share your data folder.
- Never commit your worlds or data folder; `.gitignore` already excludes them.
