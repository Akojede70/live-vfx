# Live VFX

Phone-first YouTube Live studio with canvas visual effects, chat commands, and a
single-process FFmpeg RTMP relay. The browser studio works on iPhone Safari;
the dashboard can be opened on a separate desktop or phone.

## Deploy to Render

1. Push this repository to GitHub and create a **Web Service** on Render from
   the repository's `main` branch.
2. Select **Docker** as the runtime. Leave **Root Directory** empty so Render
   finds the root `Dockerfile`. The container listens on Render's `PORT`.
3. Add an `APP_PASSWORD` environment variable in Render. Choose a long,
   unique password; it protects stream controls and the dashboard.
4. Add the three Google OAuth environment variables described below. OAuth
   credentials and tokens are used only in memory or Render environment
   settings; they are not saved to disk.
5. Deploy, then visit `https://<your-service>.onrender.com/studio` and enter
   the `APP_PASSWORD` to unlock the controls. Open
   `https://<your-service>.onrender.com/dashboard` to manage effects and chat.

The free service can sleep while idle and take time to wake up. Keep the studio
page open during a stream. The stream key and OAuth tokens are held in memory
only; settings, authorization, and chat connection state reset when the service
restarts, so reconnect the YouTube account after a restart.

## YouTube setup

### Get a YouTube stream key

1. Sign in to [YouTube Studio](https://studio.youtube.com/).
2. Choose **Create → Go live** and create or schedule a stream.
3. In the stream settings, copy the **stream key**. Treat it as a password;
   enter it only in the Live VFX Studio. Never paste it into chat or source
   control.
4. If YouTube says live streaming is not enabled yet, complete its activation
   process and wait until the channel is eligible.

### Connect YouTube chat with Google OAuth

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and
   create or select a project.
2. Enable **YouTube Data API v3** for that project.
3. Configure the OAuth consent screen / Google Auth Platform. Add the Google
   account you will connect as a test user if the app remains in testing.
4. Create an **OAuth client ID** of type **Web application**. Add this exact
   authorized redirect URI (replace the hostname with your Render service):
   `https://<your-service>.onrender.com/auth/youtube/callback`
5. In Render → your service → **Environment**, set:
   - `GOOGLE_CLIENT_ID`: OAuth client ID from Google Cloud.
   - `GOOGLE_CLIENT_SECRET`: OAuth client secret. Keep it private.
   - `GOOGLE_REDIRECT_URI`: the exact callback URI above.
6. Redeploy. Open `/dashboard`, unlock it with `APP_PASSWORD`, choose
   **Connect YouTube account**, and approve read-only YouTube access in Google.
   Then enter the URL of the active live stream and choose **Connect chat**.
   The stream must already be live and have an active chat. Use the Google
   account that owns or manages the channel.

The app needs OAuth because reading live chat and discovering the active chat
ID require account-authorized YouTube Data API access; a public-data API key
alone is not sufficient. The app requests the YouTube read-only scope and
never requests permission to publish or manage videos.
While a Google OAuth consent screen is in testing mode, refresh tokens can
expire after seven days; reconnect the account when that happens. Google may
also show an unverified-app warning until the OAuth app is reviewed.

## Using the app

1. Open `/studio` in iPhone Safari, enter `APP_PASSWORD`, and allow camera and
   microphone access. Use **Test confetti** to check the local canvas preview.
2. Enter the YouTube stream key and choose **Go Live**. Confirm that YouTube
   Studio receives the stream. Keep Safari open and the phone awake.
3. Open `/dashboard` on the same or another device and enter `APP_PASSWORD`.
   Connect the channel's Google account, then connect chat using the active
   stream URL.
4. Viewers can type `!confetti`, `!fire`, `!hearts`, `!snow`, `!boom`,
   `!shake`, `!amen`, `!praise`, `!prayer` (or `!pray`), `!singing`, `!worship`,
   `!testimony`, `!celebration`, `!dedication`, `!pastor`, `!preaching`,
   `!ministering`, `!announcement`, `!jubilation`,
   `!offering`, `!donation`, `!tongues`, or `!newyear`. Each command displays
   an animated themed visual and a short viewer banner; the dashboard controls
   which commands are enabled and sets global/per-viewer cooldowns. Super Chats
   bypass cooldowns and use the selected Super Chat effect (explosion by
   default). These are visual acknowledgments only: they do not interpret
   audio or collect/process offerings or donations.
5. To display service information, enter a Scripture reference/title and
   message in the dashboard's **Service lower-third** panel, then choose
   **Show on stream**. Enter the verse or wording you want displayed yourself.
   The overlay can be cleared at any time and is not saved across service
   restarts.

## Local development

Requires Node.js 22+ and FFmpeg.

```sh
npm install
npm start
```

Local runs need no password and accept connections from this computer only. To
require one, create a `.env` file next to `server.js` containing
`APP_PASSWORD=choose-a-local-password`. Git ignores this file. The deployed
Docker image always requires `APP_PASSWORD`.

Open `http://localhost:3000/studio` and `/dashboard`. Camera access on devices
requires HTTPS, so local HTTP testing is generally limited to `localhost`.

## Relay limitations

The relay requests video stream copy (`-c:v copy`) and re-encodes audio as AAC.
The phone's MediaRecorder output must be H.264 in fragmented MP4 for this to
work. The container's FFmpeg relay was smoke-tested with generated fragmented
H.264 MP4, but actual iPhone Safari-to-YouTube compatibility still needs to be
tested on the target iPhone and channel. Render Free has limited CPU and may
sleep; this is a prototype, not a guaranteed always-on broadcast service.