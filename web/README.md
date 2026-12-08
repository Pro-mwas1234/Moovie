# Moovie Web

Moovie is a React + Vite movie and TV discovery app. This repository contains the standalone web frontend; the Android application is maintained separately.

## Features

- Discover trending and top-rated movies and TV series.
- Browse titles by genre and mood.
- Search movies and TV shows, filter by release year and country, and sort results.
- View title details, including overview, cast, trailers, ratings, and similar titles.
- Manage a watchlist with Plan to Watch, Watching, Completed, and Dropped statuses.
- Track playback progress and continue watching.
- Choose between two playback servers per title, with the preference remembered per title.
- Rate titles on a six-star scale.
- View profile activity and collection statistics.
- Sign in with Google or email/password using Firebase Authentication.
- Sync account collection data with Cloud Firestore; guest data is stored locally in the browser.
- Queue watchlist changes while offline and sync them when the connection returns.
- Customize the app accent with appearance themes in Settings.
- Use the responsive interface and installable PWA app shell.
- Keyboard shortcuts: `Cmd/Ctrl + K` focuses search, `Esc` closes the topmost overlay (or the player), and `F` toggles fullscreen while playing.
- Open shareable section and title URLs, such as `/discover` and `/title/movie-550`.

## Requirements

- Node.js 20.19+ or 22.12+
- npm
- A TMDB API Read Access Token
- Firebase web app configuration for authentication and cloud sync

## Run locally

Run these commands from the repository root:

```bash
npm ci
```

Create a local `.env` file by copying `.env.example`:

```bash
cp .env.example .env
```

On Windows PowerShell, use:

```powershell
Copy-Item .env.example .env
```

Add your TMDB Read Access Token to `.env`:

```env
VITE_TMDB_READ_TOKEN=your_tmdb_read_access_token_here
```

For Firebase sign-in and cloud sync, fill in the Firebase values in the same `.env` file. You can find them in Firebase Console → Project settings → General → Your apps → SDK setup.

```env
VITE_FIREBASE_API_KEY=your_firebase_api_key
VITE_FIREBASE_AUTH_DOMAIN=your_project.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your_firebase_project_id
VITE_FIREBASE_STORAGE_BUCKET=your_firebase_storage_bucket
VITE_FIREBASE_MESSAGING_SENDER_ID=your_messaging_sender_id
VITE_FIREBASE_APP_ID=your_firebase_app_id
```

Enable the sign-in providers you intend to use in Firebase Authentication. Add your local and deployed hostnames to Firebase Authentication's authorized domains. Configure Firestore and its security rules in your Firebase project before enabling cloud data for users.

Start the development server:

```bash
npm run dev
```

Open the local URL printed by Vite. Restart the development server after changing environment variables.

## Configuration

Vite inlines every `VITE_*` variable into the browser bundle at build time. Treat these values as client-visible. Never put private server credentials, service-account keys, or other secrets in a `VITE_*` variable.

| Variable | Required | Purpose |
| --- | --- | --- |
| `VITE_TMDB_READ_TOKEN` | Yes | TMDB Read Access Token. Required to load movie and TV data. |
| `VITE_FIREBASE_API_KEY` | Yes for Firebase | Firebase web app configuration. |
| `VITE_FIREBASE_AUTH_DOMAIN` | Yes for Firebase | Firebase Authentication domain. |
| `VITE_FIREBASE_PROJECT_ID` | Yes for Firebase | Firebase project ID. |
| `VITE_FIREBASE_STORAGE_BUCKET` | Optional | Firebase storage bucket. |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Optional | Firebase messaging sender ID. |
| `VITE_FIREBASE_APP_ID` | Yes for Firebase | Firebase web app ID. |

If the required Firebase values are missing, the app displays a Firebase configuration message instead of attempting to initialize authentication and Firestore.

## Playback

Titles stream through third-party players embedded in an iframe. Moovie does not proxy, host, or store the media itself, and this repository does not contain provider API keys.

| Server | Embed URL pattern |
| --- | --- |
| Vidstuck (default) | `https://vidstuck.cc/embed/movie/{id}` and `https://vidstuck.cc/embed/tv/{id}/{season}/{episode}` |
| VidFast | `https://vidfast.vc/movie/{id}` and `https://vidfast.vc/tv/{id}/{season}/{episode}` |

The server preference is saved per title. Movie and TV entries with the same TMDB ID are treated separately. The player provides a control to switch providers.

Playback progress is received through cross-origin messages from the supported player origins. The app accepts messages only from the expected origins and the iframe mounted for the current player. Progress writes are throttled, with additional saves on pause, completion, player close, episode change, and provider switch.

Provider embedding depends on each provider's own framing policy. A provider may block playback inside an iframe; the app provides a best-effort notice and an option to open the provider in a new tab.

Switching providers starts the new player at the beginning. The app does not assume either provider supports a verified resume-position parameter.

## Build and preview

Create a production build:

```bash
npm run build
```

Preview the production build locally:

```bash
npm run preview
```

Vite writes the production output to `dist/`.

The JavaScript bundle may trigger Vite's chunk-size warning. This is a performance optimization notice, not necessarily a build failure.

## Progressive Web App

The app includes a web manifest, install icon, and service worker for app-shell and same-origin static-asset caching. PWA installation requires HTTPS or localhost.

The files `public/manifest.webmanifest`, `public/moovie-icon.svg`, and `public/sw.js` are copied to the build output. Keep them in `public/` so their URLs remain stable.

## Data and account security

Signed-in users' collection data is stored in per-user Firestore subcollections. Guest data is stored in the browser's local storage.

Firestore security rules are managed in the Firebase project and are not included in this standalone web repository. Before making the app available to other users, configure rules that restrict each user's data to their own authenticated account. Do not deploy with permissive test rules.

For a public deployment:

- Never commit `.env` or real credentials.
- Remember that all `VITE_*` values are visible to browser users.
- Restrict and monitor TMDB usage in the provider dashboard.
- Configure Firebase Authentication authorized domains.
- Configure and test Firestore security rules before enabling cloud sync for public users.

## Known limitations

- A series stores the current episode's progress rather than a separate history for every episode.
- Switching playback providers does not resume at the previously saved position.
- Provider progress messages are accepted only from the configured provider origins. If a provider changes its message origin or event format, progress tracking may need an update.
- Cross-origin iframe playback is subject to the provider's availability and embedding policy.

## Project structure

```text
.
├── public/             # PWA manifest, icon, and service worker
├── src/
│   ├── App.jsx         # App UI, routes, and feature logic
│   ├── firebase.js     # Firebase initialization and config validation
│   ├── useWatchlist.js # Watchlist state, cloud sync, and mutations
│   ├── providerPrefs.js
│   ├── ProviderSwitch.jsx
│   ├── useReveal.js
│   ├── globalKeyboard.js
│   ├── library.js
│   ├── messages.js
│   └── *.css           # App, authentication, and player styles
├── .env.example
├── index.html
├── package.json
└── vite.config.js
```
