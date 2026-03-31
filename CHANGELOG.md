# Changelog

All notable changes to this plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-03-31

### Added
- Config support (`artifactsDir`, `digesterScript`, `enabled`)
- `/sidecar-read <filename>` command to read specific artifacts
- `sidecar_list_artifacts` tool for programmatic artifact listing
- `sidecar_read_artifact` tool for programmatic artifact reading
- `configSchema.jsonSchema` for proper plugin configuration validation
- Periodic cleanup of stale dedupe entries (every 60s)

### Fixed
- Hardcoded paths → now uses `process.env.HOME` + configurable paths
- Weak content hash (first 200 chars) → now uses SHA-256 of full content
- Missing validation of digester script existence before spawn
- Silent error swallowing in `ensureDir()` → now returns detailed errors
- Memory leak in dedupe map → added periodic cleanup interval
- `configSchema` used wrong property structure → now uses `jsonSchema`

### Changed
- Artifact listing: sorted by modification time (newest first)
- Better error reporting for digester failures with specific error messages

## [0.1.0] - 2026-03-29

### Added
- Initial release
- `message_sent` hook to trigger digester after each assistant turn
- `/sidecar-artifacts` command to list recent artifacts
- Async fire-and-forget digester spawning
- Deduplication based on content hash (60s window)