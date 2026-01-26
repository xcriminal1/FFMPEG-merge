const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

process.env.PATH += ":/usr/bin:/bin:/nix/store";

app.use(express.json({ limit: "100mb" }));

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "*");
  res.header("Access-Control-Allow-Headers", "*");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

// ---------- Helpers ----------

// Download file
async function download(url, dest) {
  const writer = fs.createWriteStream(dest);

  const response = await axios({
    url,
    method: "GET",
    responseType: "stream",
    timeout: 120000,
    maxRedirects: 10,
    validateStatus: s => s >= 200 && s < 300
  });

  response.data.pipe(writer);

  return new Promise((resolve, reject) => {
    writer.on("finish", resolve);
    writer.on("error", reject);
  });
}

// Run FFmpeg
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn("ffmpeg", args, { stdio: "pipe" });

    let stderr = "";
    ffmpeg.stderr.on("data", d => stderr += d.toString());

    ffmpeg.on("close", code => {
      if (code === 0) resolve(stderr);
      else reject(new Error(stderr));
    });

    ffmpeg.on("error", err => {
      reject(new Error("FFmpeg spawn error: " + err.message));
    });
  });
}

// Get video duration
function getDuration(file) {
  return new Promise((resolve, reject) => {
    const ffprobe = spawn("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      file
    ]);

    let out = "";
    ffprobe.stdout.on("data", d => out += d);
    ffprobe.on("close", () => resolve(parseFloat(out)));
    ffprobe.on("error", reject);
  });
}

// Word-by-word captions
function buildWordCaptions(text, duration) {
  if (!text) return "null";

  const words = text.split(" ");
  const perWord = duration / words.length;

  return words.map((w, i) => {
    const start = (i * perWord).toFixed(2);
    const end = ((i + 1) * perWord).toFixed(2);

    return `drawtext=text='${w}':enable='between(t,${start},${end})':` +
      `x=(w-text_w)/2:y=h-300:` +
      `fontsize=72:fontcolor=white:` +
      `box=1:boxcolor=black@0.6`;
  }).join(",");
}

// Cleanup
function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

// ---------- Routes ----------

// Health
app.get("/", (req, res) => {
  res.json({ status: "ok", service: "FFmpeg Merge API" });
});

// Merge endpoint
app.post("/merge", async (req, res) => {
  const id = uuid();
  const dir = path.join("/tmp", id);

  try {
    const { videos, audioUrl, captions } = req.body;

    if (!Array.isArray(videos) || videos.length < 1) {
      return res.status(400).json({ error: "videos array required" });
    }
    if (!audioUrl) {
      return res.status(400).json({ error: "audioUrl required" });
    }

    fs.mkdirSync(dir, { recursive: true });

    // Download videos
    const videoFiles = [];
    for (let i = 0; i < videos.length; i++) {
      const vPath = path.join(dir, `video_${i}.mp4`);
      await download(videos[i], vPath);
      videoFiles.push(vPath);
    }

    // Create concat list
    const listPath = path.join(dir, "list.txt");
    fs.writeFileSync(
      listPath,
      videoFiles.map(f => `file '${f}'`).join("\n")
    );

    // Merge videos (no audio)
    const mergedPath = path.join(dir, "merged.mp4");
    await runFFmpeg([
      "-y",
      "-f", "concat",
      "-safe", "0",
      "-i", listPath,
      "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-an",
      "-threads", "1",
      mergedPath
    ]);

    // Download audio
    const audioPath = path.join(dir, "audio.mp3");
    await download(audioUrl, audioPath);

    const audioSize = fs.statSync(audioPath).size;
    if (audioSize < 10000) {
      throw new Error("Invalid audio file (likely Google Drive HTML)");
    }

    // Caption timing
    const duration = await getDuration(mergedPath);
    const captionFilter = buildWordCaptions(captions || "", duration);

    // Final render (video + audio + captions)
    const finalPath = path.join(dir, "final.mp4");
    await runFFmpeg([
      "-y",
      "-i", mergedPath,
      "-i", audioPath,
      "-map", "0:v:0",
      "-map", "1:a:0",
      "-vf", captionFilter,
      "-c:v", "libx264",
      "-preset", "fast",
      "-crf", "23",
      "-c:a", "aac",
      "-b:a", "128k",
      "-shortest",
      "-threads", "1",
      finalPath
    ]);

    res.json({
      success: true,
      id,
      clips: videos.length,
      downloadUrl: `/download/${id}`
    });

  } catch (err) {
    cleanup(dir);
    res.status(500).json({
      success: false,
      error: err.message,
      id
    });
  }
});

// Download endpoint
app.get("/download/:id", (req, res) => {
  const file = path.join("/tmp", req.params.id, "final.mp4");
  if (!fs.existsSync(file)) return res.sendStatus(404);
  res.download(file, "short.mp4");
});

// Start server
app.listen(PORT, () => {
  console.log(`🎬 FFmpeg Merge API running on port ${PORT}`);
});

module.exports = app;
