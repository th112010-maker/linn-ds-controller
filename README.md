# LINN DS Controller

<img src="docs/mascot.svg" alt="Pu, the app's mascot: a water drop wearing headphones. In Scots, a linn is a waterfall or the pool below it." width="150" align="right">

**English** | [繁體中文](README.zh-TW.md)

A Windows desktop app for controlling LINN DS / DSM network music players. It can control LINN players on other subnets, play on a schedule, and send YouTube sound to your LINN. It can also play your music library on the computer itself.

It works through LINN's OpenHome (UPnP) services, across all ranges: Klimax, Akurate, Majik, Selekt, Sneaky and other DS and DSM players, as long as the firmware is Davaar or later. The app shows the features each player actually offers instead of relying on a list of models.

![Now Playing: cover art, playback controls, player details and the queue](docs/screenshots/en/now-playing.png)

The screenshots use simulated players and music servers.

## Why this app exists

LINN used to have its own control app, **Linn Kazoo**, including a Windows version. That has changed:

- **Kazoo is no longer developed.** LINN's documentation says "Aug 2023 - Ceased all development".[^1]
- **Its successor, the Linn App, has no Windows version.** It is only available for iOS, macOS and Android.[^2]

The Microsoft Store still lists the old Kazoo,[^3] but it will get no new features or fixes. In other words, LINN no longer has a maintained control app for Windows.

In addition, Linn Kazoo cannot be downloaded or installed at all from the Microsoft Store in Taiwan, which is another reason this app was made.

### Why LINN stopped Kazoo

LINN has not published a full explanation; at least, we found no official announcement. The related facts we could find are:

- **It was replaced by the new Linn App.** LINN's documentation states that the Linn App "replaced Kazoo".[^4]
- **TIDAL dropped support for Kazoo.** From April 2023, TIDAL stopped working in Kazoo on every platform, and LINN recommended the new app. Kazoo development stopped four months later.[^1]
- **The companion Kazoo Server is no longer maintained either.** This was announced in January 2024, citing constantly changing security requirements on Windows, Mac and QNAP.[^5]

From these facts, it appears that LINN focused its development on the new app and stopped maintaining the old desktop version. This is our inference, not LINN's statement, and the security reason applied only to Kazoo Server, not to Kazoo itself.

### Other features we needed

Besides running on Windows, there were two practical needs:

- **Control across subnets.** When the computer and the player are on different subnets, ordinary UPnP discovery cannot find the player, so the app needs to scan and control players on other subnets.
- **Scheduled playback.** Play music or radio at set times on working days, stop automatically at the end time, and skip holidays.

That is why this Windows controller for LINN was made. The app can also be packaged for macOS and Linux, but so far it has only been tested on Windows.

[^1]: LinnDocs, [Series 3 Setup](https://docs.linn.co.uk/wiki/index.php/Series_3_Setup)
[^2]: Linn, [Software & Apps](https://www.linn.co.uk/software)
[^3]: Microsoft Store, [Linn Kazoo](https://apps.microsoft.com/detail/9nblggh4np11)
[^4]: LinnDocs, [Control of the Linn network music player](https://docs.linn.co.uk/wiki/index.php/Template:General:Tablet-PC_Control)
[^5]: LinnDocs, [Kazoo Server setup Manual](https://docs.linn.co.uk/wiki/index.php/Kazoo_Server_setup_Manual)

The sources above were checked in December 2026.

## Download

Download the Windows installer (64-bit) from this project's **Releases** page. Most people should choose the latest version. A new version installs over the old one and keeps your settings and schedules.

**Download and open the installer on a Windows computer.** Phones, tablets and the file previews in chat apps (such as LINE, WeChat or Messenger) can't open it; they show a message like "This file type isn't supported". If someone sent you the installer in a chat, save it to your computer first, then double-click it in File Explorer. The first time, Windows SmartScreen may warn that the installer isn't signed: choose "More info", then "Run anyway".

**Updates:** from 3.1.1, the app checks GitHub for a new version 15 seconds after it starts and then once a day. When one is available, a notice offers to update: the app downloads the installer, checks that its SHA-256 matches the one GitHub reports, and after you choose "Install and restart" it closes, installs the new version and opens again. Settings, schedules and albums are kept. The check sends none of your data; you can turn it off, or check by hand, under Settings › About. Automatic installation is available on Windows; on other systems the notice links to the download page. Versions before 3.1.1 have to be updated by hand once.

| Version | Highlights |
| --- | --- |
| 3.5.0 | "This computer" in the player menu: play your music library through the computer's own speakers, with its own queue and volume, even without a LINN player; YouTube sound stays on the computer while it is selected |
| 3.4.0 | Control playback with the keyboard's media keys; drag tracks to reorder the queue, including the one that is playing; save queues and load them again; a notice when only part of a very large folder was added; quick moves in the queue no longer fail when the player is on another subnet |
| 3.3.2 | Visual fixes: no more vertical line in the brushed metal of the Black finish; easier-to-read decibels in the Silver finish; shuffle and repeat appear only once on Now Playing; the search hint and the "On click" button in Music Library always fit; new screenshots in the README |
| 3.3.1 | On Now Playing, all the browse tabs up to Pins stay visible at every window width, with the side panel open or hidden |
| 3.3.0 | The side panel can be hidden; while YouTube plays, its controls and "Stop video" are in the bottom bar, with a warning when the web page's own volume is low; the audio format shows what is actually sent; a clearer address bar; two-column schedule editor |
| 3.2.2 | Drop-down lists are readable in the Black finish (the options were white on white); new screenshots in the README |
| 3.2.1 | The mascot Pu and the version number at the bottom left; in the file explorer, a "Full names" button shows long names in full, and the folder pane can be resized by dragging |
| 3.2.0 | Two finishes inspired by black and silver hi-fi players: Black (brushed metal) and Silver (satin aluminium with a black glass display) |
| 3.1.4 | New app icon (a play button sending out sound waves); the mascot Pu on the welcome screen and in About |
| 3.1.3 | New installations start in English (switch to Traditional Chinese with one click); LINN spelled consistently in the English interface |
| 3.1.2 | YouTube sound is sent to LINN over Songcast, so it stays almost in sync with the picture (previously 3–5 s behind) |
| 3.1.1 | Automatic updates; the installer includes the GPL-3.0 license; no default subnet to scan |
| 3.1.0 | YouTube Music and YouTube built into the app, with sign-in to your own account; only YouTube's sound is sent to LINN, in 24-bit |
| 3.0.1 | Cut, copy and paste with the right mouse button in text fields |
| 3.0.0 | New YouTube page: build your own albums and send the sound to LINN |
| 2.2.0 | Folders can be shown as thumbnails or in a file explorer; go up one level from any level |
| 2.1.0 | Switch between Traditional Chinese and English; fixed some offline players still showing as connected |
| 2.0.0 | All-new interface |
| 1.1.1 | Schedules can resume from the last position even after the player goes into standby |
| 1.1.0 | Scheduled playback |
| 1.0.0 | First release |

## Features

- Play, pause, previous and next, seek, repeat, shuffle, standby and source selection
- Volume and mute, respecting the player's own limit, with an optional safety limit of your own
- Queue: drag to reorder, remove and clear, and save queues to load again later
- This computer as a player: play your music library through the computer's own speakers, without a LINN
- Keyboard media keys: play/pause, previous and next (Windows)
- Music library: browse UPnP music servers such as a NAS by artist, album, track, genre, playlist or folder, with search, play now, play next and add to queue. When the server cannot search by itself (for example Synology), the app reads the track list and searches it
- Radio presets, Pins, and Songcast to follow another room
- Schedules: choose the days and the start and end times to play radio or the queue automatically, with days off for holidays
- YouTube: use YouTube Music and YouTube inside the app, signed in to your own account (including Premium), with the sound sent to LINN (Windows); you can also paste links to build your own albums
- Shows cover art, codec, sample rate, bit rate, firmware version and volume in decibels
- Automatic discovery on the local subnet; for other subnets, set scan ranges or enter an IP address

The app has these pages:

| Page | Contents |
| --- | --- |
| Now Playing | Cover art and playback controls, with music, radio and Pins to browse below |
| Music Library | Full browsing and search; play a whole album or artist. Below the top level there is "Up one level" and a path; "Folders" can be shown as thumbnails or in a file explorer (folder tree on the left, list on the right; drag the divider to resize, and "Full names" wraps long names instead of cutting them short) |
| YouTube | YouTube Music, the YouTube website and your own albums, plus playback controls and where the sound goes |
| Queue | Reorder, remove, clear, save and load |
| Control | Source selection, Songcast and standby |
| Schedules | Automatic start and stop |
| System | Lists of players and music servers, scanning, and adding devices manually |

![Music Library: browsing the music on a NAS by album](docs/screenshots/en/library.png)

Choose the player at the top right. "On click", next to the search box in Music Library and on Now Playing, decides whether clicking a track plays it now, plays it next or adds it to the queue. The button at the top right of the player card hides the panel on the right, leaving a narrow strip with the room and source, so Music Library and YouTube get more room; click the strip's button to show the panel again. The app remembers your choice. The app has two finishes inspired by the black and silver hi-fi players: Black (brushed metal, the default) and Silver (bead-blasted satin aluminium with a black glass display for the volume bar). Choose one, or Match system, under Settings › Appearance.

**Playing on this computer**: "This computer" is always the last choice in the player menu at the top right. When it is selected, tracks from the music library play through the computer's own speakers or headphones, with the same queue, playback and volume controls, and YouTube sound stays on the computer too. LINN players are not affected.

- It plays the formats the built-in browser supports, such as FLAC, WAV, MP3, AAC and Ogg. DSD, ALAC and AIFF can't be played here; the app says so and moves on to the next track. TIDAL and Qobuz tracks in saved queues are skipped.
- The sound goes through the Windows mixer, so it isn't bit-perfect. Use a LINN for serious listening.
- The sound stops when you close the window (minimizing is fine), and the queue is not kept after the app quits; save it if you want it again. Radio, Pins and schedules are only available on LINN players.

![The player menu with "This computer" selected and an album playing on the computer](docs/screenshots/en/this-computer.png)

**Changing the order**: drag a track by the handle on its left. An orange line shows where it will go, and Esc cancels. This also works in the queue on the right. Without a mouse, use "Move up" and "Move down" on each track. On players whose firmware has the older queue service (such as the Majik DSM we tested), the track that is playing can move up to 50 places at a time.

![The Queue page: drag handles on the left of each track, and the buttons for saving and loading queues](docs/screenshots/en/queue.png)

**Saving a queue**: on the Queue page, choose "Save queue" and give it a name. Saving again under the same name updates it. "Saved queues" lets you play one (it replaces the current queue), add it to the end, rename it or delete it. Queues are saved on this computer. They store where each track is, not the music files, so an old queue may stop working if your music server changes its address or rebuilds its library. TIDAL and Qobuz tracks added from the Linn App are saved too, but playing them again hasn't been tested on a real player yet.

**Media keys**: while the app's window is open (also when minimized), play/pause, previous and next on your keyboard control the selected player, or YouTube while it is sent to LINN. Other apps don't receive these keys during that time. To turn this off, go to Settings › Playback and appearance and clear "Control the player with the keyboard's media keys".

![The Silver finish](docs/screenshots/en/now-playing-silver.png)

The interface is available in English and Traditional Chinese. Click "English" or "繁體中文" at the bottom left to switch at once, without restarting and without interrupting playback. A new installation starts in English; to follow the operating system's language instead, choose it under Settings › Language. Updating keeps the language you already use. Only the hint text in date fields changes after the next start. Content from players and music servers, such as track and room names, is not translated.

"Space optimisation" is not shown because LINN does not expose it. Qobuz and TIDAL require the services' authorization and cannot be browsed directly; save content as Pins in the Linn App and play it from Pins.

For a DS without volume control, if there is a network preamplifier in the same room, the app controls the volume through the preamplifier automatically.

## Run from source

Requires [Node.js](https://nodejs.org/) 22 or later.

```
npm install
npm start
```

If `npm start` says Electron cannot be found, run `npx install-electron` once first.

## Packaging

```
npm run dist:win      Windows installer and portable zip
npm run dist:mac      macOS dmg (Apple Silicon and Intel); must run on a Mac
npm run dist:linux    Linux AppImage and deb; must run on Linux
```

The output goes to `dist/`.

The installers are not code-signed, so the first time you open the app:

- Windows shows a SmartScreen warning. Choose "More info", then "Run anyway".
- On macOS, go to System Settings › Privacy & Security, choose "Open Anyway", and allow Local Network access, or the app cannot find your players.

## Control players on other subnets

UPnP discovery (SSDP multicast) does not cross routers, so other subnets have to be scanned:

1. Under Settings › Subnets to scan, enter one per line, such as `192.168.99.0/24`, `192.168.1.10-50` or `10.0.0.5`.
2. Scanning starts as soon as you save. Players that are found are remembered, and the app connects to them directly the next time.

Routers and firewalls must allow the computer to reach these ports on the player:

| Port | Used for |
| --- | --- |
| TCP 55178 | Control and status (required) |
| TCP 23 | Reading the player's identifier while scanning; not needed once the player is remembered |
| TCP 50001, 8200, 9000, 26125, 32469 | Finding Synology, MiniDLNA, Twonky, Asset and Plex music servers |

The player fetches files from the music server itself, so the player's subnet must also be able to reach the music server.

**Status updates:** on the same subnet, the player reports changes as they happen. Hover over "Network" on the right to see which method is in use. LINN players refuse event subscriptions from other subnets; in that case the app reads the status every second instead, with exactly the same features.

## Play YouTube

The YouTube page has three tabs at the top:

| Tab | Contents |
| --- | --- |
| YouTube Music | The official YouTube Music website, used directly inside the app |
| YouTube | The official YouTube website |
| My albums | Albums you build by pasting video or playlist links. They are stored on this computer and play in a small browser window |

![YouTube Music inside the app](docs/screenshots/en/youtube-music.png)

1. The first time, click "Sign in" at the top right of the website and sign in with your Google account. You only need to sign in once, and Premium members get no ads.
2. Choose songs, playlists or videos on the website as usual. When playback starts, the app connects the selected LINN first and then plays the sound.
3. The play button, previous and next, seek and LINN volume at the bottom all control the website, and the music keeps playing when you switch to other pages. The volume inside the YouTube page also affects the sound sent to the LINN: when it is below 100% or muted, the bottom bar says so, and "Set to 100%" turns it back up.
4. Click "Stop video" at the bottom to stop. LINN returns to its original source, and its queue is unchanged.

While the sound is sent, the player panel shows the format actually sent: PCM, 24-bit / 48 kHz. Sending adds no further compression, but YouTube's own audio is lossy.

![A YouTube video playing inside the app, with the sound sent to the LINN in the living room; the video and "Stop video" are in the bottom bar](docs/screenshots/en/youtube-linn.png)

While YouTube plays, the Now Playing page shows it too and the same buttons control it:

![The Now Playing page showing a YouTube video](docs/screenshots/en/youtube-now-playing.png)

The bar above the website has back, forward, reload, home and the current address. When signing in, check that the address is `https://accounts.google.com`. Press Enter or F6 to use the website with the keyboard, and press F6 again to return to the controller.

Before you start:

- **Tested on a real player:** playback on a Majik DSM, signing in with a personal account in the app, and choosing that account's own playlists all worked.
- **Signing in is recommended.** When you are not signed in, YouTube often stops serving this kind of app after about 40 seconds of playback.
- Google's rules for signing in from browsers embedded in apps may change. If you cannot sign in, use "My albums" instead.
- **Only the YouTube website's sound is sent**, as lossless 48 kHz, 24-bit PCM. Sounds from other programs are not mixed in. The sound quality depends on YouTube itself (lossy compression); the app does not reduce it further.
- **Sending sound to LINN is only available on Windows.** On other systems, YouTube can only play on the computer.
- **The computer and the app must stay on** (the window can be minimized).
- After more than a minute of pause, sending stops; press play to reconnect.
- **Sound and picture stay almost in sync.** From 3.1.2 the sound goes to LINN over Songcast, and LINN buffers only 200 ms by default, instead of the 3–5 seconds it buffers for an internet radio stream. If the sound drops out now and then, raise the Songcast delay under Settings › Advanced connection settings. Players without a Songcast source automatically use the internet radio method.
- YouTube cannot be scheduled or mixed into the same queue as tracks from your NAS.
- The app does not download videos or extract audio files, and it does not change the website's content or ads.
- Your sign-in is stored only in this app, separately from your usual browser. To sign out, click "⋮" to the right of the address bar and choose "Sign out and clear YouTube data…".
- Links to other websites open in your default browser.

"My albums" uses a small browser window and sends the sound of the whole computer, so the computer's speakers are muted meanwhile. The first time, you may need to press play in the small window.

### LINN receives no sound

Normally the computer connects to LINN. When playing YouTube it is the other way round: **LINN connects to the computer** on port 55190 (UDP for Songcast, TCP for the internet radio method), so Windows Firewall must allow it:

1. Search Start for "Allow an app through Windows Firewall" and open it.
2. Click "Change settings" and find "LINN DS Controller".
3. Tick it, and the network you are using on the right (Private or Public), then click "OK".

If LINN and the computer are on different subnets, the router must also allow LINN to reach this port on the computer. You can change the port under Settings › Advanced connection settings. The app only sends sound to the selected LINN; for the internet radio method the stream address also contains a random string.

## Scheduled playback

Add schedules on the Schedules page, for example radio at 09:00 and standby at 18:00, Monday to Friday. Each schedule sets the player, the days, the start and end times (which may cross midnight), what to play, the volume at the start, and whether to stop or go into standby at the end.

![Schedules: radio on weekday mornings, the queue resumed on weekday evenings, and a disabled weekend schedule](docs/screenshots/en/schedules.png)

![Editing a schedule: name, player, days, times, what to play and volume](docs/screenshots/en/schedule-edit.png)

- Schedules are run by this app, so **the computer must be on and signed in at the scheduled time**. While a schedule is enabled, closing the window keeps the app in the system tray; to quit completely, right-click the icon and choose Quit.
- On the same page you can turn on "Start at sign-in and stay in the system tray" (installed versions on Windows and macOS) and keep the computer from sleeping automatically. Sleeping manually, shutting down or closing a laptop lid are not prevented.
- If the computer starts late or has just woken up, playback still starts as long as it is within the scheduled time. If the player is offline, the app retries every 30 seconds until the end time, and shows a system notification after repeated failures.
- If you stop playback manually, the schedule does not start again that day. Adding or changing a schedule in the middle of its time does not start playback immediately, but it still stops at the end time.
- With "Resume from the last position", the app remembers the track and the position itself, so it can resume even after the player goes into standby. After standby, LINN first plays the track from the beginning and the app then jumps to the saved position, so you may hear a second or two of the start. If the track has changed since, playback starts from the new track.
- "Days off" apply to all schedules and are used to skip public holidays and long weekends.
- If another source such as a turntable or HDMI is in use at the end time, it is not interrupted.
- Set up a schedule on only one computer, so that two computers do not control the player at the same time.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| Space | Play or pause |
| Backspace, Alt+↑ or Alt+← | Up one level in the music library (the mouse's back button also works) |
| Ctrl / ⌘ + ← → | Previous or next track |
| Ctrl / ⌘ + ↑ ↓ | Volume up or down |

## Trademarks and author

"LINN", "DS" and "DSM" are trademarks of Linn Products Limited. This app is an independent third-party controller built on the OpenHome (UPnP) protocol. It is not affiliated with, endorsed by or supported by Linn Products Limited.

YouTube and YouTube Music are trademarks of Google LLC. The YouTube pages in this app are YouTube's own website, and YouTube's Terms of Service apply.

Author: th112010-maker. Copyright © 2026 th112010-maker.

## License

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License, version 3, as published by the Free Software Foundation. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; see the [LICENSE](LICENSE) file for details.

## Development

```
npm test        Automated tests (using simulated DS players and music servers; real devices are not touched)
npm run mock    Start simulated devices to try the interface without a real player
```

The environment variable `LINN_DS_BROWSER` selects the browser used by "My albums". It is a JSON array, for example `["C:/path/chrome.exe"]`.

- `src/core/` Discovery, UPnP communication and player control, in plain Node.js with no runtime dependencies
- `src/main/` The Electron main process
- `src/locales/en.json` The English dictionary. The code uses Traditional Chinese text directly as the key, so add the English text here whenever you add new text; `npm test` reports anything missing
- `src/core/updater.js` checks GitHub for new versions and downloads and verifies the installer
- `src/core/songcast.js` sends the sound to LINN over Songcast (OpenHome unicast) with low delay
- `src/core/computer.js` is the "This computer" player: its queue and playing order; `src/renderer/computer.js` plays the sound
- `src/core/caster.js` turns the sound into a stream LINN can play; `src/main/site.js` and `site-preload.js` are the YouTube website inside the app; `src/core/playerpage.js` and `src/player/` are the browser player window used by albums
- `src/renderer/` The interface: `player.js` playback and queue, `reorder.js` drag to reorder, `queues.js` saved queues, `library.js` music browsing, `tree.js` folder tree, `schedule.js` schedules, `youtube.js` albums and video controls, `site.js` the website's placement and toolbar, `cast.js` sound capture, `update.js` update notices, `app.js` navigation and settings, `i18n.js` languages
- `test/mock/` Simulated DS players and music servers

The service definitions are based on [openhome/ohPipeline](https://github.com/openhome/ohPipeline) and the [LINN developer documentation](https://docs.linn.co.uk/wiki/index.php/Developer:LPEC). This app is not affiliated with Linn Products Ltd.
