<div align="center">

<img src="assets/logo.png" width="112" alt="dsh-columbina-pet" />

# dsh-columbina-pet

**Columbina (Genshin Impact) 2D live desktop pet · DeepSeek Harness plugin**

Four sprite sets · 76 official voice lines in three languages · Weather reports · Real physics · Meme moments

<p><a href="README.md">中文</a> | <strong>English</strong> | <a href="README.ja.md">日本語</a></p>

[![License: MIT](https://img.shields.io/badge/License-MIT-a98cc9.svg)](LICENSE)
![DSH](https://img.shields.io/badge/DSH-0.2.x-a98cc9.svg)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-a98cc9.svg)

<br />

**Author**: [六硬币的好活](https://space.bilibili.com/1947282109) · Bilibili uid **1947282109** ｜ [GitHub @Yuanawaqwq](https://github.com/Yuanawaqwq)

</div>

---

## What this is

Columbina — "Damselette", Third Seat of the Fatui Harbingers in Genshin Impact — living on your DeepSeek Harness desktop: she floats above every other window, swings with real physics when you drag her, speaks softly according to the time of day and the scene, recites her official voice lines in her own voice, and reports today's weather.

This repository is the **2D-only fork** of [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) (MIT): it keeps and deepens the 2D live sprites, voice lines, menus and physics, **removes the upstream 3D sprite switching, which was never finished**, and adds weather reports along with the docs, placeholders and copyright notes an open-source release needs.

> 中文简介：一款跑在 DeepSeek Harness 上的《原神》哥伦比娅 2D live 桌宠——四套形象、76 句中 / 日 / 英官方原声台词并配同步字幕、天气播报与真实物理。上游的 3D 模式已被特意移除。素材授权见 [NOTICE.md](NOTICE.md)。

## What comes next

Let me put the expectations up front:

- **The feature set is basically settled.** I won't keep piling on new features. From here the work is two things: keeping up with new DeepSeek Harness releases (fix whatever an API change breaks, and update the compatibility declaration with it), and continuing to smooth out what already exists — performance, stability, and the small rough edges in the interaction.
- **If you want a feature, come and ask.** DM [六硬币的好活](https://space.bilibili.com/1947282109) on Bilibili (uid 1947282109); or do it yourself — the project is MIT, and merging it back is welcome (a PR is fine, and if you're not familiar with the flow you can just show me the diff first).
- **If you hit a bug, do come and tell me to fix it.** This one has the highest priority — don't sit on it, and don't hack around it yourself. When reporting, include as much as you can: DSH version + plugin version (the `version` field under "Health check" below), the symptom and the steps to reproduce, and the lines containing `[dsh-pet]` from the F12 console or the logs.

## Preview

| Desktop mode | Context menu |
| :-: | :-: |
| ![Desktop mode](docs/screenshots/01-desktop.png) | ![Context menu](docs/screenshots/02-menu.png) |

| Four 2D live sprite sets | Settings panel |
| :-: | :-: |
| ![Four sprite sets](docs/screenshots/03-skins.png) | ![Settings panel](docs/screenshots/04-settings.png) |

## Release notes

> Version-by-version details live in [CHANGELOG.md](./CHANGELOG.md); downloadable packages are on [Releases](https://github.com/Yuanawaqwq/dsh-columbina-pet/releases). Recent releases get a section here explaining **what changed and whether you need to touch your settings**.

### 1.2.9

This maintenance release improves preference saving, weather reports, and desktop playback. Fully quit and reopen DSH after upgrading. Your existing settings are kept.

- **Preferences and drafts.** Hosts sharing a preference store on the same machine validate both the revision and the store identity before saving. Unsaved changes can be archived when the store changes, then restored and explicitly saved when returning to the original store.
- **Weather and subtitles.** Changing the location invalidates stale forecasts and subtitles. A manually requested desktop weather line waits for the current line to finish. Subtitles remain available if a recording fails and there is no matching clip.
- **Diagnostics.** The `diagLog` setting can change while DSH is running. Desktop playback failures, queueing, and watchdog timeouts are logged.
- **Voice-pack installation.** Concurrent installs in separate DSH homes keep separate temporary downloads and clean them up after installation.
- **Verification.** 29 test files and 1,545 assertions.

### 1.2.8 · 2026-12-01

> A **wrap-up release**: seven fixes plus a round of performance and stability work. No new features, no sprite or voice-line changes. **No setting needs to change**; please **fully quit and reopen DSH** after upgrading (host, desktop helper and the web side all changed).

- **Re-locating no longer lets an old answer talk over the new one**: a slow city lookup or weather reply that started before you clicked "re-locate" could land on the new coordinates, rename the new city back, or speak an outdated forecast ahead of the fresh one. Location lookups, weather fetches and announcements now each carry their own sequence number, and late replies from an older round are dropped.
- **The whisper subtitle overlay is removed when you switch display mode**: it lives on `document.body` and does not unmount with the pet component, so switching web → desktop used to leave it in the corner for a few seconds. It is now removed explicitly, with its timers cleared and its follow loop stopped.
- **The model dropdown in settings no longer flashes away**: the panels behind "whisper model" and "chat model" are now rendered with `createPortal` on `document.body` and positioned in viewport coordinates, so the settings panel's scroll container can no longer clip them at the window edge. The list stays open and selection works.
- **Enter while an IME candidate is open no longer sends**: committing a candidate with Enter (Chinese/Japanese input) used to send the message. The web chat, model search and desktop chat now all detect composition; Enter only commits the candidate, and a plain Enter still sends.
- **Bubbles follow the real playback lifecycle**: subtitles light up only when the audio actually starts; a naturally finished line lingers 900 ms before it is retired; cancelling or switching retires it immediately; a stalled network times out after 10 s instead of blocking the queue. Official voice lines use `audio.ended` as the primary end-of-line signal, with time as a fallback.
- **Playback watchdog**: a stall-based guard — up to 10 s to start, 5 s without `currentTime` progress to be considered stuck. After waking from sleep it grants a fresh observation window instead of counting suspended time as a stall. A timeout settles the line exactly once and releases the queue, and every late event is sealed off.
- **Performance**: one fewer config read per save and no race between the two pre-checks; web subtitle styles are written only when geometry moves more than 0.5 px (240 → 0 writes/s when still); HTTP media ranges reuse one file handle (2 → 1 opens per `206`); the desktop bridge now streams assets — 20 MiB hot-read peak RSS delta 59.27 → 5.51 MiB, first chunk 22.70 → 2.85 ms.
- **Tests**: **19 files / 722 assertions**; new `test/test-playback-lifecycle.cjs` (104 assertions: bubble ownership, tail on natural end, immediate retract on cancel, watchdog and late-event sealing); plus 16 assertions for the model dropdown, DOM guards and weather request merging.

### 1.2.7 · 2026-11-19

> A **weather-only fix release**: no new features, no sprite or voice-line changes. Three things feel different — the answer comes the moment you click, the city name is in your language, and stale readings say which day they are from. **No setting needs to change**; please **fully quit and reopen DSH** after upgrading (only `voice.js` inside the desktop helper changed).

- **Clicking "today's weather" actually asks again**: 1.2.5 turned off the forced refresh along with the automatic rotation, so repeated clicks returned the same cached reading for up to 20 minutes. Manual clicks now always force a refresh; only the automatic background rotation uses the cache.
- **An expired location no longer takes the whole answer down**: once the coordinates were older than 24 hours, every click re-queried the geolocation service; when that service hiccuped the weather could not be reached at all and only an old reading was left. The saved coordinates are now **used first** and refreshed quietly in the background, and a failed re-locate falls back to the saved ones instead of failing the whole sentence.
- **The city name is localized**: refreshing the coordinates no longer drops the Chinese name (the lookup service only answers in English, and the old build let it overwrite). A slow name lookup is no longer abandoned on timeout — it keeps running and writes its result back to the cache. The name is also warmed once at startup instead of waiting for your click.
- **Stale readings say when they are from**: readings from another day read "older reading, 11-18 21:38", with the year when it differs; anything under 5 minutes old is not labelled at all.
- **No more text jumping in place**: when the fresh reading arrives the old bubble retracts, a short bridge line ("Mm... let me take another look.", also in Chinese and Japanese) fills the gap for at least 2 s, and it keeps standing while the network is still slow.
- **DSH 0.2.2-rc.4 / rc.5 compatibility**: both are listed in `dsh.compatibility.dshReleases`. The rc.5 changes (refusal error code, default search provider) do not touch the pet; verified running as before.
- **Tests**: new `test/test-127-weather.cjs` (36 assertions: saved-coordinate-first, re-locate fallback, a slow city lookup not delaying the weather, the lookup writing back after the timeout, cache hits inside 20 minutes, all three manual entry points). **16 files / 373 assertions** in total.

### 1.2.6 · 2026-11-18

> No new features, no changes to the sprites or the voice lines — this one is about **making her move smoothly**: no more stutter at every loop point, the web pet now follows the same path as the desktop one, the weather gets a reply while it is still thinking, and diagnostic logs no longer need an environment variable. **No setting needs to change**; please **fully quit and reopen DSH** after upgrading (host, desktop helper and web half all changed).

- **Looping animations no longer stutter once per lap**: whenever a clip had to play more than once, every lap ended with the play head being sent back to 0 and restarted — which is exactly the black flicker at the loop point. The clip now loops natively through the video element's `loop`, and the flag is dropped once the dwell time is up so the last lap runs to its natural end. Desktop helper and web pet now share **one** implementation (the web half had been left on the old seek-and-replay one).
- **"Switch interval" now means what it says**: it used to be "the first lap finishes, then wait N seconds", so idle motions (played at 0.6×) often took 6–10 s to change and the setting barely mattered. Now N seconds means "play at least N seconds, then swap when this lap ends". Want the old leisurely pace back? Set the interval to **3000–5000 ms**.
- **Whisper images are back on the web pet**: the 1.2.5 subtitle fix dropped a step — once the subtitle moved to its own overlay it only wrote the text, so `image` reached the browser but nothing drew it (the desktop pet was unaffected). The overlay now builds the picture the same way as before: an explicit `url` wins, otherwise the meme name resolves to `/pic/memes/<name>.png`, with the image above the text and scaled to the pet.
- **The weather answers while it is still thinking**: if the network is slow, after 4 s she says "the clouds are a bit thick, give me a moment…" (Japanese and English too) instead of staying silent for a dozen seconds.
- **A clear answer when it cannot be reached**: the failure line became "the weather today… I cannot get it right now. I will try again a bit later.", the bubble stays 5.6 s instead of 4.2 s, and she retries **silently in the background after 20 s** — even a success there will not interrupt you.
- **Stale readings are labelled**: when the network hiccups she answers from the last cached reading and appends "older reading, 21:38", and schedules a background refresh so the next answer is fresh.
- **Diagnostic logs no longer need an environment variable**: add a top-level `diagLog` to `~/.dsh/columbina-pet/main-config.jsonc` — `true` writes to the default `diag.log`, or give it a path (relative paths land under `~/.dsh/columbina-pet/`). `DSH_PET_DIAG_LOG` still wins when set, so ad-hoc debugging works as before.
- **Tests**: new `test/test-126-polish.cjs` (65 assertions: it slices `installAnimPacing` and `applyDiagLogSetting` out and runs them against fakes — when `loop` is set and dropped, self-stop on generation change, the fallback replay when `loop` is unavailable, the four `diagLog` values and the env-variable precedence, and the web half's matching behaviour). Ten more regression assertions for the web subtitle image live in `test/test-whisper.cjs`. **15 files / 333 assertions** in total.
- **README (all three languages)**: 1.2.6 notes added; the diagnostic-log section covers the config-file form; the switch-interval wording is now literal.

> Release notes for 1.2.5 and earlier now live in [CHANGELOG.md](./CHANGELOG.md).

## Features

- **Four 2D live sprite sets**: `official` (official emote pack), `nochoker` (no eyepatch), `open` (eyepatch · eyes open) and `closed` (eyepatch · eyes closed). Switch them instantly under "2D live sprite" in the context menu; each set carries its own idle / click / drag / event animation tree (246 webm files in total).
- **Official voice lines in three languages**: 76 official Columbina voice lines, arranged into 94 clips in Chinese / Japanese / English. The voice language and the subtitle language are configured separately; **wherever there is audio there is a subtitle**, and a long line swaps subtitles as it plays.
- **Scene-aware idle chatter**: ten scene pools — greeting, midnight, comfort, thanks, question, play, friend, bedtime, serious, playful — drawn by the current time and recent appearance rate, never repeating back to back; the first 12 seconds after launch stay quiet.
- **Work bubbles take priority**: while a report to the user is in progress, the pet will not snatch the bubble; once its line ends, the bubble is handed back to the work status.
- **Weather reports**: "Weather → Today's weather" in the menu first gives a summary in a bubble (city, conditions, current temperature, today's range), then a beat later follows it with a fitting line in her own voice; offline it falls back to a safe line and never hangs.
- **Real physics**: dragging flings her along an arc, releasing drops her, landing bounces, and the window docks at screen edges; every parameter is configurable.
- **The menu is the settings**: switch interval, 2D live sprite, languages (voice / subtitles / menu), model scale 0.5–3×, voice-line selection and the idle-chatter switch — and the menu itself follows the language setting.
- **Moment memes**: 12 mood images (yay / hug / expect / set off / tasty / thinking / sleep / sleepy / cuddle / sing / curtain call / good night), picked by line tags and scene.
- **Volume and mute** (1.2.0, extended to 0–100 % in 1.2.3): five presets from 20–100 % under "Volume" plus one-click mute; from 1.2.3 the menu also has "Custom volume…", which opens a slider in the settings panel for any percentage. Both desktop and web have the same entry points (each keeping its own copy); a change takes effect immediately and never cuts off the line being played.
- **Three languages, and a panel language of its own** (three languages since 1.2.0; the panel became independent in 1.2.3): voice, subtitles and menu each have their own language, and lines and menus share one zh/ja/en table; from 1.2.3 the settings panel's own language can be selected separately (defaults to "follow menu"). Under Japanese or English, line entries in the menu show that language's **official line title** plus a body preview (`Chat: Singing` / `世間話・歌`), and the same applies to the line checklist in the settings panel.
- **Do Not Disturb** (1.2.0, any time range from 1.2.3): set a window (default 23:00–08:00) during which idle chatter keeps quiet; clicking "Voice lines" by hand still plays. From 1.2.3, besides the four presets you can enter any start / end time in the settings panel (to the minute, crossing midnight supported).
- **Asset self-check and one-click repair** (1.2.0): "Voice pack & assets" in the settings panel counts voice clips / animations / memes in one click, and a missing voice pack is re-downloaded on the spot — no more digging through logs.
- **Power saving** (1.2.0, off by default): after 30 idle seconds the looping idle animation is frozen, and any mouse movement resumes it immediately — easier on the CPU when the pet sits on your desktop all day.
- **Idle animations are selectable** (1.2.0): "Idle animations" in the context menu switches between curated / all animations of the current sprite / pick your own; "Pick your own" opens a searchable checklist in the settings panel (no-eyepatch 82 clips, eyepatch eyes-open 82, eyepatch eyes-closed 65, official emote pack 17), and only the ticked clips are cycled.
- **Web mode caught up** (1.2.0): the web side gains Do Not Disturb, power saving and idle animations (searchable checklist included in its settings panel), while the chatter window, volume and mute have the same entry points as the desktop and each side keeps its own copy (the desktop helper runs on `file://`, the page on http, so `localStorage` never overlapped).
- **Weather city names localized** (1.2.0): the city returned by geolocation is translated according to the subtitle language, so a Chinese UI shows "广州" rather than "Guangzhou"; English and Japanese UIs keep the local spelling.

## Feature guide

Everything here is reachable from the **context menu** or the **settings panel**; each entry below spells out "entry point / how to use it / what to watch out for".

### Sprites and animations (four 2D live sets)

- Entry: "2D live sprite" in the context menu.
- `official` official emote pack, `nochoker` no eyepatch, `open` eyepatch · eyes open, `closed` eyepatch · eyes closed; 246 webm clips across the four sets, each with its own idle / click / drag / event animation tree.
- Switching takes effect immediately and is remembered; the official set is 640×360 VP9, the other three are 500×500 VP8 + alpha.

### Voice and subtitles (official audio in three languages)

- Entry: "Language" in the context menu → set the **voice language / subtitle language / menu language** separately.
- 76 official voice lines are arranged into 94 clips; a long line swaps subtitles as playback progresses, and **wherever there is audio there is a subtitle**.
- Under "Voice lines" you can tick which lines may play (select all / select none / one by one); the choice lands in `prefs.json`.
- **Entry shape (1.2.3)**: under Japanese or English each entry shows that language's official line title (`Chat: Singing` / `世間話・歌`) plus a body preview; titles follow the in-game text, and when the game gives a group one shared title, it is written as "title + index" (`Elemental Skill · 1` / `元素スキル・1`).

### Idle chatter

- Entry: "Idle chatter settings" in the context menu.
- Ten scene pools (greeting / midnight / comfort / thanks / question / play / friend / bedtime / serious / playful), drawn by the current time and recent appearance rate, never repeating back to back.
- The interval is adjustable from 60–180 seconds (default 90); the first 12 seconds after launch stay quiet (scheduled only once per page session).
- **Subtitles (1.2.1)**: idle-chatter subtitles live in their own overlay attached to `body`, so an ancestor's `transform` / `overflow` can no longer clip them; while the pet is dragged or flung, `requestAnimationFrame` keeps them in step; the display time follows the audio's **actual playback progress** (`timeupdate`), so the subtitle is withdrawn as soon as the line ends instead of after a fixed 3.6 seconds. While it plays, F12 logs `[dsh-pet] 字幕跟音频 duration=…` and `[dsh-pet] 字幕收起（计划 …ms）`, so you can tell which branch was taken.

### Do Not Disturb (1.2.0, custom hours from 1.2.3)

- Entry: "Do Not Disturb" in the context menu. Four presets (22:00–07:00 / 23:00–08:00 / 00:00–09:00 / 01:00–10:00), crossing midnight supported.
- **Custom hours (1.2.3)**: "Do Not Disturb → Custom hours…" opens the Do Not Disturb section of the settings panel, where two `<input type="time">` fields take a start and an end (to the minute); a window crossing midnight is marked "(spans midnight)" in the bottom-right corner, and the change is saved immediately.
- This blocks **automatic idle chatter** only; clicking "Voice lines" by hand still plays, and is never muted.

### Volume and one-click mute (1.2.0, 0–100 % since 1.2.3)

- Entry: "Volume" in the context menu → mute switch + five presets 20 / 40 / 60 / 80 / 100 %.
- **Custom volume (1.2.3)**: "Volume → Custom volume…" opens the Volume section of the settings panel, where a slider runs 0–100 % in 5 % steps and applies while you drag (the panel is not rebuilt, so it does not snap back when you let go); dragging to 0 is the same as mute.
- Desktop and web share one set of settings (the same localStorage key); a change takes effect immediately and never cuts off the line being played.

### Idle animations (1.2.0)

- Entry: "Idle animations" in the context menu → curated (recommended) / all animations of the current sprite / pick your own…
- "Pick your own…" opens the **searchable checklist** in the settings panel (no-eyepatch and eyepatch eyes-open 82 clips each, eyepatch eyes-closed 65, official emote pack 17); select all / select none / restore curated are supported, and ticking takes effect immediately.
- Curated pools: official 9 / no-eyepatch 12 / eyes-open 12 / eyes-closed 10 clips, one round every 90 seconds.

### Power saving (1.2.0, off by default)

- Entry: "Power saving" in the context menu.
- After 30 seconds without mouse movement, every playing video is paused (including animations pushed by the host); moving / clicking / switching back to the window resumes them instantly.

### Weather reports

- Entry: "Weather" in the context menu → "Today's weather" (there is also re-locate).
- A bubble gives the summary first (city / conditions / current temperature / today's range), and a beat later a line in her own voice follows; offline it falls back to a safe line.
- City names are localized to the **subtitle language** (1.2.0): a Chinese UI shows "广州" rather than "Guangzhou".

### Asset self-check and one-click repair (web 1.2.0 / desktop 1.2.1)

- Entry: settings panel "Voice pack & assets" → check assets / one-click repair (the desktop context menu has this item too).
- Host endpoints: `GET <prefix>/voice/health`, `POST <prefix>/voice/repair`; they return the directory, count and size of voice clips / animations / memes, and a missing voice pack is re-downloaded on the spot.
- The desktop panel page is a `file://` origin, so these two endpoints answer with `access-control-allow-origin: *` (1.2.1).

### Balance query

- Entry: "Check balance" in the context menu (it can be set to refresh on a schedule in the config).
- It prefers the provider behind the current default model; if that provider is API-key based while this machine has no `DEEPSEEK_API_KEY`, it falls back to querying the DSH account balance (from 1.2.0) instead of just throwing "missing credential" at you.

### Web mode

- The pet inside the DSH web UI shares the same sprites, lines and menu structure as the desktop side; Do Not Disturb / power saving / idle animations / volume are all configurable on the web too, with a searchable checklist in the settings panel.
- Changes on the web side also need a **full DSH restart** to take effect.

### Pet physics

- Dragging has inertia, releasing drops her, landing bounces, and she docks at screen edges; the parameters are adjustable under `physics` in `assets/config.jsonc`.
- "Real physics: on / off" (brought to the web side in 1.2.1): switched off, releasing no longer flings or bounces her and she drops straight to the floor; desktop and web each remember their own choice (web key `columbina-physics-web-v1`).

### Multilingual menu

- The menu and panels support 中文 / 日本語 / English and follow the "menu language" setting; newly added menu items ship in all three languages too.
- The settings panel can pick its own language ("follow menu / 中文 / 日本語 / English", 1.2.3), and line categories and action slice names are trilingual as well.

## Requirements

| Item | Requirement |
| --- | --- |
| DSH | 0.2.x (0.2.1-rc.2 / 0.2.2-rc.1 / 0.2.2-rc.3 desktop builds verified working) |
| Node.js | ≥ 22.12 |
| OS | Windows / macOS / Linux |
| Electron | 43.3.0 (downloaded automatically on first run, or manually `node scripts/ensure-electron.mjs`) |

## Development and testing

- **The published artifact is `lib/`, and there is no build step**: change behaviour by editing `lib/index.js` (host half) or `lib/client.js` (web half) directly.
- `src/` is semi-synchronised TypeScript reference that drifts from `lib/` (the chatter overlay, the web-side real physics and the `data-dsh-pet-subtitle` host additions live only in `lib/`). **For real behaviour, read `lib/`** — see `src/README.md` (repo-only, not shipped in the npm package).
- Self-check commands:

  ```bash
  npm run check   # node --check lib/index.js lib/client.js
  npm test        # every case under test/: zero dependencies, built-ins only, no network
  ```

- **29 test files and 1,545 assertions** cover concurrent preferences, weather, playback lifecycles, media ranges, and the test runner. CI uses Node.js 22 and 24 in `.github/workflows/ci.yml`.
- Before a release, also run `node scripts/check-voice-asset.mjs`: the voice pack is an external asset, so confirm in advance that it is still online.

## Package size: why it is this big, and how to shrink it

In one sentence: **more than 90% of the size is the animation videos of the four 2D live sprite sets**, and the code adds up to about 1.4 MB. The voice pack (33 MB) has been external since 1.1.5 and is not in the package.

### Size breakdown (measured on 1.2.2)

| Component | Size | Notes |
| --- | --- | --- |
| `assets/webm` | **145.6 MB** | 246 clips of 500×500 video with an alpha channel: idle, click feedback, mishap scenes, balance notice, movement |
| `assets/fonts` | 3.9 MB | Shangshou Gummy font (used by subtitles and bubbles) |
| `assets/memes` | 1.4 MB | 12 "moment memes" (static images) |
| `assets/pic` + `logo.png` | 0.5 MB | Preview images and the plugin icon |
| `lib` + `runtime` | about 1.4 MB | Host and renderer code (`lib` 968 KB, `runtime` about 0.5 MB once the clip audio is excluded) |
| Voice pack | **0 (external)** | 76 lines × Chinese/Japanese/English audio, about 33 MB to download and about 25.9 MB on disk, fetched in the background on first launch into `~/.dsh/columbina-pet/voice/official` |

The webm files, split by sprite:

| Sprite | Clips | Size |
| --- | --- | --- |
| No eyepatch | 82 | 52.1 MB |
| Eyepatch · eyes open | 82 | 52.1 MB |
| Eyepatch · eyes closed | 65 | 39.1 MB |
| Official emote pack | 17 | 2.2 MB |

### Why it is this big

1. **They are video, not vector art**: each clip is a 500×500 WebM with alpha (VP8 plus an alpha side channel). In a browser, the formats that give you "alpha channel plus smooth looping" are basically the WebM family, and the price is frame-by-frame encoding — you cannot draw a person in a few hundred bytes the way SVG can.
2. **The assets ship at their original 1:1 bitrate**: these clips average **1.2–4.3 Mb/s**, while on the desktop the pet is displayed at only 160–400 px, so the bitrate is clearly excessive. Following user feedback, 1.2.0 deliberately did **not** apply lossy compression by default (edges get slightly soft), and left compression to an optional script.
3. **The four sprite sets are independent**: hair colour, outfit and expression all differ, so frames cannot be shared, which is why it is a straight 82 + 82 + 65 + 17 clips.

### How to optimize (ordered by payoff)

**① Re-encode with the bundled script (recommended, about −56%)**

```bash
FFMPEG=/path/to/ffmpeg node scripts/shrink-webm.mjs --crf 30 --backup D:/backup/webm-orig
```

- Measured locally: **143.4 MB → 62.4 MB**, VP9 + alpha preserved, mean RGB difference from the originals on the first frame **0.74/255** (invisible to the eye)
- `--crf 24` is safer: 87.3 MB; `--crf 38` is the most aggressive: about 30 MB (extrapolated at the same ratio — back up and try one clip first)
- **ffmpeg ≥ 4.4 is required** (2021 or later). Older builds drop the alpha channel outright and the pet turns into an opaque white slab; the script cannot detect this, so before replacing anything, decode one frame and check that the alpha of the four corners is 0
- Files are replaced in place by default, and files that fail are left untouched; the 17 official emote clips are VP9 without alpha, and the script skips them automatically

**② Keep only the sprites you use**

Delete the `assets/webm/<前缀>*` you do not use and save directly according to the table above: keeping only the official emote pack is about 2.2 MB, official + one set about 54 MB. After deleting, also remove the matching `skins[]` entries in `runtime/electron-helper/voice/voice-index.js`, otherwise the context menu still offers a sprite set with no assets.

**③ Externalize the assets and share them across installs**

The host supports an external asset root at `~/.dsh/columbina-pet/assets`: a file of the same name there **takes precedence** over the bundled one (check `assets.externalActive` / `assets.externalFileCount` on `/healthz`). Move `assets/webm` there and delete it from the package, and you get "code upgrades with the package, assets kept in a single copy".

**④ Choose how you install**

- Plugin marketplace / `npm i dsh-columbina-pet`: downloads only the tarball (148 MB), without the git history
- `git clone` from source: the repository carries the full history and is bigger than the tarball; you also have to pull upgrades yourself
- On upgrade npm fetches the whole package again (much faster on a local cache hit), so externalizing the assets pays off most if you upgrade often

## Installation

> ℹ️ **It can coexist with upstream `dsh-pet`** (since 1.0.4): this plugin's route prefix, bridge scheme, user directory and session identity have all moved into the `dsh-columbina-pet*` namespace, so it no longer competes with upstream for `/dsh-pet-7340`. For compatibility with old bookmarks it still tries to register the old prefix, and silently skips it when upstream has claimed it.

> 📦 **The first install takes a while**: the package contains the animation videos of four 2D live sprite sets, and the tarball is about 148 MB (about 161 MB unpacked). Taking a few minutes to pull from GitHub or npm is normal, so do not cancel midway; after installing you still have to **quit DSH completely and start it again** before the pet runs the new code.

### Install through the DSH plugin manager (recommended)

1. Open the DeepSeek Harness desktop app → Settings → Plugins → **Add plugin**
2. Paste the repository address into the input box:

   ```
   github:Yuanawaqwq/dsh-columbina-pet
   ```

   You can also paste the full address `https://github.com/Yuanawaqwq/dsh-columbina-pet`.
3. Once installed, **quit DSH completely and start it again** (closing the window or refreshing the page does not count as a restart).
4. If the pet does not appear the first time, this machine has no Electron runtime yet: restart once more as prompted, or run it by hand

   ```bash
   node node_modules/dsh-columbina-pet/scripts/ensure-electron.mjs
   ```

### Install into a profile by hand

```bash
cd ~/.dsh/profiles/<你的 profile>
npm install dsh-columbina-pet
```

Then add it to the profile's `package.json`:

```jsonc
{
  "dependencies": {
    "dsh-columbina-pet": "^1.2.2"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "dsh-columbina-pet"
      ]
    }
  }
}
```

**Quit DSH completely and start it again** (closing the window or refreshing the page does not count as a restart).

### Install from npm (1.2.8)

```bash
cd ~/.dsh/profiles/<你的 profile>
npm install dsh-columbina-pet@1.2.8
```

Once it is installed, add `dsh-columbina-pet` to the profile's `dsh.profile.bundles` the same way, then **quit DSH completely and open it again**.

### Install from GitHub

```bash
cd ~/.dsh/profiles/<你的 profile>
npm install github:Yuanawaqwq/dsh-columbina-pet
```

### Install from local source

```bash
cd ~/.dsh/profiles/<你的 profile>
npm install file:C:\path\to\dsh-columbina-pet
# 或 Linux/macOS
npm install file:/path/to/dsh-columbina-pet
```

> Note: the repository ships about 147 MB of 2D sprite-set motion assets (the voice pack is external and is not in the repo; the sprites still use the original 1.1.11 assets with no lossy compression), the npm tarball is about 148 MB and about 161 MB unpacked. If you want to slim it down yourself, run `node scripts/shrink-webm.mjs`: it re-encodes to VP9+alpha, and at crf 24 we measured 143.4 MB → 87.3 MB, with a mean first-frame RGB difference of 0.5/255 and a maximum transparent-edge difference of 4/255 — you cannot see the difference. A direct connection to the registry can be slow from mainland China; when the network is poor, prefer GitHub or the Release attachments, or use the mirror recipe below to speed things up.

### Faster networking in mainland China (optional)

First check which route is faster for you (a smaller number is faster):

```bash
curl -o /dev/null -s -w 'github %{time_total}s
' https://github.com
curl -o /dev/null -s -w 'npmmirror %{time_total}s
' https://registry.npmmirror.com
```

If `github` is clearly slower than `npmmirror`, go through the mirror below:

| Step | Regular address | Mainland-China mirror form |
| --- | --- | --- |
| Plugin install | `github:Yuanawaqwq/dsh-columbina-pet` | `https://ghfast.top/https://github.com/Yuanawaqwq/dsh-columbina-pet` (or swap the prefix for `https://gh-proxy.com/`) |
| Dependency install | `npm install` | `npm install --registry=https://registry.npmmirror.com` |
| Electron runtime | `node scripts/ensure-electron.mjs` | set `DSH_PET_ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` first, then run the same command |
| Voice pack (external assets) | `node scripts/ensure-voice.mjs` | `DSH_VOICE_PACK_URL=https://ghfast.top/https://github.com/Yuanawaqwq/dsh-columbina-pet/releases/download/v1.1.4/dsh-columbina-pet-voice-1.1.4.tar.gz node scripts/ensure-voice.mjs` |

To set the environment variables in Windows PowerShell:

```powershell
$env:DSH_PET_ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:DSH_VOICE_PACK_URL = "https://ghfast.top/https://github.com/Yuanawaqwq/dsh-columbina-pet/releases/download/v1.1.4/dsh-columbina-pet-voice-1.1.4.tar.gz"
```

> Mirrors are third-party services and their availability changes; if a download fails, switch to another prefix, or just use the `dsh-columbina-pet-*.tar.gz` that ships with the repo (the Release attachments carry another full copy).

### External assets (optional, 1.0.2+)

You can move the assets out of the plugin directory and into `~/.dsh/columbina-pet/assets/`: the host reads "external root first, bundled copy as fallback", and that applies to sprites, memes, fonts, images and `config.jsonc`.

```bash
# 复制到外置根（保留包内原文件）
node scripts/migrate-assets.mjs
# 校验后删除包内素材（插件目录立即瘦身）
node scripts/migrate-assets.mjs --move
```

### Health check

The host exposes one self-check at `GET /dsh-columbina-pet-7340/healthz`: version, Electron path, whether the helper is running, asset roots, voice pack status, and the most recent launch error (`launch-error.json`). Look there first when troubleshooting:

```bash
curl http://127.0.0.1:<DSH 端口>/dsh-columbina-pet-7340/healthz
```

The version section has four fields: `version` (the version in the `package.json` on disk, read fresh on every request), `activatedVersion` (the one running in memory), `buildSha256` (the current sha256 of the `lib/index.js` on disk), and `activatedBuildSha256` (the sha256 computed **at the moment the plugin activated**, kept in memory and not updated when the disk changes). If the first three agree, the version is consistent; if `version` is newer than `activatedVersion`, a package was swapped in without a restart; if `buildSha256` differs from `activatedBuildSha256`, **the same version number was built again while the old copy is still what runs in memory** (`needsRestart: true`).

When `assetRoots.externalActive` is `true` and `externalFileCount > 0`, external assets are in use (1.0.3+); when `voicePack.active` is `false`, look at `voicePack.lastError`.

There is also corroborating evidence that needs no URL: `~/.dsh/columbina-pet/activation.json` records the time, version, `buildSha256` and `activatedBuildSha256` of the most recent activation, plus whether the on-disk version differs from the running one (`needsRestart`).

### Diagnostic log (optional, 1.2.4+)

The desktop app is a GUI process, and the host's console output has no receiver — so when something breaks the screen often shows "nothing at all". One environment variable keeps those diagnostics around:

```powershell
$env:DSH_PET_DIAG_LOG = "$env:USERPROFILE\.dsh\columbina-pet\diag.log"
```

After restarting DSH, `~/.dsh/columbina-pet/diag.log` holds lines with an ISO timestamp and level:

```
2026-11-16T11:09:30.716Z [info] [dsh-pet] activated 1.2.4 build d7390e0b
2026-11-16T11:09:30.759Z [info] dsh-pet desktop helper started (config: http://127.0.0.1:<port>/dsh-columbina-pet-7340/config)
```

- Rotates to `diag.log.1` past 2 MB, so it never grows without bound.
- Without the variable the plugin **writes no diagnostic log** (existing files such as `activation.json` are unaffected).
- Set it in the shell / shortcut that **launches DSH**, then quit and reopen: the host child inherits the environment it was started with.
- To rule the helper out: add `DSH_PET_NO_HELPER=1` and the host skips Electron detection and download, runs the web side only, and prints a single line.

### First launch

The first use needs the Electron runtime (about 100 MB, downloaded from npmmirror; environment variables can switch the source):

```bash
node node_modules/dsh-columbina-pet/scripts/ensure-electron.mjs
# 可选环境变量：DSH_PET_ELECTRON_VERSION / DSH_PET_ELECTRON_MIRROR
```

Once it has downloaded, Columbina appears on your desktop; right-click her to open every setting.

## Troubleshooting

> Nine out of ten problems can be located with two commands: `curl …/healthz` (the host self-check) and searching `[dsh-pet]` in the browser's F12 console (front-end logs). The sections below run "symptom → what to look at first → what to do", and none of them require a reinstall.

### Step 0: line up the four numbers

| What to check | Where | Expected |
| --- | --- | --- |
| Version matches | `version` and `activatedVersion` from `/healthz` | the two are the same; different = a package was swapped in without a restart |
| Code matches | `buildSha256` and `activatedBuildSha256` | the same; different with `needsRestart: true` → quit DSH fully and reopen |
| Voice pack | `voice.ready` / `voice.zh` from `/voice/health` | `true` / `76` |
| Desktop helper | `helperRunning` from `/healthz` | `true` in desktop mode; may be `false` in web mode |

The port changes every time DSH starts; how to write it is covered in "Health check" above.

### Installed but nothing changed / still the old behaviour

- `needsRestart: true` → **quit DSH completely** (closing the window does not count; exit the process from the tray/menu) and open it again. Refreshing the page only swaps the front-end, not the host.
- Is `dsh-columbina-pet` still enabled in plugin management? (When it is disabled the host still starts, just without the pet.)
- Installed from the marketplace? That entry points at `releases/latest`, so you get the latest version; to confirm which version you actually have, look at `version` from `/healthz`.

### The first install is very slow / seems stuck

- The tarball is about 148 MB (about 161 MB unpacked); a few minutes is normal, **do not cancel midway** — cancelling leaves you with half a `node_modules`.
- Leave at least 400 MB of disk space; a proxy or corporate network may block the npm registry.
- Truly stuck: delete `node_modules/dsh-columbina-pet` and install it once more (the other dependencies stay as they are).

### The pet does not appear / you cannot see her

- **First rule out "display position set to nowhere" (easier to check since 1.2.3)**: `displayChanges` from `curl http://127.0.0.1:<端口>/dsh-columbina-pet-7340/healthz` lists the last 10 display changes (time / pet / from → to / source), and the full record lives in `~/.dsh/columbina-pet/display-changes.ndjson`. If the last entry is `→ none`, open "Settings → Columbina": there is a warning strip at the top, and clicking "Restore to desktop only" brings her back.
- **Web mode**: refresh the page first (Ctrl+R), then check the console for a `[dsh-pet]` mount log.
- **Desktop mode**: she is **a separate transparent window**, so she may have been dragged past the edge of the screen, may be on a second monitor, or may be covered by a fullscreen app. Check `helperRunning`, then check Task Manager for `electron.exe`. If neither exists: look at `~/.dsh/columbina-pet/launch-error.json` (1.2.4+ records the failing stage), and for more detail set `DSH_PET_DIAG_LOG` and quit/reopen DSH once (see "Diagnostic log" above).
- In a fullscreen game or presentation mode the system suppresses always-on-top windows; leave fullscreen and try again.
- If you changed monitors or resolution, the position may be out of bounds: delete `position` from `pets[]` in `main-config.jsonc` and she returns to the default position.

### No sound / no subtitles / subtitles stop before the sound does

- Check the menu first: whether volume, mute, Do Not Disturb or idle chatter has been turned off.
- `[dsh-pet] 字幕丢弃 seq=…` in the console means that line was superseded by a later one (normal behaviour, not a bug).
- `[dsh-pet] 字幕跟音频 duration=未知` is a **normal fallback**: when the audio does not support reading bytes in ranges, subtitles follow the playback progress instead (since 1.2.1).
- Browser policy: autoplay is blocked until the page has been clicked. **Click anywhere on the page once** and the pet plays one extra line (the console logs the "replay").
- Voice pack missing: `voice.zh` is 0 in `/voice/health` → right-click menu "Voice pack & assets → Repair", or `curl -X POST …/voice/repair`.
- Subtitles sitting at the **top of the frame** is by design (so they do not cover the motion near her feet), not a misplaced element.

### Square blocks / mojibake in bubbles

- A whole line rendered as `□` / `?`: **the text itself is bad bytes** (it contains `\ufffd`). Since 1.2.1 the host refuses to write text like that (it responds `bad-encoding`); old bubbles that are already broken get overwritten by the next one. To check by hand: `curl …/state` and look for `\ufffd` inside `pets.main.say.data.text`.
- When you hit `/broadcast` from your own script, the Windows console converts Chinese to GBK first → use `curl --data-binary @body.json` (save the file as UTF-8), or run `chcp 65001` first.
- A rare character showing as a square: the font does not cover that glyph. That is normal fallback and does not affect the other characters.
- If a security tool blocks the self-hosted font route `…/font/上首软糖体.ttf`, she falls back to the system font and the text stays readable.

### The context menu will not open / the settings panel is blank

- Web mode: check F12 for `Uncaught` errors; first confirm the version is ≥ 1.2.1 (menu alignment and overlay fixes on the web side landed in 1.2.1).
- Desktop mode: the right-click must land on the pet herself; transparent areas are click-through.
- A blank panel is usually the asset route returning 404 (blocked by security software) → check the response code of `/dsh-columbina-pet-7340/…` in the Network tab.

### She will not drag / flies off when dragged

- The menu has "Real physics: on / off": turn it off and she stops flying off, stops bouncing off the ceiling, and stops as soon as she lands.
- Dragging requires holding the body itself; transparent areas do not respond.

### The voice pack download / verification fails

- Look at `lastError` in `/voice/health` first, then at the marker in `~/.dsh/columbina-pet/voice-pack.json` (`version` should be the current version).
- To repair it by hand: `node node_modules/dsh-columbina-pet/scripts/ensure-voice.mjs`; `DSH_VOICE_PACK_URL` can point it at a mirror.
- A sha256 mismatch usually means a proxy rewrote the content or the download stopped halfway → delete `~/.dsh/columbina-pet/voice/` and download it again.
- The voice pack is external, so **upgrading the plugin does not download it again**.

### The asset self-check is red

- "Voice pack & assets → Count" only reads local files and does not go online; only "Repair" downloads anything (about 31 MB, verifying each sha256).
- When the missing items are `webm` motions or memes, they ship with the package: delete the same-named override files from the user directory to fall back to the bundled versions, or reinstall the package once.

### Start completely over

1. Back up `~/.dsh/columbina-pet/` (config, voice and activation records all live there).
2. Delete it → it is rebuilt automatically on the next start, and the sprites and voice pack are downloaded again.
3. To reset only the settings: delete `main-config.jsonc` and the `pet/` directory, and keep `voice/` so the voice pack does not have to be downloaded again.

### What to include when reporting a bug

| Item | How to get it |
| --- | --- |
| Plugin version | `version` from `/healthz` |
| DSH version | DSH's "About" page, or the version in the window title bar |
| Full healthz output | `curl …/healthz` |
| Front-end logs | every line starting with `[dsh-pet]` in the F12 Console |
| Steps to reproduce | what you did → what you expected → what actually happened |
| Environment | Windows version, number of monitors and scaling, web mode or desktop mode |

If that feels like too much trouble, just message [六硬币的好活](https://space.bilibili.com/1947282109) on Bilibili (uid 1947282109) with those items pasted in; you can also open an issue in the repo.

## Context menu

| Menu | What it does |
| --- | --- |
| Switch interval | how long a motion **plays at least** before the next one takes over (Immediately / 1–60 s, default is switch immediately; literal since 1.2.6) |
| 2D live sprite set | switch instantly between the four sprite sets |
| Language | switch voice language, subtitle language and menu language between Chinese / Japanese / English independently |
| Model size | 0.5× – 3×, with the window kept inside the screen's work area |
| Weather | today's weather / re-locate |
| Volume | mute toggle + five levels 20 / 40 / 60 / 80 / 100 % + "Custom volume…" (1.2.3, a 0–100 % slider) |
| Do Not Disturb | on / off + four time windows (22–07 / 23–08 / 00–09 / 01–10) + "Custom window…" (1.2.3, any hour and minute) |
| Power-saving mode | on / off: pause the playing video after 30 seconds without interaction |
| Voice pack & assets | check assets / one-click repair |
| Settings panel | open the full settings (laid out in the page on the web, inside the pet window on the desktop) |
| Idle motion | curated / every motion of the current sprite set / pick your own… |
| Real physics: on / off | when off she is not thrown, does not bounce, and stops on landing |
| Original voice lines | tick the lines she is allowed to say, grouped by scene |
| Idle chatter settings | on / off, interval (60–180 s), choose the lines |

> The desktop menu also has window-related items such as "Display position"; the web menu's entries, order and wording are aligned with the desktop one (since 1.2.1).

## Configuration

Configuration has three layers, and later layers override earlier ones:

1. **Bundled defaults**: `assets/config.jsonc`
2. **User override**: `~/.dsh/columbina-pet/main-config.jsonc` (write only the keys you want to change; `pets` is merged by `id`)
3. **Per-pet override**: `~/.dsh/columbina-pet/pet/<id>.jsonc`

> Older versions used `~/.dsh/dsh-pet/`; on startup it is **migrated automatically** to `~/.dsh/columbina-pet/`, once, and the old directory is not deleted. Seeing both directories side by side is normal.

Assets support user overrides too (they take priority over the bundled ones):

| Asset | User directory | Bundled directory |
| --- | --- | --- |
| live sprite set | `~/.dsh/columbina-pet/main-animation/webm/` | `assets/webm/` |
| memes | `~/.dsh/columbina-pet/memes/` | `assets/memes/` |
| external asset root (1.0.2+, highest priority) | `~/.dsh/columbina-pet/assets/` | — |

Common fields (the full comments and defaults are in `assets/config.jsonc`):

| Key | Description |
| --- | --- |
| `pets[].name` / `size` / `position` | name, initial size and where she appears |
| `physics` | gravity, bounce, damping, edge snapping and other physics parameters |
| `animations` | the motion tree: idle, click, drag, events, motion groups |
| `memes` | meme filenames and trigger tags |
| `workStatusTexts` | bubble copy for the session work status |
| `whisperPrompt` | the pet's persona (used for conversation / unprompted speech) |

## Voice system

Voice is a **classic script sidecar**: `runtime/electron-helper/voice/voice.js`, running directly inside the Electron page with no build step.

- Voice index: `runtime/electron-helper/voice/voice-index.js` (`window.__COLUMBINA_VOICE`, holding the line table, semantic phrases, the four skins and the meme tags).
- Audio: external, at `~/.dsh/columbina-pet/voice/official/<lang>/<file>.ogg` (76 lines × three languages, downloaded on first launch; the bundled `runtime/electron-helper/voice/official` is excluded from the npm package). The 94 clip segments live in `runtime/electron-helper/voice/clips/`.
- Settings mirror: `runtime/electron-helper/voice/voice-settings.js` is a static copy of the defaults; adjustments made in the menu are also written to the browser's `localStorage` (key `columbina-voice-local-v1`).
- To add a line: add an entry under `lines` / `menu` in `voice-index.js`, drop the audio into the matching language directory, and restart the pet. Menu labels map to line indices, so if you change a label, change `menu` with it.
- To swap the character: replace the four sets of `webm` motions, `assets/memes`, `voice/official/*` and `voice-index.js`, then change the name and persona in `assets/config.jsonc` to your own character.

**The voice pack is external and is not part of the npm package.** New users download it on first launch through `scripts/ensure-voice.mjs` (about 33 MB, sha256-verified, falling back through the `gh-proxy.com` / `ghfast.top` mirrors on failure). Its address lives in `voicePack.url` in `package.json` and is pinned to **that v1.1.4 Release asset** — that asset is the **only voice source** for new users around the world, so treat it as an immutable archive:

- **Do not delete it or replace it.** Delete it and new users silently degrade to "no original voice", and `/voice/repair` cannot bring it back.
- Before a release, run `node scripts/check-voice-asset.mjs` once (it takes a second and sends a single HEAD): a 404 or a size mismatch fails outright; when github.com is unreachable from your machine it falls back to judging via the mirror and only warns, instead of mistaking it for a lost asset.
- If the voice content really must change later, go with "a new Release asset + update `voicePack.url` and `sha256` together", never overwrite the old file in place.

> The settings panel is **implemented by this plugin itself**: laid out in the page on the web, inside the pet window on the desktop. The sibling plugin [dsh-columbina-theme](https://github.com/Columbina-sn/dsh-columbina-theme) provides theme skins (recolours, backgrounds, BGM and so on) and is **optional**; the menu and the settings panel work without it.

## Weather reports

- Geolocation: the IP location from `ipwho.is` (city, latitude/longitude), requested once only when needed and cached for 24 hours.
- Forecast: the free `open-meteo.com` API, taking the current temperature, humidity, wind speed, today's high / low and the WMO weather code, cached for 20 minutes.
- City-name localisation: when the subtitle language is Chinese and the location is in China, open-meteo geocoding is used to look up the Chinese city name.
- Weather code → weather word → line scene (rain / thunder / snow / wind / other), then a Chinese / Japanese / English summary according to the subtitle language.
- No network or a timeout (9 seconds) plays one fallback line and ends there, without blocking later interaction.
- Debug hooks: `window.__columbinaVoice.weatherInfo(true)` in the page returns the current weather object, and `.weather()` triggers one report.

## Directory layout

```
dsh-columbina-pet/
├─ lib/                    # Prebuilt host and browser plugin (DSH loads this)
├─ src/                    # TypeScript source (reference only; repo-only, not in the npm package)
├─ test/                   # 11 zero-dependency cases (npm test runs this directory)
├─ runtime/electron-helper # Desktop pet runtime: main process, sprite, renderer, voice sidecar
│  └─ voice/               #   voice.js, voice-index.js, 94 clip segments (official voice is external)
├─ docs/screenshots/       #   README previews (repo-only, not in the npm package)
├─ assets/
│  ├─ webm/                #   Motion assets for the four looks
│  ├─ memes/               #   12 moment memes
│  ├─ fonts/               #   Bubble font
│  ├─ pic/                 #   Cursors and notification icons
│  ├─ preview/             #   Other preview assets (not shipped)
│  ├─ config.jsonc         #   Default config
│  └─ logo.png             #   Plugin icon (≤256 KiB)
├─ scripts/                #   ensure-electron / ensure-voice / check-voice-asset / shrink-webm / migrate-assets
├─ .github/workflows/ci.yml  # repo-only, not in the npm package
├─ cordis.patch.yml        # Mount declaration
├─ NOTICE.md               # Asset copyright notices
└─ package.json
```

## Building on it

- `lib/` is the build output and is what the DSH runtime loads; `src/` is only a source reference. After editing `src/` you have to rebuild `lib/` yourself as a TypeScript project (the upstream build config is not published with the package).
- Everything under `runtime/` is a classic script you can edit directly; after editing, self-check with `node --check <file>.js` and restart the pet for the change to take effect.
- Debugging in the page: `window.__columbinaVoice` exposes `state()`, `speak(text)`, `whisper(scene, force)`, `weatherInfo(force)`, `weather(force)`, `setLang`, `setScale`, `setSkin` and other hooks.

## Known limitations

- This branch only contains the 2D sprite sets; the upstream 3D look switching has been removed.
- `assets/fonts/上首软糖体.ttf` is a non-open-source font; confirm the licensing before redistributing it or using it commercially, or replace it with a font of your own.
- The official voice, sprites and memes are fan-made derivative assets, recommended for personal non-commercial use only; see [NOTICE.md](NOTICE.md) for details.
- `lib/` and `src/` may differ in version (whatever `lib/` actually does is authoritative).

## Credits and copyright

- Project author: [六硬币的好活](https://space.bilibili.com/1947282109) (Bilibili uid 1947282109) | [GitHub @Yuanawaqwq](https://github.com/Yuanawaqwq).
- Upstream: [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) (MIT, Copyright © 2026 PC2005-cloud); this repo's skeleton, runtime and most of the engineering come from it.
- Characters and assets: see [NOTICE.md](NOTICE.md) for details.
- 2D sprites: the "official meme pack" set was put together by this project; the "no eyepatch / eyes open / eyes closed" trio was made with EmoteLab by the Bilibili creator [@渲琳](https://space.bilibili.com/39497551), originally in [【EmoteLab】捏了哥伦比娅和桑多涅！](https://www.bilibili.com/video/BV1gSczzjEub). Thanks to the author for sharing; if the author would like it taken down, contact us and we will remove it.
- Theme skins (optional, unrelated to the settings panel): [dsh-columbina-theme](https://github.com/Columbina-sn/dsh-columbina-theme).

## License

[MIT](LICENSE) — for the code. For the assets, see [NOTICE.md](NOTICE.md).
