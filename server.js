const https = require("https");

const BOT_TOKEN = "8080561244:AAGWajkKZ4NHEsObxpfpXHYmTLzVJUPOVNU";
const FIREBASE_URL = "https://fazo-gilam-yuvish-default-rtdb.europe-west1.firebasedatabase.app";
const CLAUDE_API = "https://api.anthropic.com/v1/messages";

// ── HTTP helper ──
function httpsPost(hostname, path, data, headers) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(data);
    const req = https.request(
      { hostname, path, method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), ...headers } },
      res => { let d = ""; res.on("data", c => d += c); res.on("end", () => resolve({ status: res.statusCode, body: d })); }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function httpsGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => { let d = ""; res.on("data", c => d += c); res.on("end", () => resolve(d)); }).on("error", reject);
  });
}

// ── Firebase helpers ──
async function fbGet(path) {
  const data = await httpsGet(`${FIREBASE_URL}/${path}.json`);
  return JSON.parse(data);
}

async function fbPost(path, data) {
  return httpsPost(
    "fazo-gilam-yuvish-default-rtdb.europe-west1.firebasedatabase.app",
    `/${path}.json`,
    data,
    {}
  );
}

async function fbSet(path, value) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(value);
    const req = https.request({
      hostname: "fazo-gilam-yuvish-default-rtdb.europe-west1.firebasedatabase.app",
      path: `/${path}.json`,
      method: "PUT",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
    }, res => { let d = ""; res.on("data", c => d += c); res.on("end", () => resolve(JSON.parse(d))); });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// ── Claude AI: parse message ──
async function parseWithClaude(text) {
  const CLAUDE_KEY = process.env.CLAUDE_API_KEY;
  if (!CLAUDE_KEY) {
    // Simple regex fallback if no Claude key
    return parseFallback(text);
  }
  
  const res = await httpsPost(
    "api.anthropic.com",
    "/v1/messages",
    {
      model: "claude-haiku-4-5-20251001",
      max_tokens: 200,
      messages: [{
        role: "user",
        content: `Telegram xabaridan ism, telefon raqam va manzilni ajratib ol. JSON formatda qaytarki:\n{"name":"...","phone":"...","city":"...","address":"..."}\n\nAgar topilmasa bo'sh qoldur. Faqat JSON qaytarishi shart, boshqa narsa yozma.\n\nXabar: ${text}`
      }]
    },
    {
      "x-api-key": CLAUDE_KEY,
      "anthropic-version": "2023-06-01"
    }
  );
  
  try {
    const content = JSON.parse(res.body).content[0].text;
    const clean = content.replace(/```json|```/g, "").trim();
    return JSON.parse(clean);
  } catch(e) {
    return parseFallback(text);
  }
}

// ── Simple fallback parser ──
function parseFallback(text) {
  const phoneMatch = text.match(/(\+998|998|0)?[\s-]?([0-9]{2})[\s-]?([0-9]{3})[\s-]?([0-9]{2})[\s-]?([0-9]{2})/);
  const phone = phoneMatch ? phoneMatch[0].replace(/\s/g, "") : "";
  
  // Remove phone from text to find name/address
  const withoutPhone = text.replace(phoneMatch?.[0]||"", "").trim();
  const parts = withoutPhone.split(/[,\n]/);
  
  return {
    name: parts[0]?.trim() || "",
    phone: phone,
    city: "",
    address: parts.slice(1).join(", ").trim() || withoutPhone.replace(parts[0]||"","").trim()
  };
}

// ── Send Telegram message ──
async function sendTg(chatId, text) {
  await httpsPost(
    "api.telegram.org",
    `/bot${BOT_TOKEN}/sendMessage`,
    { chat_id: chatId, text, parse_mode: "HTML" },
    {}
  );
}

// ── Get next order number ──
async function getNextOrderNum() {
  try {
    const current = await fbGet("orderCounter") || 0;
    const next = current + 1;
    await fbSet("orderCounter", next);
    return { num: next, str: "#" + String(next).padStart(2, "0") };
  } catch(e) {
    return { num: 1, str: "#01" };
  }
}

// ── Process Telegram update ──
async function processUpdate(update) {
  const msg = update.message || update.channel_post;
  if (!msg || !msg.text) return;
  
  const text = msg.text;
  const chatId = msg.chat.id;
  const fromName = msg.from?.first_name || msg.from?.username || "Noma'lum";
  
  // Skip bot commands
  if (text.startsWith("/")) return;
  
  // Skip short messages
  if (text.length < 5) return;
  
  console.log(`New message from ${fromName}: ${text}`);
  
  try {
    // Parse with AI
    const parsed = await parseWithClaude(text);
    
    // Need at least name or phone
    if (!parsed.name && !parsed.phone) {
      console.log("Could not parse message, skipping");
      return;
    }
    
    // Create order in Firebase
    const orderNum = await getNextOrderNum();
    const order = {
      orderNum: orderNum.num,
      orderNumStr: orderNum.str,
      name: parsed.name || fromName,
      phone: parsed.phone || "",
      city: parsed.city || "",
      address: parsed.address || "",
      note: `Telegram orqali keldi: ${text}`,
      items: {},
      gilamM2: 0,
      gilamDetail: "",
      gilamCount: 0,
      total: 0,
      status: "new",
      createdAt: Date.now(),
      date: new Date().toLocaleString("uz-UZ"),
      createdBy: "telegram",
      source: "telegram",
      telegramChatId: chatId,
      history: [{
        time: Date.now(),
        status: "new",
        by: "telegram",
        note: "Telegram orqali buyurtma qabul qilindi"
      }]
    };
    
    await fbPost("orders", order);
    
    // Confirm to Telegram
    await sendTg(chatId, 
      `✅ <b>Buyurtma qabul qilindi!</b>\n\n` +
      `📋 ${orderNum.str}\n` +
      `👤 ${order.name}\n` +
      (order.phone ? `📞 ${order.phone}\n` : "") +
      (order.city ? `🏙️ ${order.city}\n` : "") +
      (order.address ? `📍 ${order.address}\n` : "") +
      `\n⏳ Kuryer tez orada siz bilan bog'lanadi!`
    );
    
    console.log(`Order ${orderNum.str} created for ${order.name}`);
  } catch(e) {
    console.error("Error processing message:", e);
  }
}

// ── Polling ──
let offset = 0;

async function poll() {
  try {
    const data = await httpsGet(
      `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${offset}&timeout=30`
    );
    const result = JSON.parse(data);
    
    if (result.ok && result.result.length > 0) {
      for (const update of result.result) {
        await processUpdate(update);
        offset = update.update_id + 1;
      }
    }
  } catch(e) {
    console.error("Poll error:", e.message);
  }
  
  // Continue polling
  setTimeout(poll, 1000);
}

// ── Start ──
console.log("🫧 Fazo Gilam Bot ishga tushdi...");
poll();

// Keep alive for Render
const http = require("http");
http.createServer((req, res) => {
  res.writeHead(200);
  res.end("Fazo Gilam Bot ishlayapti ✅");
}).listen(process.env.PORT || 3000, () => {
  console.log("Server started on port", process.env.PORT || 3000);
});
