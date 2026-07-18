# TV Player

TV Player is a lightweight IPTV player web application built with plain HTML, CSS, and JavaScript. It allows you to load playlists from local files or remote M3U/M3U8/TXT URLs, browse channels by category, and play streams directly in the browser.

## Features

- Add playlists from a local file or a remote URL
- Browse channels by category
- Play HLS streams using HLS.js
- Support for Chromecast casting
- Save playlists in the browser for later use

## Requirements

- A modern web browser
- Internet access for streaming content
- A valid playlist or stream source

## How to Use

1. Open the project folder in your browser.
2. Load a playlist from a local file or enter an M3U URL.
3. Select a channel from the sidebar to start playback.

## Running Locally

You can open the app directly in a browser via the index file, or serve the project with a simple local web server if you prefer.

Example:

```bash
python -m http.server 8000
```

Then open: http://localhost:8000

## Project Structure

- index.html - Main layout and UI
- app.js - Application logic and player behavior

## Notes

This project is intended for personal use and may require valid stream sources to function properly.

# Disclaimer

This project is a player application for streaming content from playlists or URLs provided by the user. It does not provide content, licenses, or stream sources.

The user is solely responsible for ensuring that any playlists, channels, or streams they access are legal and authorized for their use. The developer does not endorse, verify, or guarantee the legality, quality, availability, or safety of any third-party content.

This application is provided "as is" without any warranty. The developer accepts no responsibility for any loss, damage, legal issue, or other consequences arising from the use of this application or any content accessed through it.
