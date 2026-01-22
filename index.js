const express = require("express");
const { exec } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "100mb" }));

// -------------------- HEALTH --------------------
app.get("/", (_, res) => {
  res.json({
    status: "ok",
    service: "ffmpeg-shorts-service",
    endpoint: "/shorts"
  });
});

// -------------------- HELPERS --------------------
async function download(url, outputPath) {
  const response = await axios({
    method: "GET",
    url,
    responseType: "stream",
  });

  return new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(outputPath);
    response.data.pipe(stream);
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
}

function execPromise(cmd) {
  return new Promise((resolve, reject) => {
    exec(cmd, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

// =================================================
// 🔥 SINGLE ENDPOINT — DOES EVERYTHING
// =================================================
// POST /shorts
// {
//   "videos": ["url1", "url2", "url3"],
//   "audioUrl": "mp3-url",
//   "subtitles": "OPTIONAL SRT TEXT"
// }

app.post("/shorts", async (req, res) => {
  const { videos, audioUrl, subtitles } = req.body;

  if (!Array.isArray(videos) || videos.length < 1) {
    return res.status(400).json({ error: "videos[] is required" });
  }
  if (!audioUrl) {
    return res.status(400).json({ error: "audioUrl is required" });
  }

  const jobId = uuid();
  const workDir = path.join("/tmp", jobId);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    // ---------- 1. DOWNLOAD VIDEOS ----------
    const videoFiles = [];
    for (let i = 0; i < videos.length; i++) {
      const p = path.join(workDir, `v${i}.mp4`);
      await download(videos[i], p);
      videoFiles.push(p);
    }

    // ---------- 2. MERGE VIDEOS ----------
    const listFile = path.join(workDir, "list.txt");
    fs.writeFileSync(
      listFile,
      videoFiles.map(v => `file '${v}'`).join("\n")
    );

    const mergedVideo = path.join(workDir, "merged.mp4");

    await execPromise(
      `ffmpeg -y -f concat -safe 0 -i ${listFile} -c copy ${mergedVideo}`
    );

    // ---------- 3. DOWNLOAD AUDIO ----------
    const audioPath = path.join(workDir, "audio.mp3");
    await download(audioUrl, audioPath);

    // ---------- 4. OPTIONAL SUBTITLES ----------
    let subtitleFilter = "";
    if (subtitles) {
      const srtPath = path.join(workDir, "subs.srt");
      fs.writeFileSync(srtPath, subtitles);
      subtitleFilter = `,subtitles=${srtPath}`;
    }

    // ---------- 5. FINAL RENDER ----------
    const finalVideo = path.join(workDir, "final.mp4");

    const ffmpegCmd = `
      ffmpeg -y
      -i ${mergedVideo}
      -i ${audioPath}
      -vf "scale=1080:1920:force_original_aspect_ratio=increase,
           crop=1080:1920${subtitleFilter}"
      -t 30
      -map 0:v
      -map 1:a
      -c:v libx264
      -c:a aac
      -shortest
      ${finalVideo}
    `;

    await execPromise(ffmpegCmd);

    // ---------- 6. RETURN FINAL VIDEO ----------
    res.setHeader("Content-Type", "video/mp4");
    res.sendFile(finalVideo);

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// -------------------- START --------------------
app.listen(PORT, () => {
  console.log(`🎬 FFmpeg Shorts Service running on port ${PORT}`);
});
