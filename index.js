const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "50mb" }));

/* ---------- FFmpeg runner ---------- */
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", args);
    let err = "";
    ff.stderr.on("data", d => err += d.toString());
    ff.on("close", c => c === 0 ? resolve() : reject(new Error(err)));
  });
}

/* ---------- API ---------- */

app.get("/", (_, res) => {
  res.json({ status: "ok", service: "FFmpeg Ultra Fast Merge API" });
});

app.post("/merge", async (req, res) => {
  const id = uuid();
  const output = `/tmp/${id}.mp4`;

  try {
    const { videos, audioUrl } = req.body;

    if (!Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array required" });
    }
    if (!audioUrl) {
      return res.status(400).json({ error: "audioUrl required" });
    }

    /* ---------- Build FFmpeg args ---------- */

    const args = [
      "-y",
      "-loglevel", "error",
      "-fflags", "+genpts"
    ];

    // Add video inputs
    videos.forEach(v => args.push("-i", v));

    // Add audio input
    args.push("-i", audioUrl);

    // Build concat filter
    const videoInputs = videos.map((_, i) => `[${i}:v]`).join("");
    const filter = `
      ${videoInputs}
      concat=n=${videos.length}:v=1:a=0,
      scale=1080:1920:force_original_aspect_ratio=increase,
      crop=1080:1920
    `.replace(/\s+/g, "");

    args.push(
      "-filter_complex", filter,
      "-map", "[v]",
      "-map", `${videos.length}:a`,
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
      downloadUrl: `/download/${id}`
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/download/:id", (req, res) => {
  const file = `/tmp/${req.params.id}.mp4`;
  if (!fs.existsSync(file)) return res.sendStatus(404);
  res.download(file, "short.mp4");
});

app.listen(PORT, () => {
  console.log(`⚡ FFmpeg Ultra-Fast API running on port ${PORT}`);
});
