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
      if (code === 0) return resolve();
      reject(new Error(stderr || "FFmpeg failed"));
    });
  });
}

/* ---------------- Routes ---------------- */

app.get("/", (_, res) => {
  res.json({ status: "ok", service: "FFmpeg Merge API (Resolution Safe)" });
});

app.post("/merge", async (req, res) => {
  const jobId = uuid();
  const output = `/tmp/${jobId}.mp4`;

  try {
    const { videos, audioUrl } = req.body;

    if (!Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array required" });
    }

    if (!audioUrl) {
      return res.status(400).json({ error: "audioUrl required" });
    }

    if (videos.length > 10) {
      return res.status(400).json({ error: "Max 10 videos allowed" });
    }

    /* ---------- FFmpeg args ---------- */
    const args = [
      "-y",
      "-loglevel", "error"
    ];

    // Add video inputs
    videos.forEach(v => args.push("-i", v));

    // Add audio input
    args.push("-i", audioUrl);

    /* ---------- Build filter_complex ---------- */

    const filters = [];

    videos.forEach((_, i) => {
      filters.push(
        `[${i}:v]` +
        `scale=1080:1920:force_original_aspect_ratio=increase,` +
        `crop=1080:1920,` +
        `setsar=1` +
        `[v${i}]`
      );
    });

    const concatInputs = videos.map((_, i) => `[v${i}]`).join("");

    filters.push(
      `${concatInputs}concat=n=${videos.length}:v=1:a=0[v]`
    );

    const filterComplex = filters.join(";");

    /* ---------- Output ---------- */
    args.push(
      "-filter_complex", filterComplex,
      "-map", "[v]",
      "-map", `${videos.length}:a?`,
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "28",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      "-c:a", "aac",
      "-b:a", "128k",
      "-shortest",
      "-threads", "8",
      output
    );

    await runFFmpeg(args);

    res.json({
      success: true,
      jobId,
      downloadUrl: `/download/${jobId}`
    });

  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* ---------------- Download ---------------- */

app.get("/download/:id", (req, res) => {
  const file = `/tmp/${req.params.id}.mp4`;
  if (!fs.existsSync(file)) return res.sendStatus(404);
  res.download(file, "short.mp4");
});

/* ---------------- Start ---------------- */

app.listen(PORT, () => {
  console.log(`🚀 FFmpeg Merge API (Resolution Safe) running on ${PORT}`);
});
