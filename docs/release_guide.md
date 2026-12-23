# Polaris ERP Agent Release Guide

This repository is the main Polaris AI Agent server application. It is not published as an npm or Python package. Releases are created with Git tags and GitHub Releases.

## Versioning

- Current version: `0.1.0`
- Tag format: `vMAJOR.MINOR.PATCH`
- Use semantic versioning:
  - `PATCH` for bug fixes and documentation-only release corrections.
  - `MINOR` for backward-compatible features.
  - `MAJOR` for breaking API, deployment, or database changes.

## Pre-Release Checklist

Run these commands from the repository root:

```bash
python scripts/ops/package_admin_dist.py
python -m pytest -q
python scripts/ops/check_admin_dist.py
git diff --check
```

If database migrations changed, verify the corresponding files in `database/` and update the relevant database documentation under `docs/`.

## Create A Release

1. Update `VERSION`.
2. Update `CHANGELOG.md`.
3. Commit the release files.
4. Create and push the tag:

```bash
git tag -a v0.1.0 -m "v0.1.0"
git push origin main
git push origin v0.1.0
```

5. Create a GitHub Release from the tag and paste the matching `CHANGELOG.md` section.

## Release sources

Use GitHub [BennettLocke/polaris-erp-agent](https://github.com/BennettLocke/polaris-erp-agent/tree/main) (`main`) as the single source of truth for the server, admin and mini program.

- Mini-program application: [apps/miniprogram/](../apps/miniprogram/README.md)
- UI component library: `BennettLocke/bennett-locke-ui`
- Device client: `BennettLocke/polaris-xiaoxing-device`

[Admin release and rollback](admin-release.md)
