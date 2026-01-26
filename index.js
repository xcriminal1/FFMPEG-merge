// ============================================
// SIMPLE VIDEO MERGER - FIXED VERSION
// ============================================

const express = require("express");
const { exec } = require("child_process");
const { promisify } = require("util");
const fs = require("fs").promises;
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const execPromise = promisify(exec);
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "100mb" }));
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

// Download helper
async function downloadFile(url, outputPath) {
  const response = await axios({
    method: "GET",
    url,
    responseType: "stream",
    timeout: 120000,
    maxRedirects: 5,
    headers: {
      "User-Agent": "Mozilla/5.0"
    }
  });

  const writer = require("fs").createWriteStream(outputPath);
  response.data.pipe(writer);

  return new Promise((resolve, reject) => {
    writer.on("finish", resolve);
    writer.on("error", reject);
  });
}

// SRT generator
function generateSRT(text, duration = 60) {
  const words = text.split(" ");
  const wordsPerLine = 5;
  let srt = "";
  let index = 1;
  const totalWords = words.length;
  const timePerWord = duration / totalWords;
  let currentTime = 0;

  for (let i = 0; i < words.length; i += wordsPerLine) {
    const line = words.slice(i, i + wordsPerLine).join(" ");
    const start = currentTime;
    const end = currentTime + (wordsPerLine * timePerWord);

    const formatTime = (sec) => {
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = Math.floor(sec % 60);
      const ms = Math.floor((sec % 1) * 1000);
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
    };

    srt += `${index}\n${formatTime(start)} --> ${formatTime(end)}\n${line}\n\n`;
    index++;
    currentTime = end;
  }

  return srt;
}

// Health check
app.get("/", (req, res) => {
  res.json({
    status: "ok",
    service: "Video Merger v2",
    endpoints: {
      merge: "POST /merge"
    }
  });
});

// Main endpoint
app.post("/merge", async (req, res) => {
  const jobId = uuid();
  const workDir = path.join("/tmp", jobId);
  
  console.log(`\n[${jobId}] === START ===`);

  try {
    const { videos, audioUrl, captionText } = req.body;

    if (!Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array required" });
    }
    if (!audioUrl) {
      return res.status(400).json({ error: "audioUrl required" });
    }

    await fs.mkdir(workDir, { recursive: true });
    console.log(`[${jobId}] Created work dir: ${workDir}`);

    // Step 1: Download videos
    console.log(`[${jobId}] Downloading ${videos.length} videos...`);
    const videoFiles = [];

    for (let i = 0; i < videos.length; i++) {
      const vPath = path.join(workDir, `v${i}.mp4`);
      console.log(`[${jobId}]   Downloading ${i + 1}/${videos.length}...`);
      await downloadFile(videos[i], vPath);
      videoFiles.push(vPath);
    }
    console.log(`[${jobId}] ✓ Videos downloaded`);

    // Step 2: Merge videos
    console.log(`[${jobId}] Merging videos...`);
    const listFile = path.join(workDir, "list.txt");
    const listContent = videoFiles.map(v => `file '${v}'`).join("\n");
    await fs.writeFile(listFile, listContent);

    const merged = path.join(workDir, "merged.mp4");
    
    const mergeCmd = `ffmpeg -y -f concat -safe 0 -i "${listFile}" -c copy "${merged}"`;
    console.log(`[${jobId}] Running: ${mergeCmd}`);
    
    try {
      const { stderr } = await execPromise(mergeCmd);
      console.log(`[${jobId}] Merge stderr: ${stderr.substring(0, 200)}`);
    } catch (err) {
      console.error(`[${jobId}] Merge error:`, err.message);
      throw new Error(`Video merge failed: ${err.message}`);
    }
    
    console.log(`[${jobId}] ✓ Videos merged`);

    // Step 3: Download audio
    console.log(`[${jobId}] Downloading audio...`);
    const audio = path.join(workDir, "audio.mp3");
    await downloadFile(audioUrl, audio);
    console.log(`[${jobId}] ✓ Audio downloaded`);

    // Step 4: Create final video (SIMPLIFIED - no subtitles for now)
    console.log(`[${jobId}] Creating final video...`);
    const output = path.join(workDir, "final.mp4");

    // SIMPLIFIED COMMAND - easier to debug
    const finalCmd = `ffmpeg -y -i "${merged}" -i "${audio}" -vf "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920" -c:v libx264 -preset fast -crf 23 -c:a aac -b:a 128k -shortest "${output}"`;
    
    console.log(`[${jobId}] Running final render...`);
    
    try {
      const { stderr } = await execPromise(finalCmd, { maxBuffer: 10 * 1024 * 1024 });
      console.log(`[${jobId}] FFmpeg output: ${stderr.substring(stderr.length - 500)}`);
    } catch (err) {
      console.error(`[${jobId}] FFmpeg error:`, err.message);
      console.error(`[${jobId}] Full stderr:`, err.stderr);
      throw new Error(`FFmpeg render failed: ${err.message}`);
    }

    // Check output
    const stats = await fs.stat(output);
    if (stats.size === 0) {
      throw new Error("Output file is empty");
    }
    
    console.log(`[${jobId}] ✓ Final video: ${(stats.size / 1024 / 1024).toFixed(2)} MB`);
    console.log(`[${jobId}] === SUCCESS ===\n`);

    // Send response
    res.set({
      "Content-Type": "video/mp4",
      "Content-Disposition": `attachment; filename="merged_${jobId}.mp4"`,
      "Content-Length": stats.size
    });

    const stream = require("fs").createReadStream(output);
    stream.pipe(res);

    stream.on("end", () => {
      setTimeout(() => {
        fs.rm(workDir, { recursive: true, force: true }).catch(console.error);
      }, 5000);
    });

  } catch (error) {
    console.error(`[${jobId}] ERROR:`, error.message);
    console.error(`[${jobId}] Stack:`, error.stack);
    
    res.status(500).json({ 
      error: "Merge failed", 
      message: error.message,
      jobId
    });
    
    try {
      await fs.rm(workDir, { recursive: true, force: true });
    } catch {}
  }
});

app.listen(PORT, () => {
  console.log(`\n🎬 Video Merger Service v2`);
  console.log(`   Port: ${PORT}`);
  console.log(`   Endpoint: POST /merge`);
  console.log(`\n✅ Ready!\n`);
});

module.exports = app;