# Changelog

## [1.5.0] - 2026-12-14

### Maintenance

- the disarm mutation rides gh's typed field (-F), not the raw field (-f) (#23)

## [1.4.0] - 2026-12-13

### Maintenance

- the caller rides pull_request - pull_request_target is platform-blocked (#20)

## [1.3.0] - 2026-12-13

### Maintenance

- add the release kit verdict gate caller (AzDO #2979) (#18)

## [1.2.1] - 2026-12-13

### Fixed

- the pre-push secret scan is scoped to the pushed range (AzDO 2982) (#16)

## [1.2.0] - 2026-12-06

### Maintenance

- report actionlint on every PR and add CODEOWNERS and a verdict-gate PR template (#14)

## [1.1.1] - 2026-12-03

### Fixed

- the hook installer skips the packed/install context (the .git guard) (#12)

## [1.1.0] - 2026-11-28

### Added

- promote opencode-auto-continue-mac-dev dev main to production main (the 2026-11-28 wave) (#8)

## [1.0.0] - 2026-10-16

### Breaking Changes

- implement auto-continue for the opencode v2 plugin API (dual-shape) (#5)

### Added

- implement auto-continue for the opencode v2 plugin API (dual-shape) (#5)

## [0.0.1] - 2026-10-16

### Fixed

- release branch hygiene (pycache ignore, no bytecode in CI, docstring) (#3)

### Maintenance

- bootstrap repository (clean-room skeleton, pipeline) (#1)
- initialize repository (license, readme, gitignore)
