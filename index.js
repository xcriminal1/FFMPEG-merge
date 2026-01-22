import express from "express";
import axios from "axios";
import fs from "fs";
import { exec } from "child_process";
import { v4 as uuid } from "uuid";
import path from "path";

const app = express();
app.use(express.json({ limit: "50mb" }));

const TMP = "/tmp";

async function download(url, filePath) {
  const res = await axios.get(url, { responseType: "stream" });
  await new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(filePath);
    res.data.pipe(stream);
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
}

/**
 * POST /merge
 * {
 *   videos: [url1, url2, url3],
 *   audio: "audio_url"
 * }
 */
app.post("/merge", async (req, res) => {
  try {
    const { videos, audio } = req.body;
    if (!videos?.length || !audio) {
      return res.status(400).json({ error: "videos[] and audio required" });
    }

    const id = uuid();
    const workDir = path.join(TMP, id);
    fs.mkdirSync(workDir);

    // Download videos
    const videoFiles = [];
    for (let i = 0; i < videos.length; i++) {
      const p = `${workDir}/v${i}.mp4`;
      await download(videos[i], p);
      videoFiles.push(p);
    }

    // Download audio
    const audioPath = `${workDir}/audio.mp3`;
    await download(audio, audioPath);

    // Create concat list
    const concatFile = `${workDir}/list.txt`;
    fs.writeFileSync(
      concatFile,
      videoFiles.map(v => `file '${v}'`).join("\n")
    );

    const mergedVideo = `${workDir}/merged.mp4`;
    const finalVideo = `${workDir}/final.mp4`;

    // Merge videos
    await execPromise(
      `ffmpeg -y -f concat -safe 0 -i ${concatFile} -c copy ${mergedVideo}`
    );

    // Add audio
    await execPromise(
      `ffmpeg -y -i ${mergedVideo} -i ${audioPath} -map 0:v -map 1:a -shortest -c:v copy ${finalVideo}`
    );

    res.sendFile(finalVideo);

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

function execPromise(cmd) {
  return new Promise((resolve, reject) => {
    exec(cmd, (err) => (err ? reject(err) : resolve()));
  });
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("FFmpeg service running on", PORT));
