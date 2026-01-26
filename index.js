const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "50mb" }));
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "*");
  res.header("Access-Control-Allow-Headers", "*");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

/* ---------- DOWNLOAD ---------- */
async function download(url, dest) {
  const writer = fs.createWriteStream(dest);
  const response = await axios({
    url,
    method: "GET",
    responseType: "stream",
    timeout: 120000,
  });
  response.data.pipe(writer);
  return new Promise((resolve, reject) => {
    writer.on("finish", resolve);
    writer.on("error", reject);
  });
}

/* ---------- FFMPEG ---------- */
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", args);
    let stderr = "";

    proc.stderr.on("data", d => (stderr += d.toString()));
    proc.on("close", code => {
      if (code === 0) resolve();
      else reject(new Error(stderr));
    });
    proc.on("error", reject);
  });
}

/* ---------- HEALTH ---------- */
app.get("/", (req, res) => {
  res.json({ status: "ok", endpoint: "POST /merge" });
});

/* ---------- MERGE ---------- */
app.post("/merge", async (req, res) => {
  const id = uuid();
  const dir = path.join("/tmp", id);
  console.log(`[${id}] merge start`);

  try {
    const { videos } = req.body;
    if (!Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array required" });
    }

    fs.mkdirSync(dir, { recursive: true });

    /* download */
    const files = [];
    for (let i = 0; i < videos.length; i++) {
      const f = path.join(dir, `v${i}.mp4`);
      await download(videos[i], f);
      files.push(f);
    }

    /* concat list */
    const listFile = path.join(dir, "list.txt");
    fs.writeFileSync(listFile, files.map(f => `file '${f}'`).join("\n"));

    const output = path.join(dir, "merged.mp4");

    /* ---------- THE FIX ---------- */
    await runFFmpeg([
      "-y",
      "-f", "concat",
      "-safe", "0",
      "-i", listFile,

      // normalize everything (REQUIRED)
      "-vf", "scale=540:960:force_original_aspect_ratio=decrease,pad=540:960:(ow-iw)/2:(oh-ih)/2",
      "-r", "24",

      // HARD degrade = FAST
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "35",
      "-pix_fmt", "yuv420p",

      // audio safe even if missing
      "-c:a", "aac",
      "-b:a", "64k",
      "-ac", "1",

      "-movflags", "+faststart",
      "-shortest",
      output
    ]);

    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Disposition", `attachment; filename="merged.mp4"`);

    const stream = fs.createReadStream(output);
    stream.pipe(res);

    stream.on("end", () => {
      setTimeout(() => {
        fs.rmSync(dir, { recursive: true, force: true });
      }, 3000);
    });

  } catch (err) {
    console.error(`[${id}] error`, err.message);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    res.status(500).json({ error: err.message });
  }
});

/* ---------- START ---------- */
app.listen(PORT, () => {
  console.log(`⚡ Video merge service running on ${PORT}`);
});

module.exports = app;
