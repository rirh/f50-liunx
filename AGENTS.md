# Repository Guidelines

## Project Structure

- `f50d/crates/` contains the Rust daemon and its `f50.*` ubus API. `f50d/openwrt/` contains service scripts and integration files.
- `f50-web/src/` contains the React/Vite console. Route code lives in `src/views/`, shared components in `src/components/`, and static assets and Swagger UI in `f50-web/public/`.
- `f50-proxy/` builds the proxy from the separate One Node client checkout. Point `ONE_NODE` at that checkout when needed.
- `boot/`, `installer/`, `kernel/`, and `systems/{base,openwrt}/` cover boot images, installation, the vendor kernel, and root filesystem overlays. Host-side hardware and installer tests live in `tests/`.

## Build and Development

- `make build` builds the device daemon, proxy, and web console. Use `make f50d`, `make proxy`, or `make web` for one component.
- `make dev` runs Vite at `127.0.0.1:5173` and forwards device requests to the configured OpenWrt host. Copy `make/local.mk.example` to the ignored `make/local.mk` to set `DEVICE_IP` or `SSH_TARGET`.
- `make kernel` uses Docker to build the vendor kernel and modules into `out/`. Use `make deploy-web` or `make deploy-f50d` for targeted SSH updates. `make install` flashes the device.

## Coding Style

Use four spaces in Rust and Python, two in TypeScript, and tabs for Make recipes. Keep shell scripts portable to their declared interpreter, including BusyBox `sh` on OpenWrt. Use `snake_case` for Rust API fields, PascalCase for React components, and kebab-case for their filenames. Follow the checked-in rustfmt and Prettier settings. `make lint` checks Rust formatting, Clippy, and Oxlint.

## Testing

`make test` runs Rust workspace tests, One Node Go tests, lint, and the web type check. `make test-installer` discovers Python `unittest` cases named `tests/test_*.py`. `make test-all` runs both groups. Use the fake-device helpers for installer and boot regressions, and record real-device results separately.

## Commits and Pull Requests

Use short, scoped subjects in the style of recent commits, such as `feat(clients): add per-MAC traffic limits`. Describe the affected component, link related issues when available, and report the checks run. Include screenshots for visible console changes. Keep device backups, vendor dumps, and local build outputs out of commits.
