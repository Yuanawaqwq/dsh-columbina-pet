<div align="center">

<img src="assets/logo.png" width="112" alt="dsh-columbina-pet" />

# dsh-columbina-pet

**Columbina (Genshin Impact) 2D live desktop pet · DeepSeek Harness plugin**

Four sprite sets · 77 official voice lines in three languages · Weather reports · Real physics · Meme moments

<p><a href="README.md">中文</a> | <strong>English</strong> | <a href="README.ja.md">日本語</a></p>

[![License: MIT](https://img.shields.io/badge/License-MIT-a98cc9.svg)](LICENSE)
![DSH](https://img.shields.io/badge/DSH-0.2.x%20%7C%200.3.0--rc.5%20%7C%200.4.0--rc.2-a98cc9.svg)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-a98cc9.svg)

<br />

**Author**: [六硬币的好活](https://space.bilibili.com/1947282109) · Bilibili uid **1947282109** ｜ [GitHub @Yuanawaqwq](https://github.com/Yuanawaqwq)

</div>

---

## What this is

Columbina — "Damselette", Third Seat of the Fatui Harbingers in Genshin Impact — living on your DeepSeek Harness desktop: she floats above every other window, swings with real physics when you drag her, speaks softly according to the time of day and the scene, recites her official voice lines in her own voice, and reports today's weather.

This repository is the **2D-only fork** of [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) (MIT): it keeps and deepens the 2D live sprites, voice lines, menus and physics, **removes the upstream 3D sprite switching, which was never finished**, and adds weather reports along with the docs, placeholders and copyright notes an open-source release needs.

> 中文简介：一款跑在 DeepSeek Harness 上的《原神》哥伦比娅 2D live 桌宠——四套形象、77 句中 / 日 / 英官方原声台词并配同步字幕、天气播报与真实物理。上游的 3D 模式已被特意移除。素材授权见 [NOTICE.md](NOTICE.md)。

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

| Usage center | Voice pack & assets |
| :-: | :-: |
| ![Usage center](docs/screenshots/05-usage.png) | ![Voice pack & assets](docs/screenshots/06-voice-pack.png) |

## Release notes

> Version-by-version details live in [CHANGELOG.md](./CHANGELOG.md); downloadable packages are on [Releases](https://github.com/Yuanawaqwq/dsh-columbina-pet/releases). Recent releases get a section here explaining **what changed and whether you need to touch your settings**.

### 1.3.3

Adds support for DeepSeek Harness **0.4.0-rc.1 and 0.4.0-rc.2**. Quit DSH completely, reopen it and refresh any open web pages. Your preferences and voice pack carry over.

- Small pointer movements accumulate while dragging. Pets bounce once per continuous contact and can bounce again after separating.
- Desktop pets share a cursor sample and check their own bounds. Web pets share an in-flight voice index request. AI whispers stay silent.
- Each desktop page loads the voice defaults once. On failure, it retries up to twice while visible.

### 1.3.2

Adds support for DeepSeek Harness **0.3.0-rc.5**. Quit and reopen DSH after updating, then refresh any open web pages. Your settings and voice library carry over.

- Moving the desktop volume slider now unmutes audio. Toggling scheduled playback, mute or Do Not Disturb preserves focus and scroll position. The browser stores web volume and mute settings. DSH stores scheduled playback preferences.
- Fixed a 503 error when adding a usage record after trailing blank lines. Reduced polling while hidden, repeated parsing of long ledgers and voice file scans at startup.

### 1.3.1

Compatible with DeepSeek Harness **0.2.0-rc.1–rc.2, 0.2.1-rc.1–rc.5, 0.2.2-rc.1–rc.5 and 0.3.0-rc.1–rc.4**. This update adds support for 0.3.0 RC3 and RC4. Requires Node.js 22.12.0 or later. Fully quit and reopen DSH and refresh any open web pages. Your preferences, selected lines and complete voice packs carry over.

- **AI whispers are silent**, whether scheduled or requested manually, with or without an image. If scheduling was enabled before the update, model calls may resume and consume quota. Turn off AI whispers in Settings → Pet Config to stop scheduled generation.
- **Desktop chat replies use matching clips.** Exact lines take priority. The pet distinguishes questions, negation and who is speaking. A mention of the moon no longer triggers “my story”. Redrawing a bubble no longer replays the reply. Hiding the window prevents new clips from starting, and restoring it skips old replies.
- **Tray, bridge and stickers.** Fixes lingering tray icons and long waits after failed bridge callbacks. Sticker time uses the active sprite set and previews the first frame. The desktop playback log shows recent sources without saving message text.

### 1.3.0

This release brings together several rounds of maintenance and new features: a new Usage center, a refreshed settings panel with shared light and dark themes, support for DSH 0.3.0-rc.2, and fixes for configuration saving and compatibility. Fully quit and reopen DSH after upgrading. Your settings, preferences and voice library are kept; there is no need to download the voice pack again.

- **Usage center** (right-click → Usage center): on desktop and web, see tokens, calls, active sessions and cache hit rate for today, the last 7 days, this month or all time, and explore activity by day or hour. The ledger groups by session and turn by default, expands to individual requests, and filters by model or source. Local live recording is off by default and starts only when you turn it on; you can also choose “Collect local history” to see sessions already in the current DSH profile without changing any chat.
- **Prices and balance**: enter manual CNY prices per million tokens, or use the built-in peak/off-peak reference rates for DeepSeek direct Flash and V4 Pro. Estimates are for reference only; your provider's bill is authoritative. “View balance” remains available, and the Usage center shows the sum of topped-up and granted balance by currency.
- **Settings panel and themes**: shortcuts at the top of Settings jump to Sound, Language, Look, Assets, Lines and Weather. Settings and Usage center share a light/dark theme, remembered separately on desktop and web, and both panels can be dragged by their title bar.
- **Motion and playback**: the switch interval now starts when the current clip starts playing, and the clip finishes before the next one loads; fixed an old clip's ending stealing a slow or replaced load, and work-state interrupts.
- **DSH 0.3.0-rc.2**: compatibility declarations, peer ranges and environment tables updated. Fixed anonymous health checks and broadcast endpoints that could return 401 on RC2, while keeping cross-site write protection.
- **Safer configuration and installs**: `//` and `/* */` inside user text are no longer treated as comments; saving settings for two pets at once no longer loses an update; an unreadable config needs confirmation before it is overwritten; menu replacements wake pending long-polls; a custom voice source no longer falls back to a public mirror or leaks its private URL into logs.
- **Verification**: 33 test files and 1,615 assertions; Node 22.12.0 / 24.12.0, a real DSH 0.3.0-rc.2 host integration, desktop playback and subtitles, language switching, missing-track repair and web regressions all pass. The external voice pack remains the 231-track v1.2.11 archive with the same checksum.

### 1.2.11

- “About Sandrone: Clockwork Nature III” brings the total to 77 lines in Chinese, Japanese and English. Search or preview it after Part II on desktop and web. Existing IDs and selections stay the same.
- Fully quit and restart DSH. If any tracks are missing, the installer downloads the 26.6 MB archive once and fills in only missing or empty files. Complete libraries skip the download.
- Asset checks list missing titles by language. Concurrent repairs share one installation, and you can retry after an interruption.

### 1.2.10

A small release that finishes the official voice-line search and the preference-saving edges, and makes the first click work even while an IME candidate window is open. Fully quit and reopen DSH after upgrading; your existing settings are kept.

- **Voice-line search and preview (desktop and web).** The "Character voice" section lets you search 76 official lines by title in the panel language or dialogue in the subtitle language. Preview a line without changing its automatic playback setting.
- **IME composition no longer empties the results.** While Microsoft Pinyin has `yan'zhao` in the field and the candidate window is still open, the desktop keeps the last confirmed results and preview buttons; filtering waits for the committed text. Committing a candidate while a preview is held still plays on the first release.
- **Web preference saves retry when the host is busy.** A 503 `busy` keeps the draft and re-offers "retry save"; an interrupted request or lost acknowledgement settles as "unconfirmed", and a retry with the original revision cannot duplicate the write.
- **Revision advance and conflict wording.** When another window writes first, the stale button is withdrawn and the footer says the page draft is kept while the preference version is updated; a rejected save now asks for re-confirmation instead of blaming another window.
- **Queue failures and ownership.** An internal queue exception settles as unconfirmed; the manual retry returns only when the draft still belongs to this call and still meets the original retry conditions. A cross-store regression covers a late old-store exception not attaching to the new store's button.
- **Verification.** 29 test files and 1,586 assertions; desktop playback measured `zh/14.ogg` at 16.86 s with subtitles at 0.003 s / 7.419 s and `mediaErrors: 0`.

### 1.2.9

This maintenance release improves preference saving, weather reports, and desktop playback. Fully quit and reopen DSH after upgrading. Your existing settings are kept.

- **Preferences and drafts.** Hosts sharing a preference store on the same machine validate both the revision and the store identity before saving. Unsaved changes can be archived when the store changes, then restored and explicitly saved when returning to the original store.
- **Weather and subtitles.** Changing the location invalidates stale forecasts and subtitles. A manually requested desktop weather line waits for the current line to finish. Subtitles remain available if a recording fails and there is no matching clip.
- **Diagnostics.** The `diagLog` setting can change while DSH is running. Desktop playback failures, queueing, and watchdog timeouts are logged.
- **Desktop playback log.** Right-click the pet, choose “Volume → Custom volume…” and expand “Playback log” to see playback sources, reply numbers, clip or line IDs, and reasons for waits or skips. Times are relative to voice module startup. Each window keeps the last 48 events in memory. The log excludes chat text and is never saved or uploaded.
- **Minimizing or hiding a desktop window** stops new reply audio there. The current clip can finish. Missed replies stay silent after you restore the window. Automatic AI requests pause when no view of that pet remains visible. Manual playback and scheduled original voice lines keep their usual behavior.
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

> Release notes for 1.2.7 and earlier now live in [CHANGELOG.md](./CHANGELOG.md).

## Features

- **Four 2D live sprite sets**: `official` (official emote pack), `nochoker` (no eyepatch), `open` (eyepatch · eyes open) and `closed` (eyepatch · eyes closed). Switch them instantly under "2D live sprite" in the context menu; each set carries its own idle / click / drag / event animation tree (246 webm files in total).
- **Official voice lines in three languages**: 77 official Columbina lines in Chinese, Japanese and English, plus 94 short clips. The voice language and the subtitle language are configured separately; **wherever there is audio there is a subtitle**, and a long line swaps subtitles as it plays.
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

Right-click the pet to open the **Settings panel**. The shortcuts jump to Sound, Language, Look, Assets, Lines and Weather. Select the moon for dark mode or the sun for light mode. Settings and the Usage center share the same theme. The desktop and browser remember their choices separately.

### Sprites and animations (four 2D live sets)

- Entry: "2D live sprite" in the context menu.
- `official` official emote pack, `nochoker` no eyepatch, `open` eyepatch · eyes open, `closed` eyepatch · eyes closed; 246 webm clips across the four sets, each with its own idle / click / drag / event animation tree.
- Switching takes effect immediately and is remembered; the official set is 640×360 VP9, the other three are 500×500 VP8 + alpha.

### Voice and subtitles (official audio in three languages)

- Entry: "Language" in the context menu → set the **voice language / subtitle language / menu language** separately.
- There are 77 official lines and 94 short clips; a long line swaps subtitles as playback progresses, and **wherever there is audio there is a subtitle**.
- Under "Voice lines" you can tick which lines may play (select all / select none / one by one); the choice lands in `prefs.json`.
- **Entry shape (1.2.3)**: under Japanese or English each entry shows that language's official line title (`Chat: Singing` / `世間話・歌`) plus a body preview; titles follow the in-game text, and when the game gives a group one shared title, it is written as "title + index" (`Elemental Skill · 1` / `元素スキル・1`).

### AI whispers and recorded whispers

AI whispers display text and an optional image in a silent bubble. Desktop chat replies can still play a matching clip. If no clip fits, the reply stays silent. Recorded whispers, manual voice playback and weather reports keep their own sound settings.

In DSH Settings → Pet Config, select a pet, check “AI whispers” and save. “A quiet moment · sticker time” picks an animation and caption from the current sprite set, independently of idle preferences. The bubble shows the first frame of that clip. This action makes no model request.

Recorded whispers play locally without calling a model. Each pet’s `whisperEnabled` setting controls scheduled AI messages. It defaults to off. When enabled, these messages can consume model quota. The timer starts when at least one web page or desktop window reports that the pet is visible. The first message after showing or resuming the pet waits a full `eventsRefreshSec.whisper` interval (240 seconds by default). Hiding all views pauses the timer. Missed messages are skipped, as are intervals when the same pet still has an automatic request in progress. Refresh pages left open during an update. Manual requests work independently of the timer.

- Entry: "Recorded whispers" in the context menu.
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

### Usage center

Right-click the pet and choose **Usage center**. Drag either panel by its title bar within the current display’s work area or the browser viewport. Click outside the Usage center to dismiss it.

- **Include history** counts calls in sessions visible to DSH even with recording off. It selects All. The read count shows scan progress. The scan skips inherited events in forks, merges duplicates with the live ledger and flags unreadable sessions. History stays in host memory until you select Hide history or restart the host.
- **DeepSeek balance** queries the signed-in DSH account on open and refresh. It shows top-ups plus bonuses by currency, or Unavailable if the query fails. Refresh also updates the ledger and rescans history if included. These actions make no model calls.
- **Start recording** tracks new calls in the current DSH profile’s ledger, shared between desktop and web. Recording is off by default.
- **Overview** covers today, the last seven days, this month or all dates. Active sessions counts DSH sessions with requests in the selected period. Select the card to see their turns. Activity shows local dates, active-day averages, the busiest day and streaks, or calls grouped by hour. Today's daily chart includes the previous six days for context. Select a day, hour, model or source to see details.
- **Ledger** groups matching requests by DSH session and turn, including tool steps, retries and model changes. Expand a turn for details or switch to Calls. Each page holds 15 rows. Sessions are numbered by recency within the results. Pet chat, whispers and calls with no turn appear separately. Including history can recover missing turn numbers and correct earlier zero counts when the same event provides a complete breakdown. These corrections apply only in the merged view.
- **Total tokens** include ordinary input, cache reads and writes, and output, counting cached input once. DSH reports ordinary input separately from cache. When the total is missing or zero, the ledger sums the complete breakdown. If the reported total confirms that input already includes cache, the ledger accounts for that overlap. A second figure excludes cache reads when all reports include a breakdown. API requests count observed model attempts including failures and retries. The cache hit rate divides cache reads by all input tokens (ordinary, read and write) across calls with breakdowns. A dash means no input was available.
- **Pricing** estimates CNY per million tokens. For recognized direct DeepSeek Flash and V4 Pro models, each request is priced at the recorded time using [peak and off-peak rates](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) before grouping. The offline table starts at 08:00 Beijing time on August 1, 2026 and includes the September 10 Flash price change and remaining 2026 holidays. Cache reads and writes use the cache hit rate. Estimates may differ from your bill.
- Manual rates override all time slots for that provider and model and reprice history. Zero means free. A missing price for a nonzero component or a missing breakdown leaves the request unpriced. Clear all fields to restore defaults.
- The ledger counts observed DSH assistant events, pet chat and whispers from activation onward. Retries count separately. Failed attempts use the model recorded at request time. Attempts without a confirmed model appear under Unknown model and remain unpriced. Calls without usage count toward calls only. If the breakdown still conflicts with a nonzero reported total, only that total counts. Deleted sessions and missing token reports cannot be reconstructed. The ledger cannot infer subscription quotas. Local voice playback makes no model call.
- Use **Settings** to pause or clear entries. Each profile stores up to 5,000 calls under `$DSH_HOME/columbina-pet/usage/`, retiring the oldest 250 at a time. Files contain counts, time, source, model, outcome, turn, hashed session ID, deduplication IDs and settings. The plugin stores no message text, keys or balances. Clearing entries preserves rates and chats.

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
| DSH | Release candidates accepted by the version check include 0.2.0-rc.1–rc.2, 0.2.1-rc.1–rc.5, 0.2.2-rc.1–rc.5, 0.3.0-rc.1–rc.5, 0.4.0-rc.1–rc.2 |
| Installations tested in this round | 0.3.0-rc.5 / 0.4.0-rc.1 / 0.4.0-rc.2 |
| Earlier releases | The existing 0.2.x range starts at 0.2.0-rc.1. DSH may accept additional alpha builds when matching prereleases. The row above lists the RCs tested in isolation. |
| Node.js | ≥ 22.12 for the plugin. The standalone DSH 0.4.0-rc.2 CLI requires Node.js ^24.22.3 or ≥ 26.13.1 |
| OS | Windows / macOS / Linux |
| Electron | 43.3.0 (downloaded automatically on first run, or manually `node scripts/ensure-electron.mjs`) |

## Development and testing

- DSH loads `lib/` directly. No compilation is required. The host entry point `lib/index.js` wires up the [host modules](lib/host/README.md) and routes. The web client runs `lib/client.js`. The desktop helper lives in `runtime/electron-helper/`.
- Edit shared logic in the listed sections of the desktop `shared-core.js`. Common menu, panel and voice titles live in the `pet/labels` section of `voice/voice.js`. Keep web overrides in `WEB_MENU_I18N`. Run `npm run sync:shared` and review the client diff. Use official translations for voice lines and preserve IDs and subtitle timing.
- `src/` is semi-synchronised TypeScript reference that drifts from `lib/` (the chatter overlay, the web-side real physics and the `data-dsh-pet-subtitle` host additions live only in `lib/`). **For real behaviour, read `lib/`** — see `src/README.md` (repo-only, not shipped in the npm package).
- Self-check commands:

  ```bash
  npm run check   # Check runtime syntax and shared sections without writing files
  npm test        # every case under test/: zero dependencies, built-ins only, no network
  ```

- Run `node test/run.mjs anim-dwell` to check motion switching. Replace `anim-dwell` with `weather`, `diag-helpers` or `prefs` for weather, diagnostics or preference contracts. For web saves, retries and late responses, also run `warmup-city`.
- **31 test files** cover usage and pricing, concurrent preferences, weather, playback lifecycles, media ranges, and the test runner. CI uses Node.js 22 and 24 in `.github/workflows/ci.yml`.
- Before a release, also run `node scripts/check-voice-asset.mjs`: the voice pack is an external asset, so confirm in advance that it is still online.

## Package size: why it is this big, and how to shrink it

In one sentence: **more than 90% of the size is the animation videos of the four 2D live sprite sets**, and the code adds up to about 1.4 MB. The voice pack (26.6 MB) has been external since 1.1.5 and is not in the package.

### Size breakdown (measured on 1.2.2)

| Component | Size | Notes |
| --- | --- | --- |
| `assets/webm` | **145.6 MB** | 246 clips of 500×500 video with an alpha channel: idle, click feedback, mishap scenes, balance notice, movement |
| `assets/fonts` | 3.9 MB | Shangshou Gummy font (used by subtitles and bubbles) |
| `assets/memes` | 1.4 MB | 12 "moment memes" (static images) |
| `assets/pic` + `logo.png` | 0.5 MB | Preview images and the plugin icon |
| `lib` + `runtime` | about 1.4 MB | Host and renderer code (`lib` 968 KB, `runtime` about 0.5 MB once the clip audio is excluded) |
| Voice pack | **0 (external)** | 77 lines × Chinese/Japanese/English audio, about 26.6 MB to download and about 27.1 MB on disk, fetched in the background on first launch into `~/.dsh/columbina-pet/voice/official` |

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

- Plugin marketplace / `npm i dsh-columbina-pet`: downloads only the tarball (149 MB), without the git history
- `git clone` from source: the repository carries the full history and is bigger than the tarball; you also have to pull upgrades yourself
- On upgrade npm fetches the whole package again (much faster on a local cache hit), so externalizing the assets pays off most if you upgrade often

## Installation

> ℹ️ **It can coexist with upstream `dsh-pet`** (since 1.0.4): this plugin's route prefix, bridge scheme, user directory and session identity have all moved into the `dsh-columbina-pet*` namespace, so it no longer competes with upstream for `/dsh-pet-7340`. For compatibility with old bookmarks it still tries to register the old prefix, and silently skips it when upstream has claimed it.

> 📦 **The first install takes a while**: the package contains the animation videos of four 2D live sprite sets, and the tarball is about 149 MB (about 163 MB unpacked). Taking a few minutes to pull from GitHub or npm is normal, so do not cancel midway; after installing you still have to **quit DSH completely and start it again** before the pet runs the new code.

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
    "dsh-columbina-pet": "^1.3.3"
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

### Install from npm

```bash
cd ~/.dsh/profiles/<你的 profile>
npm install dsh-columbina-pet@1.3.3
```

> On DSH 0.3.0-rc.5, 0.4.0-rc.1, and 0.4.0-rc.2, pnpm may flag peer dependencies supplied by the host and web runtime. Check the installation exit code. After a full restart, verify the expected `activatedVersion` and confirm that `hostModulesSha256` matches `activatedHostModulesSha256`. If the plugin fails to load, check the specific error.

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

> Note: the repository ships about 147 MB of 2D sprite-set motion assets (the voice pack is external and is not in the repo; the sprites still use the original 1.1.11 assets with no lossy compression), the npm tarball is about 149 MB and about 163 MB unpacked. If you want to slim it down yourself, run `node scripts/shrink-webm.mjs`: it re-encodes to VP9+alpha, and at crf 24 we measured 143.4 MB → 87.3 MB, with a mean first-frame RGB difference of 0.5/255 and a maximum transparent-edge difference of 4/255 — you cannot see the difference. A direct connection to the registry can be slow from mainland China; when the network is poor, prefer GitHub or the Release attachments, or use the mirror recipe below to speed things up.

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
| Voice pack (external assets) | `node scripts/ensure-voice.mjs` | `DSH_VOICE_PACK_URL=https://ghfast.top/https://github.com/Yuanawaqwq/dsh-columbina-pet/releases/download/v1.2.11/dsh-columbina-pet-voice-1.2.11.tar.gz node scripts/ensure-voice.mjs` |

To set the environment variables in Windows PowerShell:

```powershell
$env:DSH_PET_ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:DSH_VOICE_PACK_URL = "https://ghfast.top/https://github.com/Yuanawaqwq/dsh-columbina-pet/releases/download/v1.2.11/dsh-columbina-pet-voice-1.2.11.tar.gz"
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

Compare `version` with `activatedVersion` for package changes. The pair `buildSha256` and `activatedBuildSha256` covers the host entry point. Compare `hostModulesSha256` with `activatedHostModulesSha256` to include the host modules. Replacing a single module can set `needsRestart` even when the entry point stays unchanged. The web client has a separate `clientBuildSha`.

When `assetRoots.externalActive` is `true` and `externalFileCount > 0`, external assets are in use (1.0.3+); when `voicePack.active` is `false`, look at `voicePack.lastError`.

`~/.dsh/columbina-pet/activation.json` captures the time, versions and hashes at the last activation. Check `/healthz` for subsequent changes on disk.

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
| Host code | `hostModulesSha256` and `activatedHostModulesSha256` | Values match. If `needsRestart` is true, quit DSH completely and reopen it. |
| Voice pack | `voice.ready` and `voice.languages` from `/voice/health` | `ready` is `true`, and `present` equals `expected` for Chinese, Japanese and English (currently 77 each) |
| Desktop helper | `helperRunning` from `/healthz` | `true` in desktop mode; may be `false` in web mode |

The port changes every time DSH starts; how to write it is covered in "Health check" above.

### Installed but nothing changed / still the old behaviour

- `needsRestart: true` → **quit DSH completely** (closing the window does not count; exit the process from the tray/menu) and open it again. Refreshing the page only swaps the front-end, not the host.
- Is `dsh-columbina-pet` still enabled in plugin management? (When it is disabled the host still starts, just without the pet.)
- Installed from the marketplace? That entry points at `releases/latest`, so you get the latest version; to confirm which version you actually have, look at `version` from `/healthz`.

### The first install is very slow / seems stuck

- The tarball is about 149 MB (about 163 MB unpacked); a few minutes is normal, **do not cancel midway** — cancelling leaves you with half a `node_modules`.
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
- Missing voice tracks: if `/voice/health` reports `voice.ready` as `false`, check which language has `present` below `expected` in `voice.languages` and look for titles under `missing`. Choose "Voice pack & assets → Repair" from the right-click menu, or run `curl -X POST …/voice/repair`.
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

- Check `lastError` in `/voice/health` first. When all three languages are complete, host startup and manual repair both update `version` in `~/.dsh/columbina-pet/voice-pack.json` to the current version.
- To repair it by hand: `node node_modules/dsh-columbina-pet/scripts/ensure-voice.mjs`; `DSH_VOICE_PACK_URL` can point it at a mirror.
- A sha256 mismatch usually means a proxy rewrote the content or the download stopped halfway → delete `~/.dsh/columbina-pet/voice/` and download it again.
- The voice pack is external, so **upgrading the plugin does not download it again**.

### The asset self-check is red

- "Voice pack & assets → Count" reads local files. When "Repair" needs a download, the installer verifies the SHA-256 of the archive (about 26.6 MB) and checks that each track in the index exists and is non-empty before filling gaps in the local pack.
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
| Switch interval | Play a motion for at least the selected time, then finish the current loop before switching. Choose one playthrough or 1–60 seconds. Changing this setting lets the current playthrough finish and applies the new interval to the next motion. The desktop default is 2 seconds. The web default is one playthrough. |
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
| Recorded whispers | on / off, interval (60–180 s), choose the lines |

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
- Audio: external, at `~/.dsh/columbina-pet/voice/official/<lang>/<file>.ogg` (77 lines × three languages, downloaded on first launch; the bundled `runtime/electron-helper/voice/official` is excluded from the npm package). The 94 clip segments live in `runtime/electron-helper/voice/clips/`.
- Each desktop window loads the defaults in `runtime/electron-helper/voice/voice-settings.js` once, with up to two retries on failure. Reload the pet page to pick up edits to this file. Menu changes are stored in browser `localStorage` under `columbina-voice-local-v1`. Newer local preferences take priority.
- To add a line: add an entry under `lines` / `menu` in `voice-index.js`, drop the audio into the matching language directory, and restart the pet. Menu labels map to line indices, so if you change a label, change `menu` with it.
- To swap the character: replace the four sets of `webm` motions, `assets/memes`, `voice/official/*` and `voice-index.js`, then change the name and persona in `assets/config.jsonc` to your own character.

**The voice pack is external and is not part of the npm package.** New users download it on first launch through `scripts/ensure-voice.mjs` (about 26.6 MB, sha256-verified, falling back to `ghfast.top` and then `gh-proxy.com` on failure). The `voicePack.url` field in `package.json` pins the **v1.2.11 voice archive**. Keep both this archive and the v1.1.4 archive that older versions use.

- **Do not delete it or replace it.** Delete it and new users silently degrade to "no original voice", and `/voice/repair` cannot bring it back.
- Before a release, run `node scripts/check-voice-asset.mjs`. By default it probes the primary source with HEAD and tries `gh-proxy.com`, then `ghfast.top`, if the request fails, including HTTP 404 or 410. Add `--sha` to download the archive (about 26.6 MB) and check its size, SHA-256 and the three-language track manifest. A failed GET also tries the next source. Validation failures stop the check immediately. If no source completes the requested check, a primary HEAD response of 404 or 410 gives exit code 1. For other network failures the exit code is 3 by default or 1 with `--strict`.
- Set `DSH_VOICE_CHECK_URL` for the preflight check or `DSH_VOICE_PACK_URL` for installation to use your own source. The script follows redirects from that source but never forwards the URL to a public mirror on failure.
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
├─ lib/                    # Host, shared modules and web client
├─ src/                    # TypeScript source (reference only; repo-only, not in the npm package)
├─ test/                   # Zero-dependency tests run with npm test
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

- `src/` is a historical TypeScript reference. Edit the runtime files in `lib/` and `runtime/`.
- The desktop main process uses CommonJS and the renderer uses classic scripts. Run `npm run check` and `npm test`, then restart the pet to verify your changes.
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
