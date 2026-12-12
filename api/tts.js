// Đọc câu tiếng Anh bằng giọng AI của Gemini, trả về file âm thanh WAV.
// Mỗi câu chỉ tạo 1 lần rồi lưu vào kho Redis, cả nhà dùng chung để đỡ tốn lượt.
const crypto = require("crypto");
const VOICES = ["Kore", "Puck", "Aoede", "Charon"];
const RURL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const RTOK = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(cmd) {
  if (!RURL || !RTOK) return null;
  try {
    const r = await fetch(RURL.replace(/\/$/, ""), {
      method: "POST",
      headers: { Authorization: "Bearer " + RTOK, "Content-Type": "application/json" },
      body: JSON.stringify(cmd),
    });
    if (!r.ok) return null;
    return (await r.json()).result;
  } catch (e) { return null; }
}

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function generate(key, model, text, voice) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "Read this sentence clearly in natural American English, like a friendly English teacher: " + text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          },
        }),
      }
    );
    const d = await r.json().catch(() => ({}));
    if (r.ok) {
      const parts = (((d.candidates || [])[0] || {}).content || {}).parts || [];
      const audio = parts.find((p) => p.inlineData && p.inlineData.data);
      if (!audio) return { status: 502, error: "no_audio" };
      const m = /rate=(\d+)/.exec(audio.inlineData.mimeType || "");
      return { buf: wav(Buffer.from(audio.inlineData.data, "base64"), m ? +m[1] : 24000) };
    }
    // Bị giới hạn lượt: nếu chỉ phải chờ vài giây thì chờ rồi thử lại 1 lần
    if (r.status === 429 && attempt === 0) {
      const info = ((d.error || {}).details || []).find((x) => x.retryDelay);
      const wait = info ? parseFloat(info.retryDelay) : 3;
      if (wait <= 6) { await sleep(wait * 1000 + 300); continue; }
    }
    return { status: r.status === 429 ? 429 : 502, error: (d.error && d.error.message) || "tts_error" };
  }
  return { status: 429, error: "busy" };
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST" && req.method !== "GET") return res.status(405).json({ error: "method" });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: "no_key" });

  let b = req.method === "GET" ? req.query || {} : req.body || {};
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!text || text.length > 300) return res.status(400).json({ error: "bad_text" });
  const voice = VOICES.includes(b.voice) ? b.voice : "Kore";
  const model = process.env.GEMINI_TTS_MODEL || "gemini-3.1-flash-tts-preview";
  const ck = "nc:tts:" + crypto.createHash("sha1").update(model + "|" + voice + "|" + text).digest("hex");

  try {
    let buf = null;
    const cached = await redis(["GET", ck]);
    if (cached) buf = Buffer.from(cached, "base64");
    if (!buf) {
      const g = await generate(key, model, text, voice);
      if (!g.buf) return res.status(g.status).json({ error: g.error });
      buf = g.buf;
      if (buf.length < 900000) await redis(["SET", ck, buf.toString("base64"), "EX", "2592000"]);
    }
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Cache-Control", "public, max-age=604800, s-maxage=31536000");
    return res.status(200).send(buf);
  } catch (e) {
    return res.status(502).json({ error: "network_error" });
  }
};
