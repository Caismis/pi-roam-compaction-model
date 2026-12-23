# Changelog

## [0.1.1]

### Fixed

- Use the configured dedicated compaction model even when it is not one of the session's models currently in use (`api.models` only holds models in use, which made the plugin fall back to the main model).
- Include the reason in the `unavailable` warning when a dedicated model cannot be used.

## [0.1.0]

### Added

- A Pi Roam settings page for choosing native compaction behavior.
- Follow-main-model and dedicated-model modes.
- Automatic fallback to the active conversation model when the dedicated model is unavailable or fails.
- Manual, threshold, and overflow compaction filters.
- English and Simplified Chinese localization.
