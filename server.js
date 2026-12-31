const express = require("express");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { Server } = require("socket.io");

// Local settings live in .env; variables already set (as on Render) take priority.
try {
  process.loadEnvFile(path.join(__dirname, ".env"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const app = express();
const server = http.createServer(app);
const port = Number(process.env.PORT) || 3000;
// Without a password, local runs are open but reachable only from this computer.
// Production (the Docker image) always requires APP_PASSWORD.
const localOpenAccess = !process.env.APP_PASSWORD && process.env.NODE_ENV !== "production";
const localOrigins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
const io = new Server(server, {
  maxHttpBufferSize: 5 * 1024 * 1024,
  // Stop other websites open in the browser from controlling the open local app.
  allowRequest: (request, callback) => {
    const { origin, host } = request.headers;
    const allowed = !localOpenAccess ||
      (localOrigins.includes(`http://${host}`) && (!origin || localOrigins.includes(origin)));
    callback(null, allowed);
  },
});
const publicDirectory = path.join(__dirname, "public");
const appPassword = process.env.APP_PASSWORD || "";
const googleClientId = process.env.GOOGLE_CLIENT_ID || "";
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
const googleRedirectUri = process.env.GOOGLE_REDIRECT_URI || "";
const youtubeOAuthConfigured = Boolean(googleClientId && googleClientSecret && googleRedirectUri);
const youtubeOAuthStates = new Map();
let activeStream = null;
let chatState = null;
let youtubeTokens = null;
let settings = {
  enabled: {
    confetti: true,
    fire: true,
    hearts: true,
    snow: true,
    boom: true,
    shake: true,
    amen: true,
    praise: true,
    prayer: true,
    singing: true,
    worship: true,
    testimony: true,
    celebration: true,
    dedication: true,
    pastor: true,
    preaching: true,
    ministering: true,
    announcement: true,
    jubilation: true,
    offering: true,
    donation: true,
    tongues: true,
    newyear: true,
  },
  globalCooldown: 3,
  viewerCooldown: 15,
  superChatEffect: "boom",
};
let serviceOverlay = { title: "", body: "" };
let globalEffectAt = 0;
const viewerEffectAt = new Map();
const sessions = new Map();
const localSessionToken = randomBytes(32).toString("hex");
if (localOpenAccess) sessions.set(localSessionToken, Infinity);

function isAuthorized(socket) {
  if (!socket.data.sessionToken) return false;
  const expiresAt = sessions.get(socket.data.sessionToken);
  if (expiresAt && expiresAt > Date.now()) return true;
  sessions.delete(socket.data.sessionToken);
  return false;
}

function videoIdFromUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!["youtube.com", "www.youtube.com", "m.youtube.com", "studio.youtube.com", "youtu.be"].includes(url.hostname)) return null;
  const videoId = url.hostname === "youtu.be"
    ? url.pathname.slice(1).split("/")[0]
    : url.searchParams.get("v") || url.pathname.match(/^\/(?:live|shorts|embed|video)\/([^/]+)/)?.[1];
  return videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) ? videoId : null;
}

function publishActivity(message) {
  io.emit("activity", { message, time: Date.now() });
}

function broadcastEffect(effect, { name = "Test", superChat = false } = {}) {
  io.emit("effect:play", { effect, name, superChat });
  publishActivity(`${name} triggered ${effect}${superChat ? " (Super Chat)" : ""}`);
  return true;
}

function triggerEffect(effect, options = {}) {
  if (!settings.enabled[effect]) return false;
  return broadcastEffect(effect, options);
}

function updateSettings(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return settings;
  const effects = Object.keys(settings.enabled);
  const enabled = Object.fromEntries(effects.map((effect) => [
    effect,
    typeof input.enabled?.[effect] === "boolean" ? input.enabled[effect] : settings.enabled[effect],
  ]));
  const cooldown = (value, previous) => Number.isInteger(value) && value >= 0 && value <= 3600 ? value : previous;
  const superChatEffect = effects.includes(input.superChatEffect) ? input.superChatEffect : settings.superChatEffect;
  settings = {
    enabled,
    globalCooldown: cooldown(input.globalCooldown, settings.globalCooldown),
    viewerCooldown: cooldown(input.viewerCooldown, settings.viewerCooldown),
    superChatEffect,
  };
  return settings;
}

async function youtubeGet(endpoint, parameters) {
  const accessToken = await getYoutubeAccessToken();
  const url = new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, String(value));
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error?.message || `YouTube API returned ${response.status}`);
    error.status = response.status;
    error.reason = result.error?.errors?.[0]?.reason || "";
    const retryAfter = response.headers.get("retry-after");
    error.retryAfterMillis = retryAfter
      ? Math.max(0, Number(retryAfter) * 1000 || Date.parse(retryAfter) - Date.now())
      : 0;
    throw error;
  }
  return result;
}

async function getYoutubeAccessToken() {
  if (!youtubeTokens) {
    throw new Error("Connect your YouTube account with Google first.");
  }
  if (youtubeTokens.accessToken && youtubeTokens.expiresAt > Date.now() + 60000) {
    return youtubeTokens.accessToken;
  }
  if (!youtubeTokens.refreshToken) {
    youtubeTokens = null;
    io.emit("youtube:auth-status", { connected: false, configured: youtubeOAuthConfigured });
    const error = new Error("YouTube authorization expired. Connect your Google account again.");
    error.reason = "youtubeAuthRequired";
    throw error;
  }

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: googleClientId,
      client_secret: googleClientSecret,
      refresh_token: youtubeTokens.refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) {
    youtubeTokens = null;
    io.emit("youtube:auth-status", { connected: false, configured: youtubeOAuthConfigured });
    const error = new Error("Could not refresh YouTube authorization. Connect your Google account again.");
    error.reason = "youtubeAuthRequired";
    throw error;
  }
  youtubeTokens.accessToken = result.access_token;
  youtubeTokens.expiresAt = Date.now() + (Number(result.expires_in) || 3600) * 1000;
  return youtubeTokens.accessToken;
}

function beginYoutubeAuthorization(socket, acknowledge = () => {}) {
  if (!isAuthorized(socket)) {
    acknowledge({ ok: false, error: "Sign in before connecting your YouTube account." });
    return;
  }
  if (!youtubeOAuthConfigured) {
    acknowledge({
      ok: false,
      error: "Google OAuth is not configured. Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI in Render.",
    });
    return;
  }

  const now = Date.now();
  for (const [state, entry] of youtubeOAuthStates) {
    if (entry.expiresAt <= now) youtubeOAuthStates.delete(state);
  }
  const state = randomBytes(32).toString("hex");
  youtubeOAuthStates.set(state, {
    sessionToken: socket.data.sessionToken,
    expiresAt: now + 10 * 60 * 1000,
  });

  const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizationUrl.search = new URLSearchParams({
    client_id: googleClientId,
    redirect_uri: googleRedirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/youtube.readonly",
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state,
  }).toString();
  acknowledge({ ok: true, authorizationUrl: authorizationUrl.toString() });
}

app.get("/auth/youtube/callback", async (request, response) => {
  const { code, state, error } = request.query;
  const pending = typeof state === "string" ? youtubeOAuthStates.get(state) : null;
  if (typeof state === "string") youtubeOAuthStates.delete(state);
  const sessionExpiry = pending ? sessions.get(pending.sessionToken) : null;

  if (!pending || pending.expiresAt <= Date.now() || !sessionExpiry || sessionExpiry <= Date.now()) {
    response.redirect("/dashboard?youtube=state_error");
    return;
  }
  if (typeof error === "string") {
    io.emit("youtube:auth-status", { connected: false, configured: true, message: "Google authorization was cancelled or denied." });
    response.redirect("/dashboard?youtube=cancelled");
    return;
  }
  if (typeof code !== "string" || !code || !youtubeOAuthConfigured) {
    io.emit("youtube:auth-status", { connected: false, configured: youtubeOAuthConfigured, message: "Google OAuth callback was missing required details." });
    response.redirect("/dashboard?youtube=error");
    return;
  }

  try {
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: googleClientId,
        client_secret: googleClientSecret,
        redirect_uri: googleRedirectUri,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(10000),
    });
    const tokenResult = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenResult.access_token) {
      throw new Error(tokenResult.error_description || "Google did not return an access token.");
    }

    youtubeTokens = {
      accessToken: tokenResult.access_token,
      refreshToken: tokenResult.refresh_token || youtubeTokens?.refreshToken || null,
      expiresAt: Date.now() + (Number(tokenResult.expires_in) || 3600) * 1000,
    };
    io.emit("youtube:auth-status", { connected: true, configured: true, message: "YouTube account connected." });
    response.redirect("/dashboard?youtube=connected");
  } catch (callbackError) {
    io.emit("youtube:auth-status", {
      connected: false,
      configured: true,
      message: `Google authorization failed: ${callbackError.message}`,
    });
    response.redirect("/dashboard?youtube=error");
  }
});

function processChatMessage(message) {
  if (!chatState) return;
  const snippet = message.snippet || {};
  const author = message.authorDetails || {};
  const name = String(author.displayName || "A viewer").slice(0, 60);
  const viewerId = String(author.channelId || name);
  const superChat = snippet.type === "superChatEvent" && Boolean(snippet.superChatDetails);
  const typedCommand = snippet.textMessageDetails?.messageText?.trim().toLowerCase()
    .match(/^!(confetti|fire|hearts|snow|boom|shake|amen|praise|pray|prayer|singing|worship|testimony|celebration|dedication|pastor|preaching|ministering|announcement|jubilation|offering|donation|tongues|newyear)$/)?.[1];
  const command = typedCommand === "pray" ? "prayer" : typedCommand;

  if (superChat) {
    const effect = command || settings.superChatEffect;
    if (settings.enabled[effect]) triggerEffect(effect, { name, superChat: true });
    return;
  }
  if (!command || !settings.enabled[command]) return;

  const now = Date.now();
  const viewerLastEffect = viewerEffectAt.get(viewerId) || 0;
  if (
    now - globalEffectAt < settings.globalCooldown * 1000 ||
    now - viewerLastEffect < settings.viewerCooldown * 1000
  ) return;
  globalEffectAt = now;
  viewerEffectAt.set(viewerId, now);
  triggerEffect(command, { name });
  if (viewerEffectAt.size > 2000) {
    const cutoff = now - Math.max(settings.viewerCooldown * 1000, 60000);
    for (const [id, timestamp] of viewerEffectAt) if (timestamp < cutoff) viewerEffectAt.delete(id);
  }
}

function chatStatus(status, message = "") {
  chatState?.owner.emit("chat:status", { status, message });
}

function stopChat(owner) {
  if (!chatState || (owner && chatState.owner !== owner)) return;
  clearTimeout(chatState.timer);
  chatState.stopped = true;
  chatState = null;
  io.emit("chat:status", { status: "disconnected", message: "Chat disconnected." });
}

async function pollChat(state, pageToken) {
  if (chatState !== state || state.stopped) return;
  try {
    const result = await youtubeGet("liveChat/messages", {
      part: "snippet,authorDetails",
      liveChatId: state.liveChatId,
      pageToken,
    });
    if (!state.skipFirstPage) {
      state.skipFirstPage = true;
      chatStatus("connected", "Connected. Skipped messages already in chat.");
    } else {
      for (const message of result.items || []) processChatMessage(message);
      chatStatus("connected", "Connected to live chat.");
    }
    state.failures = 0;
    state.pageToken = result.nextPageToken || state.pageToken;
    const interval = Math.min(Math.max(Number(result.pollingIntervalMillis) || 5000, 1000), 120000);
    state.timer = setTimeout(() => pollChat(state, state.pageToken), interval);
  } catch (error) {
    if (chatState !== state || state.stopped) return;
    chatStatus("error", `YouTube chat error: ${error.message}`);
    if (["keyInvalid", "accessNotConfigured", "quotaExceeded", "liveChatNotFound", "liveChatEnded", "youtubeAuthRequired"].includes(error.reason)) {
      state.stopped = true;
      chatState = null;
      state.owner.emit("chat:status", {
        status: "error",
        message: `Chat disconnected: ${error.message}`,
      });
      return;
    }
    state.failures += 1;
    const backoff = Math.min(5000 * (2 ** Math.min(state.failures, 4)), 60000);
    const delay = Math.max(error.retryAfterMillis || 0, backoff);
    state.timer = setTimeout(() => pollChat(state, state.pageToken), delay);
  }
}

function startChat(socket, input = {}, acknowledge = () => {}) {
  if (!isAuthorized(socket)) {
    acknowledge({ ok: false, error: "Sign in before connecting chat." });
    return;
  }
  const { streamUrl } = input && typeof input === "object" && !Array.isArray(input)
    ? input
    : {};
  const videoId = typeof streamUrl === "string" ? videoIdFromUrl(streamUrl.trim()) : null;
  if (!videoId) {
    acknowledge({ ok: false, error: "Enter a valid YouTube stream URL." });
    return;
  }
  if (!youtubeTokens) {
    acknowledge({ ok: false, error: "Connect your YouTube account with Google before connecting chat." });
    return;
  }
  if (chatState && chatState.owner !== socket) {
    acknowledge({ ok: false, error: "Chat is already connected from another dashboard." });
    return;
  }
  stopChat();
  const state = {
    owner: socket,
    videoId,
    liveChatId: null,
    pageToken: "",
    skipFirstPage: false,
    failures: 0,
    stopped: false,
    timer: null,
  };
  chatState = state;
  acknowledge({ ok: true });
  chatStatus("connecting", "Finding the active live chat…");
  youtubeGet("videos", { part: "liveStreamingDetails", id: videoId })
    .then((result) => {
      if (chatState !== state) return;
      const liveChatId = result.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
      if (!liveChatId) throw new Error("No active live chat found. Start the stream and try again.");
      state.liveChatId = liveChatId;
      return pollChat(state, "");
    })
    .catch((error) => {
      if (chatState === state) chatStatus("error", `Could not connect to YouTube: ${error.message}`);
    });
}

app.get("/", (_request, response) => response.redirect("/studio"));
app.get("/healthz", (_request, response) => response.json({ status: "ok" }));
app.get("/studio", (_request, response) => {
  response.set("Cache-Control", "no-store");
  response.sendFile(path.join(publicDirectory, "studio.html"));
});
app.get("/dashboard", (_request, response) => {
  response.set("Cache-Control", "no-store");
  response.sendFile(path.join(publicDirectory, "dashboard.html"));
});
app.use(express.static(publicDirectory, { maxAge: 0 }));

function finishStream(stream, terminate = false) {
  if (!stream || stream.stopping) return;
  stream.stopping = true;

  if (terminate) {
    stream.process.kill("SIGTERM");
    const timeout = setTimeout(() => stream.process.kill("SIGKILL"), 5000);
    timeout.unref();
  } else {
    stream.process.stdin.end();
    const timeout = setTimeout(() => stream.process.kill("SIGTERM"), 10000);
    timeout.unref();
  }
}

io.on("connection", (socket) => {
  const sessionToken = socket.handshake.auth?.token;
  if (typeof sessionToken === "string" && sessions.has(sessionToken)) {
    socket.data.sessionToken = sessionToken;
  } else if (localOpenAccess) {
    socket.data.sessionToken = localSessionToken;
  }
  socket.emit("auth:state", {
    required: true,
    authenticated: isAuthorized(socket),
    configured: Boolean(appPassword) || localOpenAccess,
  });

  socket.on("auth:login", (password, acknowledge = () => {}) => {
    const supplied = Buffer.from(typeof password === "string" ? password : "");
    const expected = Buffer.from(appPassword);
    if (!appPassword || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      acknowledge({
        ok: false,
        error: appPassword ? "Incorrect dashboard password." : "APP_PASSWORD is not set on the server. Add it in Render, or in the .env file when running locally, then restart.",
      });
      return;
    }
    const token = randomBytes(32).toString("hex");
    for (const [existingToken, expiresAt] of sessions) {
      if (expiresAt <= Date.now()) sessions.delete(existingToken);
    }
    sessions.set(token, Date.now() + 12 * 60 * 60 * 1000);
    socket.data.sessionToken = token;
    acknowledge({ ok: true, token });
    socket.emit("auth:state", { required: true, authenticated: true, configured: true });
  });

  socket.on("settings:update", (input, acknowledge = () => {}) => {
    if (!isAuthorized(socket)) {
      acknowledge({ ok: false, error: "Sign in to change settings." });
      return;
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      acknowledge({ ok: false, error: "Invalid settings payload." });
      return;
    }
    const updated = updateSettings(input);
    io.emit("settings:updated", updated);
    acknowledge({ ok: true, settings: updated });
  });

  socket.on("effect:test", (effect, acknowledge = () => {}) => {
    if (!isAuthorized(socket)) {
      acknowledge({ ok: false, error: "Sign in to test effects." });
      return;
    }
    if (!Object.hasOwn(settings.enabled, effect)) {
      acknowledge({ ok: false, error: "Unknown effect." });
      return;
    }
    broadcastEffect(effect, { name: "Test" });
    acknowledge({ ok: true });
  });

  socket.on("chat:start", (config, acknowledge) => startChat(socket, config, acknowledge));
  socket.on("youtube:authorize", (acknowledge) => beginYoutubeAuthorization(socket, acknowledge));
  socket.on("youtube:disconnect", (acknowledge = () => {}) => {
    if (!isAuthorized(socket)) {
      acknowledge({ ok: false, error: "Sign in before disconnecting YouTube." });
      return;
    }
    stopChat();
    const token = youtubeTokens?.refreshToken || youtubeTokens?.accessToken;
    youtubeTokens = null;
    io.emit("youtube:auth-status", {
      connected: false,
      configured: youtubeOAuthConfigured,
      message: "YouTube account disconnected.",
    });
    acknowledge({ ok: true });
    if (token) {
      fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
        signal: AbortSignal.timeout(10000),
      }).catch((error) => console.warn(`Could not revoke Google token: ${error.message}`));
    }
  });
  socket.on("chat:stop", () => {
    if (isAuthorized(socket)) stopChat(socket);
  });
  socket.on("studio:ready", () => {
    if (!isAuthorized(socket)) return;
    socket.emit("settings:updated", settings);
    socket.emit("overlay:updated", serviceOverlay);
    socket.emit("service:overlay-state", serviceOverlay);
    socket.emit("youtube:auth-status", {
      connected: Boolean(youtubeTokens),
      configured: youtubeOAuthConfigured,
    });
    socket.emit("stream:status", { status: activeStream ? "live" : "offline" });
  });

  socket.on("overlay:update", (input, acknowledge = () => {}) => {
    if (!isAuthorized(socket)) {
      acknowledge({ ok: false, error: "Sign in to update the service overlay." });
      return;
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      acknowledge({ ok: false, error: "Invalid overlay details." });
      return;
    }
    const title = typeof input.title === "string" ? input.title.trim().slice(0, 100) : "";
    const body = typeof input.body === "string" ? input.body.trim().slice(0, 280) : "";
    serviceOverlay = { title, body };
    io.emit("overlay:updated", serviceOverlay);
    io.emit("service:overlay-state", serviceOverlay);
    if (title || body) publishActivity("Service overlay updated");
    else publishActivity("Service overlay cleared");
    acknowledge({ ok: true, overlay: serviceOverlay });
  });

  socket.on("stream:start", (payload = {}, acknowledge = () => {}) => {
    if (!isAuthorized(socket)) {
      acknowledge({ ok: false, error: "Sign in before starting a stream." });
      return;
    }
    if (activeStream) {
      acknowledge({ ok: false, error: "A stream is already running." });
      return;
    }

    const streamKey = payload && typeof payload === "object" ? payload.streamKey : null;
    if (typeof streamKey !== "string" || !/^[A-Za-z0-9_-]{10,128}$/.test(streamKey)) {
      acknowledge({ ok: false, error: "Enter a valid YouTube stream key." });
      return;
    }

    const destination = `rtmp://a.rtmp.youtube.com/live2/${streamKey}`;
    const child = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "mp4",
        "-i",
        "pipe:0",
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-f",
        "flv",
        destination,
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );

    const stream = { owner: socket, process: child, stopping: false };
    activeStream = stream;

    // Writing after FFmpeg exits raises EPIPE; unhandled, it would crash the server.
    child.stdin.on("error", () => {});
    let ffmpegError = "";
    child.stderr.on("data", (data) => {
      const text = data.toString().replaceAll(streamKey, "[stream key]");
      console.error(`FFmpeg: ${text.trim()}`);
      ffmpegError = (ffmpegError + text).slice(-300);
    });

    child.once("spawn", () => {
      acknowledge({ ok: true });
      io.emit("stream:status", { status: "live" });
    });

    child.once("error", () => {
      if (activeStream === stream) activeStream = null;
      io.emit("stream:status", {
        status: "error",
        message: "Could not start FFmpeg. Check the server deployment.",
      });
      acknowledge({ ok: false, error: "Could not start FFmpeg." });
    });

    child.once("close", () => {
      if (activeStream === stream) activeStream = null;
      if (!stream.stopping) {
        io.emit("stream:status", {
          status: "error",
          message: `The relay to YouTube stopped. Check the stream key.${ffmpegError ? ` Details: ${ffmpegError.trim()}` : ""}`,
        });
      } else {
        io.emit("stream:status", { status: "offline" });
      }
    });
  });

  socket.on("stream:chunk", (chunk, acknowledge = () => {}) => {
    const stream = activeStream;
    if (
      !isAuthorized(socket) ||
      !stream ||
      stream.owner !== socket ||
      stream.stopping ||
      !Buffer.isBuffer(chunk) ||
      chunk.length === 0
    ) {
      acknowledge({ ok: false, error: "No active stream." });
      return;
    }

    if (stream.process.stdin.writableLength > 4 * 1024 * 1024) {
      acknowledge({ ok: false, error: "The stream relay is overloaded." });
      finishStream(stream, true);
      return;
    }

    if (stream.process.stdin.write(chunk)) {
      acknowledge({ ok: true });
      return;
    }

    stream.process.stdin.once("drain", () => acknowledge({ ok: true }));
  });

  socket.on("stream:stop", () => {
    if (activeStream?.owner === socket) finishStream(activeStream);
  });

  socket.on("disconnect", () => {
    if (activeStream?.owner === socket) finishStream(activeStream, true);
    stopChat(socket);
  });
});

server.listen(port, localOpenAccess ? "127.0.0.1" : "0.0.0.0", () => {
  console.log(`Live VFX listening on port ${port}`);
  if (localOpenAccess) console.log("No password set: open to this computer only.");
  else if (!appPassword) console.warn("APP_PASSWORD is unset; dashboard and stream controls are disabled.");
});
