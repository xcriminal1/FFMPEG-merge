// ============================================
// COMPLETE FACELESS SHORTS SERVICE
// ============================================
// Handles: Video download, TTS generation, merging, subtitles
// Deploy to Railway - fully working solution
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

// Middleware
app.use(express.json({ limit: "100mb" }));
app.use(express.urlencoded({ extended: true, limit: "100mb" }));

// CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Download file from URL
 */
async function downloadFile(url, outputPath) {
  try {
    const response = await axios({
      method: "GET",
      url,
      responseType: "stream",
      timeout: 60000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      }
    });

    const writer = require("fs").createWriteStream(outputPath);
    response.data.pipe(writer);

    return new Promise((resolve, reject) => {
      writer.on("finish", resolve);
      writer.on("error", reject);
    });
  } catch (error) {
    throw new Error(`Download failed: ${error.message}`);
  }
}

/**
 * Generate TTS audio using free service
 */
async function generateTTS(text, voice = "Brian") {
  const encodedText = encodeURIComponent(text);
  const ttsUrl = `https://api.streamelements.com/kappa/v2/speech?voice=${voice}&text=${encodedText}`;
  
  try {
    const response = await axios({
      method: "GET",
      url: ttsUrl,
      responseType: "arraybuffer",
      timeout: 30000,
      headers: {
        "User-Agent": "Mozilla/5.0"
      }
    });

    return Buffer.from(response.data);
  } catch (error) {
    throw new Error(`TTS generation failed: ${error.message}`);
  }
}

/**
 * Generate SRT subtitles from text
 */
function generateSubtitles(text) {
  const words = text.split(" ");
  const wordsPerSubtitle = 5;
  let srtContent = "";
  let subtitleIndex = 1;
  let currentTime = 0;
  const secondsPerWord = 0.4;

  for (let i = 0; i < words.length; i += wordsPerSubtitle) {
    const subtitleWords = words.slice(i, i + wordsPerSubtitle).join(" ");
    const startTime = currentTime;
    const endTime = currentTime + (wordsPerSubtitle * secondsPerWord);

    const formatTime = (seconds) => {
      const hours = Math.floor(seconds / 3600);
      const mins = Math.floor((seconds % 3600) / 60);
      const secs = Math.floor(seconds % 60);
      const ms = Math.floor((seconds % 1) * 1000);
      return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
    };

    srtContent += `${subtitleIndex}\n`;
    srtContent += `${formatTime(startTime)} --> ${formatTime(endTime)}\n`;
    srtContent += `${subtitleWords}\n\n`;

    subtitleIndex++;
    currentTime = endTime;
  }

  return srtContent;
}

/**
 * Clean up temporary files
 */
async function cleanup(workDir) {
  try {
    await fs.rm(workDir, { recursive: true, force: true });
  } catch (error) {
    console.error("Cleanup error:", error.message);
  }
}

// ============================================
// API ENDPOINTS
// ============================================

/**
 * Health check
 */
app.get("/", (req, res) => {
  res.json({
    status: "healthy",
    service: "Faceless Shorts Service",
    version: "2.0.0",
    features: [
      "Video downloading",
      "Free TTS generation",
      "Auto subtitles",
      "Video merging",
      "FFmpeg processing"
    ],
    endpoints: {
      health: "GET /",
      createShort: "POST /shorts",
      ttsOnly: "POST /tts"
    },
    usage: {
      method: "POST /shorts",
      body: {
        videos: ["url1", "url2"],
        script: "Your text for voiceover",
        voice: "Brian",
        duration: 60
      }
    }
  });
});

/**
 * TTS-only endpoint (for testing)
 */
app.post("/tts", async (req, res) => {
  try {
    const { text, voice = "Brian" } = req.body;

    if (!text) {
      return res.status(400).json({ error: "text is required" });
    }

    console.log(`[TTS] Generating audio: "${text.substring(0, 50)}..."`);

    const audioBuffer = await generateTTS(text, voice);

    res.set({
      "Content-Type": "audio/mpeg",
      "Content-Length": audioBuffer.length,
      "Content-Disposition": "attachment; filename=\"speech.mp3\""
    });

    res.send(audioBuffer);

  } catch (error) {
    console.error("[TTS] Error:", error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * Main shorts creation endpoint
 * POST /shorts
 * {
 *   "videos": ["url1", "url2", ...],
 *   "script": "Text for voiceover",
 *   "voice": "Brian" (optional),
 *   "duration": 60 (optional),
 *   "addSubtitles": true (optional)
 * }
 */
app.post("/shorts", async (req, res) => {
  const startTime = Date.now();
  const jobId = uuid();
  const workDir = path.join("/tmp", jobId);

  console.log(`\n[${jobId}] ========== NEW SHORT REQUEST ==========`);

  try {
    // Parse request
    const {
      videos,
      script,
      voice = "Brian",
      duration = 60,
      addSubtitles = true
    } = req.body;

    // Validation
    if (!Array.isArray(videos) || videos.length < 1) {
      return res.status(400).json({
        error: "videos array is required",
        example: { videos: ["https://..."], script: "Your text" }
      });
    }

    if (!script || script.trim() === "") {
      return res.status(400).json({
        error: "script text is required"
      });
    }

    // Create work directory
    await fs.mkdir(workDir, { recursive: true });
    console.log(`[${jobId}] Work dir: ${workDir}`);

    // ========== STEP 1: DOWNLOAD VIDEOS ==========
    console.log(`[${jobId}] Step 1: Downloading ${videos.length} videos...`);
    const videoFiles = [];

    for (let i = 0; i < videos.length; i++) {
      const videoPath = path.join(workDir, `video_${i}.mp4`);
      console.log(`[${jobId}]   - Downloading video ${i + 1}/${videos.length}`);
      await downloadFile(videos[i], videoPath);
      videoFiles.push(videoPath);
    }

    console.log(`[${jobId}] ✓ Downloaded ${videoFiles.length} videos`);

    // ========== STEP 2: MERGE VIDEOS ==========
    console.log(`[${jobId}] Step 2: Merging videos...`);
    
    const listFilePath = path.join(workDir, "videos.txt");
    const listContent = videoFiles.map(v => `file '${v}'`).join("\n");
    await fs.writeFile(listFilePath, listContent);

    const mergedVideoPath = path.join(workDir, "merged.mp4");
    
    const mergeCmd = `ffmpeg -y -f concat -safe 0 -i "${listFilePath}" -c copy "${mergedVideoPath}"`;
    
    console.log(`[${jobId}] Running: ${mergeCmd}`);
    await execPromise(mergeCmd);
    
    console.log(`[${jobId}] ✓ Videos merged`);

    // ========== STEP 3: GENERATE TTS ==========
    console.log(`[${jobId}] Step 3: Generating TTS (voice: ${voice})...`);
    
    const audioBuffer = await generateTTS(script, voice);
    const audioPath = path.join(workDir, "audio.mp3");
    await fs.writeFile(audioPath, audioBuffer);
    
    console.log(`[${jobId}] ✓ TTS generated (${audioBuffer.length} bytes)`);

    // ========== STEP 4: GENERATE SUBTITLES ==========
    let subtitlePath = null;
    let subtitleFilter = "";

    if (addSubtitles) {
      console.log(`[${jobId}] Step 4: Generating subtitles...`);
      
      const srtContent = generateSubtitles(script);
      subtitlePath = path.join(workDir, "subtitles.srt");
      await fs.writeFile(subtitlePath, srtContent);
      
      // Escape path for FFmpeg
      const escapedSrtPath = subtitlePath.replace(/\\/g, "/").replace(/:/g, "\\:");
      subtitleFilter = `,subtitles='${escapedSrtPath}':force_style='FontName=Arial Bold,Fontsize=28,PrimaryColour=&Hffffff&,OutlineColour=&H000000&,Outline=3,BorderStyle=3,Alignment=2,MarginV=50'`;
      
      console.log(`[${jobId}] ✓ Subtitles generated`);
    }

    // ========== STEP 5: FINAL RENDER ==========
    console.log(`[${jobId}] Step 5: Final render with FFmpeg...`);
    
    const finalVideoPath = path.join(workDir, "final.mp4");

    const ffmpegCmd = `ffmpeg -y \
      -i "${mergedVideoPath}" \
      -i "${audioPath}" \
      -filter_complex "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920${subtitleFilter}[v]" \
      -map "[v]" \
      -map 1:a \
      -c:v libx264 \
      -preset fast \
      -crf 23 \
      -c:a aac \
      -b:a 128k \
      -shortest \
      -t ${duration} \
      "${finalVideoPath}"`;

    console.log(`[${jobId}] Running FFmpeg...`);
    const { stdout, stderr } = await execPromise(ffmpegCmd);
    
    if (stderr) console.log(`[${jobId}] FFmpeg output:`, stderr);

    // Check if file exists and has size
    const stats = await fs.stat(finalVideoPath);
    if (stats.size === 0) {
      throw new Error("FFmpeg produced empty file");
    }

    console.log(`[${jobId}] ✓ Final video created (${(stats.size / 1024 / 1024).toFixed(2)} MB)`);

    // ========== STEP 6: SEND RESPONSE ==========
    const processingTime = ((Date.now() - startTime) / 1000).toFixed(2);
    
    console.log(`[${jobId}] ========== COMPLETE (${processingTime}s) ==========\n`);

    res.set({
      "Content-Type": "video/mp4",
      "Content-Length": stats.size,
      "Content-Disposition": `attachment; filename="short_${jobId}.mp4"`,
      "X-Processing-Time": `${processingTime}s`,
      "X-Job-ID": jobId
    });

    const fileStream = require("fs").createReadStream(finalVideoPath);
    fileStream.pipe(res);

    // Cleanup after sending
    fileStream.on("end", () => {
      setTimeout(() => cleanup(workDir), 5000);
    });

  } catch (error) {
    console.error(`[${jobId}] ERROR:`, error);
    
    // Cleanup on error
    await cleanup(workDir);

    res.status(500).json({
      error: "Failed to create short",
      message: error.message,
      jobId,
      tip: "Check that all video URLs are valid and accessible"
    });
  }
});

// ============================================
// ERROR HANDLING
// ============================================

app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({
    error: "Internal server error",
    message: err.message
  });
});

// ============================================
// START SERVER
// ============================================

app.listen(PORT, () => {
  console.log(`\n🎬 ====================================`);
  console.log(`   Faceless Shorts Service v2.0`);
  console.log(`   Port: ${PORT}`);
  console.log(`   Features: TTS + Subtitles + Merge`);
  console.log(`====================================\n`);
  console.log(`Endpoints:`);
  console.log(`  GET  /          - Health check`);
  console.log(`  POST /shorts    - Create short`);
  console.log(`  POST /tts       - TTS only`);
  console.log(`\nReady to create shorts! 🚀\n`);
});

module.exports = app;