// Đọc câu tiếng Anh bằng giọng AI của Gemini, trả về file âm thanh WAV.
const VOICES = ["Kore", "Puck", "Aoede", "Charon"];

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: "no_key" });

  let b = req.body || {};
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!text || text.length > 300) return res.status(400).json({ error: "bad_text" });
  const voice = VOICES.includes(b.voice) ? b.voice : "Kore";
  const model = process.env.GEMINI_TTS_MODEL || "gemini-3.1-flash-tts-preview";

  try {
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
    if (!r.ok) return res.status(r.status === 429 ? 429 : 502).json({ error: (d.error && d.error.message) || "tts_error" });
    const part = (((d.candidates || [])[0] || {}).content || {}).parts || [];
    const audio = part.find((p) => p.inlineData && p.inlineData.data);
    if (!audio) return res.status(502).json({ error: "no_audio" });
    const m = /rate=(\d+)/.exec(audio.inlineData.mimeType || "");
    const out = wav(Buffer.from(audio.inlineData.data, "base64"), m ? +m[1] : 24000);
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).send(out);
  } catch (e) {
    return res.status(502).json({ error: "network_error" });
  }
};
