const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "*");
  res.header("Access-Control-Allow-Headers", "*");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

async function download(url, dest) {
  const writer = fs.createWriteStream(dest);
  const response = await axios({
    url,
    method: "GET",
    responseType: "stream",
    timeout: 120000
  });
  response.data.pipe(writer);
  return new Promise((resolve, reject) => {
    writer.on("finish", resolve);
    writer.on("error", reject);
  });
}

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", args);
    let stderr = "";

    proc.stderr.on("data", d => stderr += d.toString());
    proc.on("close", code => {
      if (code === 0) resolve(stderr);
      else reject(new Error(stderr));
    });
    proc.on("error", reject);
  });
}

app.get("/", (req, res) => {
  res.json({ status: "ok", endpoint: "POST /merge" });
});

app.post("/merge", async (req, res) => {
  const id = uuid();
  const dir = path.join("/tmp", id);
  console.log(`[${id}] Start fast merge`);

  try {
    const { videos } = req.body;
    if (!Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array required" });
    }

    fs.mkdirSync(dir, { recursive: true });

    const files = [];
    for (let i = 0; i < videos.length; i++) {
      const file = path.join(dir, `v${i}.mp4`);
      await download(videos[i], file);
      files.push(file);
    }

    const listFile = path.join(dir, "list.txt");
    fs.writeFileSync(listFile, files.map(f => `file '${f}'`).join("\n"));

    const output = path.join(dir, "merged.mp4");

    await runFFmpeg([
      "-fflags", "+genpts",
      "-f", "concat",
      "-safe", "0",
      "-i", listFile,
      "-c", "copy",
      "-vsync", "0",
      "-avoid_negative_ts", "make_zero",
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
    console.error(`[${id}] Error`, err.message);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`⚡ Fast Video Merger on port ${PORT}`);
});

module.exports = app;
