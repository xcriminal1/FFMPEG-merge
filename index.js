// ============================================
// SIMPLE VIDEO MERGER SERVICE
// ============================================
// Takes: video URLs array + audio URL
// Does: Merge videos + add audio + hardcode captions
// Returns: Final MP4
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

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

// ============================================
// HELPERS
// ============================================

async function downloadFile(url, outputPath) {
  const response = await axios({
    method: "GET",
    url,
    responseType: "stream",
    timeout: 120000,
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

// ============================================
// MAIN ENDPOINT
// ============================================

app.get("/", (req, res) => {
  res.json({
    status: "ok",
    service: "Simple Video Merger",
    version: "1.0.0",
    usage: {
      endpoint: "POST /merge",
      body: {
        videos: ["url1", "url2", "url3"],
        audioUrl: "audio-url",
        captionText: "optional text for captions"
      }
    }
  });
});

app.post("/merge", async (req, res) => {
  const jobId = uuid();
  const workDir = path.join("/tmp", jobId);
  
  console.log(`\n[${jobId}] Starting merge...`);

  try {
    const { videos, audioUrl, captionText } = req.body;

    // Validate
    if (!Array.isArray(videos) || videos.length === 0) {
      return res.status(400).json({ error: "videos array required" });
    }
    if (!audioUrl) {
      return res.status(400).json({ error: "audioUrl required" });
    }

    await fs.mkdir(workDir, { recursive: true });

    // ========== 1. DOWNLOAD VIDEOS ==========
    console.log(`[${jobId}] Downloading ${videos.length} videos...`);
    const videoFiles = [];

    for (let i = 0; i < videos.length; i++) {
      const vPath = path.join(workDir, `v${i}.mp4`);
      await downloadFile(videos[i], vPath);
      videoFiles.push(vPath);
      console.log(`[${jobId}] ✓ Video ${i + 1}/${videos.length}`);
    }

    // ========== 2. MERGE VIDEOS ==========
    console.log(`[${jobId}] Merging videos...`);
    const listFile = path.join(workDir, "list.txt");
    await fs.writeFile(listFile, videoFiles.map(v => `file '${v}'`).join("\n"));

    const merged = path.join(workDir, "merged.mp4");
    await execPromise(`ffmpeg -y -f concat -safe 0 -i "${listFile}" -c copy "${merged}"`);
    console.log(`[${jobId}] ✓ Merged`);

    // ========== 3. DOWNLOAD AUDIO ==========
    console.log(`[${jobId}] Downloading audio...`);
    const audio = path.join(workDir, "audio.mp3");
    await downloadFile(audioUrl, audio);
    console.log(`[${jobId}] ✓ Audio downloaded`);

    // ========== 4. CAPTIONS (OPTIONAL) ==========
    let subsFilter = "";
    if (captionText && captionText.trim()) {
      console.log(`[${jobId}] Generating captions...`);
      const srt = generateSRT(captionText);
      const srtPath = path.join(workDir, "subs.srt");
      await fs.writeFile(srtPath, srt);
      
      const escapedPath = srtPath.replace(/\\/g, "/").replace(/:/g, "\\:");
      subsFilter = `,subtitles='${escapedPath}':force_style='FontName=Arial Bold,Fontsize=28,PrimaryColour=&Hffffff&,OutlineColour=&H000000&,Outline=3,Alignment=2,MarginV=50'`;
      console.log(`[${jobId}] ✓ Captions ready`);
    }

    // ========== 5. FINAL RENDER ==========
    console.log(`[${jobId}] Final render...`);
    const output = path.join(workDir, "final.mp4");

    const cmd = `ffmpeg -y \
      -i "${merged}" \
      -i "${audio}" \
      -filter_complex "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920${subsFilter}[v]" \
      -map "[v]" \
      -map 1:a \
      -c:v libx264 \
      -preset fast \
      -crf 23 \
      -c:a aac \
      -b:a 128k \
      -shortest \
      "${output}"`;

    await execPromise(cmd);

    const stats = await fs.stat(output);
    console.log(`[${jobId}] ✓ Done! ${(stats.size / 1024 / 1024).toFixed(2)} MB\n`);

    // Send response
    res.set({
      "Content-Type": "video/mp4",
      "Content-Disposition": `attachment; filename="merged_${jobId}.mp4"`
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
    res.status(500).json({ 
      error: "Merge failed", 
      message: error.message 
    });
    
    try {
      await fs.rm(workDir, { recursive: true, force: true });
    } catch {}
  }
});

// ============================================
// START
// ============================================

app.listen(PORT, () => {
  console.log(`\n🎬 Video Merger Service`);
  console.log(`   Port: ${PORT}`);
  console.log(`   POST /merge - Merge videos + audio + captions`);
  console.log(`\n✅ Ready!\n`);
});

module.exports = app;