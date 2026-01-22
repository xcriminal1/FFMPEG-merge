const express = require("express");
const { exec } = require("child_process");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { v4: uuid } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "50mb" }));

// Health check
app.get("/", (req, res) => {
  res.json({ status: "ok", service: "ffmpeg-merge" });
});

// Download helper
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

// Merge endpoint
app.post("/merge", async (req, res) => {
  const { videos } = req.body;

  if (!Array.isArray(videos) || videos.length < 2) {
    return res.status(400).json({
      error: "Provide at least 2 video URLs",
    });
  }

  const jobId = uuid();
  const workDir = path.join("/tmp", jobId);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    // Download videos
    const files = [];
    for (let i = 0; i < videos.length; i++) {
      const filePath = path.join(workDir, `v${i}.mp4`);
      await download(videos[i], filePath);
      files.push(filePath);
    }

    // Create concat file
    const listPath = path.join(workDir, "list.txt");
    fs.writeFileSync(
      listPath,
      files.map(f => `file '${f}'`).join("\n")
    );

    const outputPath = path.join(workDir, "output.mp4");

    const cmd = `
      ffmpeg -y -f concat -safe 0 -i ${listPath} \
      -c copy ${outputPath}
    `;

    exec(cmd, (err) => {
      if (err) {
        console.error(err);
        return res.status(500).json({ error: "FFmpeg failed" });
      }

      res.setHeader("Content-Type", "video/mp4");
      res.sendFile(outputPath);
    });

  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => {
  console.log(`FFmpeg merge running on port ${PORT}`);
});
