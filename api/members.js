// Lưu thành viên + điểm lên kho Redis (Upstash) của Vercel.
// Mỗi thành viên có mã số riêng; mã chỉ lưu dạng băm, không lưu mã gốc.
const crypto = require("crypto");

const RURL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const RTOK = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(cmds) {
  const r = await fetch(RURL.replace(/\/$/, "") + "/pipeline", {
    method: "POST",
    headers: { Authorization: "Bearer " + RTOK, "Content-Type": "application/json" },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error("redis " + r.status);
  const out = await r.json();
  return out.map((x) => {
    if (x.error) throw new Error(x.error);
    return x.result;
  });
}

const toObj = (arr) => {
  const o = {};
  for (let i = 0; arr && i < arr.length; i += 2) o[arr[i]] = arr[i + 1];
  return o;
};
const hashPin = (salt, pin) => crypto.createHash("sha256").update(salt + ":" + pin).digest("hex");
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

async function list() {
  const [names, pts, done] = await redis([
    ["ZRANGE", "nc:order", "0", "-1"],
    ["HGETALL", "nc:pts"],
    ["HGETALL", "nc:done"],
  ]);
  const p = toObj(pts), d = toObj(done);
  return (names || []).map((n) => ({ name: n, pts: +p[n] || 0, done: +d[n] || 0 }));
}

async function getAuth(name) {
  const [raw] = await redis([["HGET", "nc:auth", name]]);
  return raw ? JSON.parse(raw) : null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!RURL || !RTOK) return res.status(500).json({ error: "no_storage" });

  try {
    if (req.method === "GET") return res.status(200).json({ members: await list() });
    if (req.method !== "POST") return res.status(405).json({ error: "method" });

    let b = req.body || {};
    if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
    const name = typeof b.name === "string" ? b.name.trim().slice(0, 16) : "";
    if (!name) return res.status(400).json({ error: "Thiếu tên" });

    if (b.action === "add") {
      const pin = String(b.pin || "");
      if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: "Mã phải gồm 4 đến 8 chữ số" });
      const [count, exists] = await redis([["ZCARD", "nc:order"], ["HEXISTS", "nc:auth", name]]);
      if (exists) return res.status(409).json({ error: "Tên này đã có, hãy chọn tên khác" });
      if (count >= 20) return res.status(400).json({ error: "Tối đa 20 thành viên" });
      const salt = crypto.randomBytes(8).toString("hex");
      const token = crypto.randomBytes(24).toString("hex");
      await redis([
        ["HSET", "nc:auth", name, JSON.stringify({ salt, hash: hashPin(salt, pin), token })],
        ["ZADD", "nc:order", String(Date.now()), name],
        ["HSET", "nc:pts", name, "0"],
        ["HSET", "nc:done", name, "0"],
      ]);
      return res.status(200).json({ token, members: await list() });
    }

    const auth = await getAuth(name);
    if (!auth) return res.status(404).json({ error: "Không tìm thấy thành viên" });

    if (b.action === "login") {
      const key = "nc:fail:" + name;
      const [fails] = await redis([["GET", key]]);
      if (+fails >= 8) return res.status(429).json({ error: "Nhập sai nhiều lần, đợi 10 phút rồi thử lại" });
      if (!same(hashPin(auth.salt, String(b.pin || "")), auth.hash)) {
        await redis([["INCR", key], ["EXPIRE", key, "600"]]);
        return res.status(401).json({ error: "Sai mã" });
      }
      await redis([["DEL", key]]);
      return res.status(200).json({ token: auth.token });
    }

    // Các thao tác còn lại cần đã nhập đúng mã (có token)
    if (!same(b.token || "", auth.token)) return res.status(401).json({ error: "Cần nhập mã của " + name });

    if (b.action === "score") {
      const pts = Math.max(1, Math.min(30, parseInt(b.pts, 10) || 0));
      await redis([["HINCRBY", "nc:pts", name, String(pts)], ["HINCRBY", "nc:done", name, "1"]]);
    } else if (b.action === "reset") {
      await redis([["HSET", "nc:pts", name, "0"], ["HSET", "nc:done", name, "0"]]);
    } else if (b.action === "remove") {
      await redis([
        ["ZREM", "nc:order", name],
        ["HDEL", "nc:pts", name],
        ["HDEL", "nc:done", name],
        ["HDEL", "nc:auth", name],
      ]);
    } else {
      return res.status(400).json({ error: "Thao tác không hợp lệ" });
    }
    return res.status(200).json({ members: await list() });
  } catch (e) {
    return res.status(502).json({ error: "Lỗi kho lưu: " + e.message });
  }
};
