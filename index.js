const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "20mb" }));

/* ---------------- FFmpeg runner ---------------- */
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", args, {
      stdio: ["ignore", "ignore", "pipe"]
    });

    let stderr = "";
    ff.stderr.on("data", d => stderr += d.toString());

    ff.on("close", code => {
      if (code === 0) resolve();
      else reject(new Error(stderr || "FFmpeg failed"));
    });

    ff.on("error", err => {
      reject(err);
    });
  });
}

/* ---------------- HEALTH ---------------- */
app.get("/", (_, res) => {
  res.json({ status: "ok", service: "FFmpeg Merge Only API" });
});

/* =================================================
   MERGE VIDEO ONLY (SAFE FOR MIXED RESOLUTIONS)
================================================= */
app.post("/merge-video", async (req, res) => {
  const jobId = uuid();
  const output = `/tmp/${jobId}.mp4`;

  try {
    const { videos } = req.body;

    if (!Array.isArray(videos) || videos.length < 1) {
      return res.status(400).json({ error: "videos array required" });
    }

    const args = ["-y", "-loglevel", "error"];

    // add inputs
    videos.forEach(v => args.push("-i", v));

    // MINIMAL compatibility fix (NO scale / NO crop)
    const normalize = videos
      .map((_, i) => `[${i}:v]format=yuv420p[v${i}]`)
      .join(";");

    const concatInputs = videos.map((_, i) => `[v${i}]`).join("");

    args.push(
      "-filter_complex",
      `${normalize};${concatInputs}concat=n=${videos.length}:v=1:a=0[v]`,
      "-map", "[v]",
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "40",
      "-pix_fmt", "yuv420p",
      "-threads", "8",
      "-movflags", "+faststart",
      output
    );

    await runFFmpeg(args);

    res.json({
      success: true,
      videoUrl: `/download/${jobId}`
    });

  } catch (err) {
    console.error("MERGE ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- DOWNLOAD ---------------- */
app.get("/download/:id", (req, res) => {
  const file = `/tmp/${req.params.id}.mp4`;
  if (!fs.existsSync(file)) return res.sendStatus(404);
  res.download(file);
});

/* ---------------- START ---------------- */
app.listen(PORT, () => {
  console.log(`🚀 FFmpeg Merge API running on port ${PORT}`);
});
