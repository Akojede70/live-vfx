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
   unique password; it protects stream controls and the dashboard. No other
   environment variables are required.
4. Deploy, then visit `https://<your-service>.onrender.com/studio` and enter
   the `APP_PASSWORD` to unlock the controls. Open
   `https://<your-service>.onrender.com/dashboard` to manage effects and chat.

The free service can sleep while idle and take time to wake up. Keep the studio
page open during a stream. This service does not store the stream key, API key,
or settings on disk. Settings and chat connection state reset when the service
restarts.

## YouTube setup

### Get a YouTube stream key

1. Sign in to [YouTube Studio](https://studio.youtube.com/).
2. Choose **Create → Go live** and create or schedule a stream.
3. In the stream settings, copy the **stream key**. Treat it as a password;
   enter it only in the Live VFX Studio. Never paste it into chat or source
   control.
4. If YouTube says live streaming is not enabled yet, complete its activation
   process and wait until the channel is eligible.

### Get a YouTube Data API key for chat

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and
   create or select a project.
2. Enable **YouTube Data API v3** for that project.
3. Create an API key in **APIs & Services → Credentials**.
4. Restrict the key to **YouTube Data API v3** and, where practical, restrict
   its application usage as well. The dashboard uses the key only to poll
   public live chat; it does not save it.
5. In `/dashboard`, enter the URL of the active YouTube live stream and the
   API key, then choose **Connect chat**. The stream must already be live and
   have an active chat.

## Using the app

1. Open `/studio` in iPhone Safari, enter `APP_PASSWORD`, and allow camera and
   microphone access. Use **Test confetti** to check the local canvas preview.
2. Enter the YouTube stream key and choose **Go Live**. Confirm that YouTube
   Studio receives the stream. Keep Safari open and the phone awake.
3. Open `/dashboard` on the same or another device and enter `APP_PASSWORD`.
   Connect chat using the active stream URL and API key.
4. Viewers can type `!confetti`, `!fire`, `!hearts`, `!snow`, `!boom`,
   `!shake`, `!amen`, `!praise`, `!prayer`, `!singing`, `!worship`,
   `!testimony`, `!celebration`, `!dedication`, `!pastor`, `!preaching`,
   `!ministering`, `!announcement`, `!marriage`, `!wedding`, `!jubilation`,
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
APP_PASSWORD='choose-a-local-password' npm start
```

Open `http://localhost:3000/studio` and `/dashboard`. Camera access on devices
requires HTTPS, so local HTTP testing is generally limited to `localhost`.

## Relay limitations

The relay requests video stream copy (`-c:v copy`) and re-encodes audio as AAC.
The phone's MediaRecorder output must be H.264 in fragmented MP4 for this to
work. The container's FFmpeg relay was smoke-tested with generated fragmented
H.264 MP4, but actual iPhone Safari-to-YouTube compatibility still needs to be
tested on the target iPhone and channel. Render Free has limited CPU and may
sleep; this is a prototype, not a guaranteed always-on broadcast service.