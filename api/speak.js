// Chấm phát âm: nhận ghi âm (WAV) + câu mẫu, nhờ Gemini nghe và nhận xét.
module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: "no_key" });

  let b = req.body || {};
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  const text = typeof b.text === "string" ? b.text.trim() : "";
  const audio = typeof b.audio === "string" ? b.audio : "";
  if (!text || text.length > 300) return res.status(400).json({ error: "bad_text" });
  if (!audio || audio.length > 3500000) return res.status(400).json({ error: "Ghi âm quá dài hoặc trống" });

  const model = process.env.GEMINI_MODEL || "gemini-flash-latest";
  const prompt = `Bạn là giáo viên phát âm tiếng Anh thân thiện, đang giúp một người Việt luyện nói.
Câu mẫu người học cần đọc: "${text}"
Hãy nghe đoạn ghi âm đính kèm và chấm phát âm của người học.
Trả về DUY NHẤT JSON dạng:
{"heard":"câu tiếng Anh bạn thực sự nghe được","score":số 0-100,"words":[{"w":"từng từ của câu mẫu theo thứ tự","ok":true hoặc false,"tip":"nếu sai: gợi ý ngắn bằng tiếng Việt cách đọc đúng, ví dụ âm cuối, trọng âm; nếu đúng để rỗng"}],"feedback":"2-3 câu nhận xét bằng tiếng Việt, khích lệ, nói rõ âm nào cần sửa"}
Quy tắc: chấm công bằng nhưng khích lệ; từ bị bỏ qua thì ok=false; nếu ghi âm im lặng, không nghe rõ hoặc đọc câu khác thì score thấp và feedback nói rõ lý do. Không dùng markdown.`;

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType: "audio/wav", data: audio } }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 4096, responseMimeType: "application/json" },
        }),
      }
    );
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(r.status === 429 ? 429 : 502).json({ error: (d.error && d.error.message) || "gemini_error" });
    const parts = (((d.candidates || [])[0] || {}).content || {}).parts || [];
    const raw = parts.filter((p) => !p.thought).map((p) => p.text || "").join("").replace(/^```(json)?|```$/g, "").trim();
    let out;
    try { out = JSON.parse(raw); } catch (e) { return res.status(502).json({ error: "AI trả lời không đúng định dạng, thử lại nhé" }); }
    const score = Math.max(0, Math.min(100, Math.round(+out.score || 0)));
    const words = Array.isArray(out.words)
      ? out.words.slice(0, 60).map((x) => ({ w: String(x.w || "").slice(0, 40), ok: !!x.ok, tip: String(x.tip || "").slice(0, 200) }))
      : [];
    return res.status(200).json({
      heard: String(out.heard || "").slice(0, 400),
      score,
      words,
      feedback: String(out.feedback || "").slice(0, 800),
    });
  } catch (e) {
    return res.status(502).json({ error: "network_error" });
  }
};
