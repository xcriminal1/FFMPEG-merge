const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

process.env.PATH += ":/usr/bin:/bin:/nix/store";

app.use(express.json({ limit: "150mb" }));

// ------------------ Helpers ------------------

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let err = "";
    p.stderr.on("data", d => err += d.toString());
    p.on("close", c => c === 0 ? resolve() : reject(new Error(err)));
  });
}

async function download(url, dest) {
  const res = await axios({ url, responseType: "stream", timeout: 120000 });
  const w = fs.createWriteStream(dest);
  res.data.pipe(w);
  return new Promise((r, j) => {
    w.on("finish", r);
    w.on("error", j);
  });
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

function buildCaptions(text, duration) {
  if (!text) return null;
  const words = text.split(" ");
  const step = duration / words.length;

  return words.map((w, i) =>
    `drawtext=text='${w}':enable='between(t,${(i*step).toFixed(2)},${((i+1)*step).toFixed(2)})':` +
    `x=(w-text_w)/2:y=h-260:fontsize=64:fontcolor=white:box=1:boxcolor=black@0.6`
  ).join(",");
}

function getDuration(file) {
  return new Promise((resolve) => {
    const p = spawn("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=nk=1:nw=1",
      file
    ]);
    let out = "";
    p.stdout.on("data", d => out += d);
    p.on("close", () => resolve(parseFloat(out)));
  });
}

// ------------------ Routes ------------------

app.get("/", (_, res) => {
  res.json({ status: "ok", service: "FFmpeg Lightweight Merge API" });
});

app.post("/merge", async (req, res) => {
  const id = uuid();
  const dir = path.join("/tmp", id);

  try {
    const { videos, audioUrl, captions } = req.body;

    if (!Array.isArray(videos) || videos.length === 0)
      return res.status(400).json({ error: "videos array required" });

    if (!audioUrl)
      return res.status(400).json({ error: "audioUrl required" });

    fs.mkdirSync(dir, { recursive: true });

    // ---- Download videos
    const videoFiles = [];
    for (let i = 0; i < videos.length; i++) {
      const p = path.join(dir, `v${i}.mp4`);
      await download(videos[i], p);
      videoFiles.push(p);
    }

    // ---- Concat list
    const list = path.join(dir, "list.txt");
    fs.writeFileSync(list, videoFiles.map(v => `file '${v}'`).join("\n"));

    // ---- Lightweight merge (NO SCALE, NO AUDIO)
    const merged = path.join(dir, "merged.mp4");
    await run("ffmpeg", [
      "-y",
      "-f", "concat",
      "-safe", "0",
      "-i", list,
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "28",
      "-an",
      "-threads", "1",
      merged
    ]);

    // ---- Download audio
    const audio = path.join(dir, "audio.mp3");
    await download(audioUrl, audio);
    if (fs.statSync(audio).size < 10000)
      throw new Error("Invalid audio file");

    // ---- Captions timing
    const duration = await getDuration(merged);
    const captionFilter = buildCaptions(captions, duration);

    // ---- FINAL render (ONLY place we scale + encode)
    const final = path.join(dir, "final.mp4");
    await run("ffmpeg", [
      "-y",
      "-i", merged,
      "-i", audio,
      "-map", "0:v:0",
      "-map", "1:a:0",
      "-vf", captionFilter || "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "23",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      "-c:a", "aac",
      "-b:a", "128k",
      "-shortest",
      "-threads", "1",
      final
    ]);

    res.json({
      success: true,
      id,
      clips: videos.length,
      downloadUrl: `/download/${id}`
    });

  } catch (e) {
    cleanup(dir);
    res.status(500).json({ error: e.message, id });
  }
});

app.get("/download/:id", (req, res) => {
  const file = path.join("/tmp", req.params.id, "final.mp4");
  if (!fs.existsSync(file)) return res.sendStatus(404);
  res.download(file, "short.mp4");
});

// ------------------

app.listen(PORT, () => {
  console.log(`🎬 FFmpeg lightweight API running on ${PORT}`);
});
