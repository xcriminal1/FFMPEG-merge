const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

const multer = require("multer");

const upload = multer({
  storage: multer.diskStorage({
    destination: "/tmp",
    filename: (req, file, cb) => {
      cb(null, `input-${Date.now()}.mp4`);
    }
  })
});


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
    const p = spawn("ffmpeg", args);
    let stderr = "";
    p.stderr.on("data", d => stderr += d.toString());
    p.on("close", c => c === 0 ? resolve() : reject(new Error(stderr)));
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

    const normalized = [];

    // STEP 1: download + normalize each video
    for (let i = 0; i < videos.length; i++) {
      const src = `${dir}/src${i}.mp4`;
      const out = `${dir}/norm${i}.mp4`;

      await download(videos[i], src);

      await runFFmpeg([
        "-y",
        "-fflags", "+genpts",
        "-i", src,
        "-map_metadata", "-1",
        "-vf",
        "scale=360:640:force_original_aspect_ratio=decrease," +
        "pad=360:640:(ow-iw)/2:(oh-ih)/2,fps=15",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "40",
        "-pix_fmt", "yuv420p",
        "-an",
        out
      ]);

      normalized.push(out);
    }

    // STEP 2: concat normalized clips (SAFE)
    const listFile = `${dir}/list.txt`;
    fs.writeFileSync(
      listFile,
      normalized.map(f => `file '${f}'`).join("\n")
    );

    const output = `${dir}/merged.mp4`;

    await runFFmpeg([
      "-y",
      "-f", "concat",
      "-safe", "0",
      "-i", listFile,
      "-c", "copy",
      "-movflags", "+faststart",
      output
    ]);

    res.setHeader("Content-Type", "video/mp4");
    fs.createReadStream(output).pipe(res);

  } catch (e) {
    console.error(e.message);
    res.status(500).json({
      error: "merge failed",
      ffmpeg: e.message.slice(0, 4000)
    });
  }
});




app.post(
  "/merge-audio",
  upload.single("video"),
  async (req, res) => {
    const id = uuid();
    const dir = `/tmp/${id}`;
    fs.mkdirSync(dir, { recursive: true });

    try {
      const audioUrl = req.body.audioUrl;

      if (!req.file || !audioUrl) {
        return res.status(400).json({
          error: "video file and audioUrl required"
        });
      }

      const videoPath = req.file.path;
      const audioPath = `${dir}/audio.mp3`;
      const output = `${dir}/final.mp4`;

      // download audio
      await download(audioUrl, audioPath);

      // FAST audio merge
      await runFFmpeg([
        "-y",
        "-i", videoPath,
        "-i", audioPath,
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "copy",
        "-c:a", "aac",
        "-shortest",
        output
      ]);

      res.setHeader("Content-Type", "video/mp4");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="final.mp4"`
      );

      fs.createReadStream(output).pipe(res);

      setTimeout(() => {
        fs.rmSync(dir, { recursive: true, force: true });
      }, 5000);

    } catch (e) {
      console.error(e);
      res.status(500).json({
        error: "merge-audio failed",
        ffmpeg: e.message.slice(0, 3000)
      });
    }
  }
);





// =====================
// MERGE CAPTIONS ROUTE
// =====================
app.post("/merge-captions", async (req, res) => {
  const id = uuid();
  const dir = `/tmp/${id}`;
  fs.mkdirSync(dir, { recursive: true });

  try {
    // ---- VALIDATION ----
    if (!req.file || !req.body.captions) {
      return res.status(400).json({
        error: "video file and captions required"
      });
    }

    const videoPath = `${dir}/input.mp4`;
    const outputPath = `${dir}/captioned.mp4`;

    // ---- SAVE VIDEO ----
    fs.writeFileSync(videoPath, req.file.buffer);

    // ---- ESCAPE TEXT FOR FFMPEG ----
    const safeText = req.body.captions
      .replace(/\\/g, "\\\\")
      .replace(/:/g, "\\:")
      .replace(/'/g, "\\'")
      .replace(/\n/g, " ")
      .replace(/\r/g, " ");

    // ---- FFMPEG DRAW TEXT ----
    await runFFmpeg([
      "-y",
      "-i", videoPath,
      "-vf",
      `drawtext=text='${safeText}':fontcolor=white:fontsize=36:box=1:boxcolor=black@0.6:boxborderw=10:x=(w-text_w)/2:y=h-140`,
      "-codec:a", "copy",
      "-movflags", "+faststart",
      outputPath
    ]);

    // ---- SEND RESULT ----
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Disposition", "attachment; filename=captioned.mp4");

    const stream = fs.createReadStream(outputPath);
    stream.pipe(res);

    stream.on("close", () => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

  } catch (e) {
    console.error("merge-captions failed:", e.message);

    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}

    res.status(500).json({
      error: "merge-captions failed",
      ffmpeg: e.message.slice(0, 3000)
    });
  }
});






app.listen(PORT, () =>
  console.log("✅ FAST & STABLE merge service running")
);