# Changelog

All notable changes to dsh-pilot. Releases are distributed through this GitHub repository and version tags, not the unrelated unscoped npm package.

## [0.7.4] - 2026-12-04

### Fixed

- Read plugin row options from Cordis `apply(ctx, config)` rather than the non-injected `ctx.config` service. Version 0.7.3 could fail activation on DSH 0.2.2-rc.5; headed/window options now reach each session.
- Reserve browser debugging ports atomically with Chromium's port-zero launch, then verify the private `DevToolsActivePort` browser token. Simultaneous sessions no longer race for a probed port.
- Record profile ownership and require both recorded processes to be gone before a stale sweep. Live hosts, unknown/legacy profiles and malformed ownership records are never removed solely because of their age.
- Make failed launches retryable, share in-flight launches, preserve newer profile references during delayed cleanup, and await browsers already evicted from the pool. Retry Windows handle-release errors and report pending cleanup instead of declaring it complete.
- Subscribe to load events before navigation, surface CDP navigation errors, and cancel event/command waits when aborted or disconnected. Fast pages no longer miss their load event and wait for the full timeout.
- Detect machine-wide and per-user Windows Chrome installations as well as Edge. Support `DSH_PILOT_BROWSER` or row `edgePath` for nonstandard executable locations.
- Keep a browser that refuses to stop reachable and retry it on the next shutdown instead of dropping it with the pool entry. `disposeAll` returns `{ cleaned, cleanupPending, retained }` where `cleaned` counts only sessions whose profile is actually gone: a real stop failure still rejects, a profile that could not be removed yet is reported as `cleanupPending` and stays retired, and each later `disposeAll` retries the same Pilot until the directory is removed. Failures are recorded once per pilot.
- Refuse to launch a new browser while the previous profile directory is still on disk, instead of overwriting `profileDir` and losing the path the retry needs.
- Never evict a session with an operation in flight; a live browser is evicted only after a minute idle, and a full pool refuses a new session with an explicit error rather than exceeding the cap or stopping someone else's page. A disposed pilot can no longer relaunch itself, while `pilot_close` still leaves the session restorable.
- Validate the `webSocketDebuggerUrl` returned by `/json/new` against the launch's own loopback port and a `/devtools/page/` path before connecting.
- Attach a handler to the pool disposer registered with `ctx.effect`, so a failed cleanup at host shutdown is logged instead of becoming an unhandled rejection.
- Re-verify and release a previous session before resetting identity or allocating a new profile. After an unverifiable stop, `ensure()` now refuses to launch a replacement and keeps the endpoint identity and profile until the old browser is proven gone.
- Close the real browser through its own browser-level DevTools endpoint when the spawned handle was a Windows launcher that already exited, and verify that endpoint stops answering before reporting a stopped session. Discovery now tolerates a launcher handoff (including one that happens after the session is ready) instead of treating the handle's exit as the browser's death, and a profile whose browser pid cannot be proven is never auto-swept. The endpoint identity (port + `/devtools/browser/<id>`) is checked before closing, so a reused port is never closed as ours. Based on the report and analysis in [#10](https://github.com/guo6x/dsh-pilot/issues/10) by @cryaciccl.

### Security

- Do not retain typed values in the cockpit action log or echo password input values in normal snapshots / click results. This does not hide values a user explicitly reads through `pilot_eval` or tool argument logging controlled by the host.
- Cockpit HTTP routes now require loopback peers, a local Host matching the listening port, and matching browser Origin / Fetch Metadata. Cross-site and DNS-rebinding requests are refused before actions; mutations require JSON. This is not authentication against other local programs.

### Tests

- Add configuration, lookup-retry, profile-race, cross-host ownership, browser-discovery, in-flight launch and pool-disposal regressions.
- Exercise cockpit request fencing through a real local HTTP server, including simple cross-origin POSTs, null/malformed origins and hostile Hosts.
- Browser navigation, form, history, concurrent-session cookie isolation, crash and cleanup tests now use only local fixtures; generated suite artifacts are removed.

## [0.7.3] - 2026-10-05

### Added

- Opt-in visible browser window: `DSH_PILOT_HEADED=1`, `new Pilot({ headed: true })`, or `config: { headed: true }` on the plugin row opens a real, movable Edge/Chrome window (`--window-size`, GPU on) instead of the headless default, so the page the agent is driving can be watched and dragged directly. Headless stays the default because automated runs open browsers in bursts (a matrix run would otherwise pop one window per route).
- `windowWidth` / `windowHeight` (default 1440x900) set the initial size of that window.

Idea from @im4ever's fork, which shipped headed-by-default; this version keeps headless as the default and makes the mode switchable instead.

### Tests

- Text and element assertions now run against a local fixture page instead of example.com, which replaced its copy in October 2026 and broke every text assertion at once. Real-site navigation semantics (click, back, reload, selector matching) still run against a public page.
- Window mode is covered: default headless, explicit option, env-var parsing (trimmed, case-insensitive, empty means headless), size overrides, and pool pass-through.

## [0.7.2] - 2026-09-13

### Fixed

- Browser profiles are no longer orphaned in the temp directory ([#6](https://github.com/guo6x/dsh-pilot/issues/6)). `stop()` swallowed a failed removal in an empty `catch` and forgot the path anyway, an unexpected browser exit never cleaned up at all, and a force-killed host left its profile behind forever. Removal now waits for the browser process, retries while Windows releases crashpad/GPU handles, reports a failure instead of hiding it, and keeps the path until the directory is confirmed gone.
- Every launch sweeps the temp directory for abandoned `dsh-pilot-*` profiles: first whatever this process queued after a failed removal, then any profile older than an hour that no live launch owns. A directory name must match `mkdtemp`'s exact shape, so unrelated fixtures under the same prefix are never touched.
- A browser that fails to spawn is handled (`child` `error`) instead of skipping profile cleanup.
- A debugging port is chosen by binding it instead of probing it over HTTP, and a pilot only drives a browser whose endpoint reports that same port. A busy browser could miss the old 400 ms probe, which let a new pilot take an occupied port and drive another session's browser.

### Tests

- The smoke suite now asserts that a stopped browser's profile is gone, that an externally killed browser's profile is reclaimed, and that the start-up sweep removes a stale profile while leaving a fresh one and unrelated fixtures alone.

## [0.7.1] - 2026-08-25

### Changed

- Put a real cockpit recording and a copy-paste first-run path above the fold in both READMEs: install, restart, visible success signal, first safe task, and recovery steps.
- Extend the demo recorder to show pinning a cockpit session and returning to automatic following when a multi-session fixture is available.

## [0.7.0] - 2026-08-25

### Added

- A cockpit session switcher: choose any live agent session to inspect its isolated browser, or choose **Latest activity** to follow the most recently active one automatically.
- The cockpit state endpoint now provides lightweight session metadata and accepts a loopback-only session-selection request. Existing `sessions` and `session` fields remain available for older clients.

## [0.6.1] - 2026-08-25

### Fixed

- Make GitHub installation the primary documented command while npm publishing remains unavailable.
- Verify the packed release contents in the standard test command, so every installable entrypoint is checked in CI.

### Changed

- Add copyable 60-second browser and bounded form-workflow prompts, plus an at-a-glance comparison of the ref-driven, human-visible control model.

## [0.6.0] - 2026-08-25

### Added

- `pilot_fill` — fills up to 20 text inputs, textareas, and selects in one call by their visible label, aria-label, placeholder, name, or id. Values go through native setters and input/change events without entering the action log.
- `pilot_upload` — assigns one to ten existing absolute-path files to a file input through CDP, by snapshot ref or CSS selector; regular files only, 100 MB total cap.
- End-to-end local-form coverage for label-driven filling, select choices, file-input assignment, and the resulting `change` event.

## [0.5.0] - 2026-08-25

### Added

- `pilot_wait_for` — polls until all supplied text, visible-selector, and/or URL conditions are met (up to 30 seconds), so agents can wait for asynchronous pages without guessing a sleep duration.
- `pilot_assert` — checks the same conditions exactly once and returns explicit evidence for the agent's next decision.

## [0.4.1] - 2026-08-15

### Added

- `pilot_download` — a 13th tool that downloads a resource (default: the current page) through the page's own `fetch`, inheriting cookies/session auth; saves to the session workspace by default, 20 MB cap.

## [0.4.0] - 2026-08-15

### Added

- **Snapshot diffing**: `pilot_snapshot` returns a `changed` summary versus the previous snapshot (URL/title changes, text length delta, elements added/removed by fingerprint match); the diff window resets on navigation.
- `pilot_diff` — a 12th tool that reports ONLY the change summary, so a text-only agent can judge whether an action worked without re-reading the whole page.

## [0.3.0] - 2026-08-15

### Added

- `pilot_back` — go back in history, waits for the page to settle
- `pilot_reload` — reload the current page, waits for it to settle
- `pilot_wait` — wait 1–30000 ms for async page content
- Cockpit panel shows a session indicator (`×N`) when several sessions are browsing

### Fixed

- Click now registers its load waiter **before** triggering the click, so the navigation settles correctly even when the load event fires faster than the listener registration (race condition in 0.2.x); click returns the settled URL and title
- `waitForLoad` never rejects on timeout

## [0.2.1] - 2026-08-15

### Fixed

- `pilot_screenshot` creates missing parent directories instead of failing with ENOENT
- `pilot_close` returns lossless JSON (`{ok, status}`) instead of `undefined`, which the harness rejected as "not lossless JSON"

## [0.2.0] - 2026-08-15

### Added

- **Element ref bridge**: `pilot_snapshot`/`pilot_open` return a numbered interactive-element list; `pilot_click`/`pilot_type` accept a `ref` (number) and no longer require CSS selectors. Stale refs fail loudly with a hint to re-snapshot.
- **Per-session browser pool**: each agent session gets its own browser (LRU-capped at 8); the cockpit panel follows the most recently active session.

### Fixed

- `pickPort` skips occupied debugging ports instead of giving up on the first one

## [0.1.4] - 2026-08-15

- npm-first install instructions (npm publishing pending 2FA)

## [0.1.3] - 2026-08-15

### Fixed

- Stripped a UTF-8 BOM from `package.json` that broke dsh profile boot

## [0.1.2] - 2026-08-15

### Added

- Panel buttons/inputs carry `title` attributes (accessibility + automation)
- Demo recorder script with per-step assertions

### Fixed

- `pickPort` bug (superseded by the 0.2.0 fix)

## [0.1.1] - 2026-08-15

### Fixed

- **inject timing**: declared `inject: ['webServer', 'tools']` so route/tool registration happens after those services activate; previously `ctx.get()` at apply time returned `undefined` and the plugin registered nothing

## [0.1.0] - 2026-08-15

### Added

- Zero-dependency CDP client over the native Node ≥ 22 WebSocket
- Headless Edge/Chrome controller with isolated profiles and dynamic debugging ports
- Loopback-only HTTP API (`/dsh-pilot/*`)
- First tool set: `pilot_open`, `pilot_snapshot`, `pilot_click`, `pilot_type`, `pilot_press`, `pilot_screenshot`, `pilot_eval`, `pilot_close`
- Draggable cockpit panel (sidebar entry + overlay), bilingual README, end-to-end smoke test
