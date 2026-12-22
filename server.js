const express = require("express");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5 * 1024 * 1024,
});
const port = Number(process.env.PORT) || 3000;
const publicDirectory = path.join(__dirname, "public");
let activeStream = null;

app.get("/", (_request, response) => response.redirect("/studio"));
app.get("/healthz", (_request, response) => response.json({ status: "ok" }));
app.get("/studio", (_request, response) => {
  response.set("Cache-Control", "no-store");
  response.sendFile(path.join(publicDirectory, "studio.html"));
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
  socket.on("stream:start", ({ streamKey } = {}, acknowledge = () => {}) => {
    if (activeStream) {
      acknowledge({ ok: false, error: "A stream is already running." });
      return;
    }

    if (
      typeof streamKey !== "string" ||
      !/^[A-Za-z0-9_-]{10,128}$/.test(streamKey)
    ) {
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
      { stdio: ["pipe", "ignore", "ignore"] },
    );

    const stream = { owner: socket, process: child, stopping: false };
    activeStream = stream;

    child.once("spawn", () => {
      acknowledge({ ok: true });
      socket.emit("stream:status", { status: "live" });
    });

    child.once("error", () => {
      if (activeStream === stream) activeStream = null;
      socket.emit("stream:status", {
        status: "error",
        message: "Could not start FFmpeg. Check the server deployment.",
      });
      acknowledge({ ok: false, error: "Could not start FFmpeg." });
    });

    child.once("close", () => {
      if (activeStream === stream) activeStream = null;
      if (!stream.stopping) {
        socket.emit("stream:status", {
          status: "error",
          message: "The FFmpeg relay stopped unexpectedly.",
        });
      }
    });
  });

  socket.on("stream:chunk", (chunk, acknowledge = () => {}) => {
    const stream = activeStream;
    if (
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
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Live VFX listening on port ${port}`);
});
