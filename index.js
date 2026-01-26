const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "50mb" }));

/* ---------------- FFmpeg runner ---------------- */
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    ff.stderr.on("data", d => stderr += d.toString());
    ff.on("close", code => {
      if (code === 0) resolve();
      else reject(new Error(stderr || "FFmpeg failed"));
    });
  });
}

/* ---------------- HEALTH ---------------- */
app.get("/", (_, res) => {
  res.json({ status: "ok", service: "FFmpeg Modular API" });
});


// =======================================================
// 1️⃣ VIDEO MERGE ONLY (NO AUDIO, NO CAPTIONS)
// =======================================================
app.post("/merge-video", async (req, res) => {
  const jobId = uuid();
  const out = `/tmp/${jobId}_video.mp4`;

  try {
    const { videos } = req.body;

    if (!Array.isArray(videos) || videos.length < 1) {
      return res.status(400).json({ error: "videos array required" });
    }

    const args = ["-y", "-loglevel", "error"];

    videos.forEach(v => args.push("-i", v));

    // normalize EACH input first
    const filters = [];
    videos.forEach((_, i) => {
      filters.push(
        `[${i}:v]` +
        `scale=1080:1920:force_original_aspect_ratio=increase,` +
        `crop=1080:1920,setsar=1` +
        `[v${i}]`
      );
    });

    const concatInputs = videos.map((_, i) => `[v${i}]`).join("");
    filters.push(`${concatInputs}concat=n=${videos.length}:v=1:a=0[v]`);

    args.push(
      "-filter_complex", filters.join(";"),
      "-map", "[v]",
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "28",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      "-threads", "8",
      out
    );

    await runFFmpeg(args);

    res.json({
      success: true,
      videoUrl: `/download/${jobId}_video`
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// =======================================================
// 2️⃣ AUDIO MERGE ONLY (NO VIDEO RE-ENCODE)
// =======================================================
app.post("/merge-audio", async (req, res) => {
  const jobId = uuid();
  const out = `/tmp/${jobId}_audio.mp4`;

  try {
    const { videoUrl, audioUrl } = req.body;

    if (!videoUrl || !audioUrl) {
      return res.status(400).json({ error: "videoUrl and audioUrl required" });
    }

    const args = [
      "-y",
      "-loglevel", "error",
      "-i", videoUrl,
      "-i", audioUrl,
      "-map", "0:v:0",
      "-map", "1:a:0",
      "-c:v", "copy",
      "-c:a", "aac",
      "-b:a", "128k",
      "-shortest",
      out
    ];

    await runFFmpeg(args);

    res.json({
      success: true,
      videoUrl: `/download/${jobId}_audio`
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// =======================================================
// 3️⃣ CAPTIONS ONLY (LAST STEP)
// =======================================================
app.post("/add-captions", async (req, res) => {
  const jobId = uuid();
  const out = `/tmp/${jobId}_final.mp4`;

  try {
    const { videoUrl, captions } = req.body;

    if (!videoUrl || !captions) {
      return res.status(400).json({ error: "videoUrl and captions required" });
    }

    const drawtext = captions
      .split(" ")
      .map((w, i) =>
        `drawtext=text='${w}':enable='between(t,${i * 0.6},${(i + 1) * 0.6})':` +
        `x=(w-text_w)/2:y=h-220:fontsize=64:fontcolor=white:` +
        `box=1:boxcolor=black@0.6`
      )
      .join(",");

    const args = [
      "-y",
      "-loglevel", "error",
      "-i", videoUrl,
      "-vf", drawtext,
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "23",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      "-threads", "8",
      out
    ];

    await runFFmpeg(args);

    res.json({
      success: true,
      videoUrl: `/download/${jobId}_final`
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// =======================================================
// DOWNLOAD
// =======================================================
app.get("/download/:id", (req, res) => {
  const file = `/tmp/${req.params.id}.mp4`;
  if (!fs.existsSync(file)) return res.sendStatus(404);
  res.download(file);
});


app.listen(PORT, () => {
  console.log(`🚀 FFmpeg Modular API running on ${PORT}`);
});
