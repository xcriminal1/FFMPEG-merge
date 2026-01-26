const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "50mb" }));

/* -------------------- FFmpeg runner -------------------- */
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";

    ff.stderr.on("data", d => (stderr += d.toString()));

    ff.on("close", code => {
      if (code === 0) return resolve();
      reject(new Error(stderr || "FFmpeg failed"));
    });
  });
}

/* -------------------- Routes -------------------- */

app.get("/", (_, res) => {
  res.json({ status: "ok", service: "FFmpeg Ultra-Fast Merge API" });
});

app.post("/merge", async (req, res) => {
  const jobId = uuid();
  const outputFile = `/tmp/${jobId}.mp4`;

  try {
    const { videos, audioUrl } = req.body;

    /* ---------- Validation ---------- */
    if (!Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array is required" });
    }

    if (videos.length > 8) {
      return res.status(400).json({ error: "Too many videos (max 8)" });
    }

    if (!audioUrl) {
      return res.status(400).json({ error: "audioUrl is required" });
    }

    /* ---------- Build FFmpeg args ---------- */
    const args = [
      "-y",
      "-loglevel", "error",
      "-fflags", "+genpts"
    ];

    // Video inputs
    videos.forEach(url => args.push("-i", url));

    // Audio input
    args.push("-i", audioUrl);

    /* ---------- Filter graph ---------- */
    const videoInputs = videos.map((_, i) => `[${i}:v]`).join("");

    const filter =
      `${videoInputs}` +
      `concat=n=${videos.length}:v=1:a=0,` +
      `scale=1080:1920:force_original_aspect_ratio=increase,` +
      `crop=1080:1920[v]`;

    /* ---------- Output mapping ---------- */
    args.push(
      "-filter_complex", filter,
      "-map", "[v]",
      "-map", `${videos.length}:a?`, // audio optional (SAFE)
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "28",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      "-c:a", "aac",
      "-b:a", "128k",
      "-shortest",
      "-threads", "8",
      outputFile
    );

    /* ---------- Run FFmpeg ---------- */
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

/* -------------------- Download -------------------- */

app.get("/download/:id", (req, res) => {
  const file = `/tmp/${req.params.id}.mp4`;
  if (!fs.existsSync(file)) return res.sendStatus(404);
  res.download(file, "short.mp4");
});

/* -------------------- Start -------------------- */

app.listen(PORT, () => {
  console.log(`⚡ FFmpeg Ultra-Fast API running on port ${PORT}`);
});
