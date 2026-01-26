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

// Download helper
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

// FFmpeg spawn
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", args);
    let stderr = "";
    
    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });
    
    proc.on("close", (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`FFmpeg failed: ${code}`));
    });
    
    proc.on("error", reject);
  });
}

// Health
app.get("/", (req, res) => {
  res.json({ status: "ok", endpoint: "POST /merge" });
});

// FAST MERGE - Just concatenate, no processing
app.post("/merge", async (req, res) => {
  const id = uuid();
  const dir = path.join("/tmp", id);
  
  console.log(`[${id}] Start fast merge`);

  try {
    const { videos } = req.body;

    if (!videos || !Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array required" });
    }

    fs.mkdirSync(dir, { recursive: true });

    // Download all videos
    console.log(`[${id}] Downloading ${videos.length} videos...`);
    const files = [];
    
    for (let i = 0; i < videos.length; i++) {
      const file = path.join(dir, `v${i}.mp4`);
      await download(videos[i], file);
      files.push(file);
      console.log(`[${id}] ${i+1}/${videos.length} done`);
    }

    // Create concat list
    const listFile = path.join(dir, "list.txt");
    const listContent = files.map(f => `file '${f}'`).join("\n");
    fs.writeFileSync(listFile, listContent);

    // FAST MERGE - just copy streams, no re-encoding
    const output = path.join(dir, "merged.mp4");
    
    console.log(`[${id}] Merging (fast mode)...`);
    
    await runFFmpeg([
      "-f", "concat",
      "-safe", "0",
      "-i", listFile,
      "-c", "copy",  // ← THIS MAKES IT SUPER FAST!
      output
    ]);

    const stats = fs.statSync(output);
    console.log(`[${id}] Done! ${(stats.size/1024/1024).toFixed(2)} MB`);

    // Send response
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Disposition", `attachment; filename="merged.mp4"`);
    
    const stream = fs.createReadStream(output);
    stream.pipe(res);
    
    stream.on("end", () => {
      setTimeout(() => {
        fs.rmSync(dir, { recursive: true, force: true });
      }, 3000);
    });

  } catch (error) {
    console.error(`[${id}] Error:`, error.message);
    
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
    
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`⚡ Fast Video Merger on port ${PORT}`);
});

module.exports = app;