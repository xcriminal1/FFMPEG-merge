const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "50mb" }));

async function download(url, dest) {
  const res = await axios({ url, method: "GET", responseType: "stream" });
  const w = fs.createWriteStream(dest);
  res.data.pipe(w);
  return new Promise((r, e) => {
    w.on("finish", r);
    w.on("error", e);
  });
}

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", d => err += d.toString());
    p.on("close", c => c === 0 ? resolve() : reject(err));
    p.on("error", reject);
  });
}

app.post("/merge", async (req, res) => {
  const id = uuid();
  const dir = `/tmp/${id}`;
  fs.mkdirSync(dir, { recursive: true });

  try {
    const { videos } = req.body;
    if (!Array.isArray(videos) || !videos.length)
      return res.status(400).json({ error: "videos required" });

    const inputs = [];
    for (let i = 0; i < videos.length; i++) {
      const p = `${dir}/v${i}.mp4`;
      await download(videos[i], p);
      inputs.push(p);
    }

    const output = `${dir}/merged.mp4`;

    const filter =
      inputs.map((_, i) => `[${i}:v]`).join("") +
      `concat=n=${inputs.length}:v=1:a=0,` +
      `scale=360:640:force_original_aspect_ratio=decrease,` +
      `pad=360:640:(ow-iw)/2:(oh-ih)/2,` +
      `fps=15,setpts=N/FRAME_RATE/TB`;

    const args = [
      ...inputs.flatMap(v => ["-i", v]),
      "-filter_complex", filter,
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "40",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      "-threads", "0",
      output
    ];

    await runFFmpeg(args);

    res.setHeader("Content-Type", "video/mp4");
    fs.createReadStream(output).pipe(res);

  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "merge failed", detail: e.toString() });
  }
});

app.listen(PORT, () =>
  console.log("⚡ ULTRA FAST video merge running")
);
