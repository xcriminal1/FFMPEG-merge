const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "100mb" }));

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "*");
  res.header("Access-Control-Allow-Headers", "*");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

// Download file
async function download(url, dest) {
  const writer = fs.createWriteStream(dest);
  const response = await axios({
    url,
    method: "GET",
    responseType: "stream",
    timeout: 120000,
    maxRedirects: 10
  });
  response.data.pipe(writer);
  return new Promise((resolve, reject) => {
    writer.on("finish", resolve);
    writer.on("error", reject);
  });
}

// Run FFmpeg using spawn (no shell escaping issues)
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn("ffmpeg", args);
    
    let stderr = "";
    
    ffmpeg.stderr.on("data", (data) => {
      stderr += data.toString();
    });
    
    ffmpeg.on("close", (code) => {
      if (code === 0) {
        resolve(stderr);
      } else {
        reject(new Error(`FFmpeg failed with code ${code}\n${stderr}`));
      }
    });
    
    ffmpeg.on("error", (err) => {
      reject(new Error(`FFmpeg spawn error: ${err.message}`));
    });
  });
}

// Clean up
async function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    console.error("Cleanup error:", e.message);
  }
}

// Health
app.get("/", (req, res) => {
  res.json({ 
    status: "ok", 
    service: "Video Merger",
    endpoint: "POST /merge"
  });
});

// Main endpoint
app.post("/merge", async (req, res) => {
  const id = uuid();
  const dir = path.join("/tmp", id);
  
  console.log(`[${id}] START`);

  try {
    const { videos, audioUrl } = req.body;

    if (!videos || !Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array required" });
    }
    if (!audioUrl) {
      return res.status(400).json({ error: "audioUrl required" });
    }

    // Create work directory
    fs.mkdirSync(dir, { recursive: true });

    // Download videos
    console.log(`[${id}] Downloading ${videos.length} videos...`);
    const vFiles = [];
    for (let i = 0; i < videos.length; i++) {
      const vPath = path.join(dir, `video${i}.mp4`);
      await download(videos[i], vPath);
      vFiles.push(vPath);
      console.log(`[${id}] Downloaded ${i+1}/${videos.length}`);
    }

    // Concat videos
    console.log(`[${id}] Merging videos...`);
    const listPath = path.join(dir, "list.txt");
    const listContent = vFiles.map(f => `file '${f}'`).join("\n");
    fs.writeFileSync(listPath, listContent);

    const mergedPath = path.join(dir, "merged.mp4");
    
    await runFFmpeg([
      "-y",
      "-f", "concat",
      "-safe", "0",
      "-i", listPath,
      "-c", "copy",
      mergedPath
    ]);
    
    console.log(`[${id}] Videos merged`);

    // Download audio
    console.log(`[${id}] Downloading audio...`);
    const audioPath = path.join(dir, "audio.mp3");
    await download(audioUrl, audioPath);
    console.log(`[${id}] Audio downloaded`);

    // Final render
    console.log(`[${id}] Creating final video...`);
    const finalPath = path.join(dir, "final.mp4");

    await runFFmpeg([
      "-y",
      "-i", mergedPath,
      "-i", audioPath,
      "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
      "-c:v", "libx264",
      "-preset", "fast",
      "-crf", "23",
      "-c:a", "aac",
      "-b:a", "128k",
      "-shortest",
      finalPath
    ]);

    // Check output
    const stats = fs.statSync(finalPath);
    console.log(`[${id}] SUCCESS - ${(stats.size/1024/1024).toFixed(2)} MB\n`);

    // Send file
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Disposition", `attachment; filename="short_${id}.mp4"`);
    
    const stream = fs.createReadStream(finalPath);
    stream.pipe(res);
    
    stream.on("end", () => {
      setTimeout(() => cleanup(dir), 5000);
    });

  } catch (error) {
    console.error(`[${id}] ERROR:`, error.message);
    
    await cleanup(dir);
    
    res.status(500).json({
      error: "Merge failed",
      message: error.message,
      id
    });
  }
});

app.listen(PORT, () => {
  console.log(`\n🎬 Video Merger`);
  console.log(`Port: ${PORT}`);
  console.log(`Ready!\n`);
});

module.exports = app;