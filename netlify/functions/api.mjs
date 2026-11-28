import { getStore } from "@netlify/blobs";
import { createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";

const PEOPLE = {
  gina: "Gina", andrea: "Andrea", amaya: "Amaya", pepe: "Pepe", giovanni: "Giovanni",
  franco: "Franco", chris: "Chris", priscilla: "Priscilla", mariana: "Mariana",
  maite: "Maité", sebastian: "Sebastián", fabricio: "Fabricio", cristina: "Cristina",
};
const KEYS = Object.keys(PEOPLE);

// Kids — The Lamars
const KIDS = {
  cristobal_e: { name: "Cristóbal Emidio", pet: false },
  camilo:      { name: "Camilo",           pet: false },
  dylan:       { name: "Dylan",            pet: false },
  alfonsina:   { name: "Alfonsina",        pet: false },
  eliana:      { name: "Eliana",           pet: false },
  amelia:      { name: "Amelia",           pet: false },
  manuelito:   { name: "Manuelito",        pet: false },
  mathias:     { name: "Mathias",          pet: false },
  waldon:      { name: "Waldón",           pet: true  },
  toby:        { name: "Toby",             pet: true  },
  esperanza:   { name: "Esperanza",        pet: true  },
};
const KID_KEYS = Object.keys(KIDS);

const MAX_FAILS = 6;
const LOCK_MS = 10 * 60 * 1000;

const db = () => getStore({ name: "secret-santa", consistency: "strong" });
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const fail = (error, status = 400, extra = {}) => json({ error, ...extra }, status);

const secret = () => Netlify.env.get("ADMIN_CODE") || "";
const familyCode = () => Netlify.env.get("FAMILY_CODE") || "";
const hashPin = (pin, salt) => scryptSync(String(pin), salt, 32).toString("hex");
const tokenFor = (key, pinHash) =>
  createHmac("sha256", secret()).update(key + ":" + pinHash).digest("hex");
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

const getPerson = async (key) => (await db().get("person/" + key, { type: "json" })) || {};
const putPerson = (key, p) => db().setJSON("person/" + key, p);
const getAll = async () => {
  const list = await Promise.all(KEYS.map(getPerson));
  return Object.fromEntries(KEYS.map((k, i) => [k, list[i]]));
};

// Kids helpers
const getKid = async (key) => (await db().get("kid/" + key, { type: "json" })) || { wishes: [], wish: "" };
const putKid = (key, data) => db().setJSON("kid/" + key, data);
const getBought = async (key) => (await db().get("bought/" + key, { type: "json" })) || {};
const putBought = (key, data) => db().setJSON("bought/" + key, data);

function checkFamily(req) {
  const fc = familyCode();
  if (!fc) return true; // no family code set = open
  const h = req.headers.get("x-family") || "";
  return same(h, fc);
}

function cleanKidWishes(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const w of input.slice(0, 20)) {
    if (!w || typeof w !== "object") continue;
    const text = String(w.text || "").trim().slice(0, 200);
    if (!text) continue;
    out.push({ id: String(w.id || randomBytes(4).toString("hex")).slice(0, 20), text });
  }
  return out;
}

async function publicState(all, adminView = false) {
  all = all || (await getAll());
  const [draw, settings] = await Promise.all([
    db().get("draw", { type: "json" }),
    db().get("settings", { type: "json" }),
  ]);

  // Build kids public info
  const kidsData = await Promise.all(KID_KEYS.map(getKid));
  const kidsBought = adminView ? await Promise.all(KID_KEYS.map(getBought)) : null;

  const kids = KID_KEYS.map((k, i) => {
    const kd = kidsData[i];
    const entry = {
      key: k,
      name: KIDS[k].name,
      pet: !!KIDS[k].pet,
      count: (kd.wishes || []).length,
      hasWish: !!(kd.wish && kd.wish.trim()),
      hasAudio: !!(kd.audio && kd.audio.at),
    };
    if (adminView) {
      entry.wishes = kd.wishes || [];
      entry.bought = kidsBought[i] || {};
    }
    return entry;
  });

  return {
    people: KEYS.map((k) => ({
      key: k, name: PEOPLE[k], joined: !!all[k].pinHash, count: (all[k].wishes || []).length,
    })),
    kids,
    drawn: !!draw,
    settings: settings || {},
    _draw: draw,
  };
}
const strip = (s) => { const { _draw, ...rest } = s; return rest; };

function cleanWishes(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const w of input.slice(0, 40)) {
    if (!w || typeof w !== "object") continue;
    const text = String(w.text || "").trim().slice(0, 200);
    if (!text) continue;
    let link = String(w.link || "").trim().slice(0, 600);
    if (link && !/^https?:\/\//i.test(link)) link = "https://" + link;
    try { if (link) new URL(link); } catch { link = ""; }
    out.push({ id: String(w.id || randomBytes(4).toString("hex")).slice(0, 20), text, link });
  }
  return out;
}

// Couples never draw each other, in either direction.
const COUPLES = [
  ["gina", "chris"], ["amaya", "franco"], ["priscilla", "sebastian"],
  ["mariana", "pepe"], ["maite", "giovanni"], ["fabricio", "cristina"],
];
const PARTNER = {};
for (const [a, b] of COUPLES) { PARTNER[a] = b; PARTNER[b] = a; }

function drawPairs() {
  for (let attempt = 0; attempt < 5000; attempt++) {
    const order = [...KEYS];
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(0, i);
      [order[i], order[j]] = [order[j], order[i]];
    }
    const pairs = {};
    order.forEach((k, i) => { pairs[k] = order[(i + 1) % order.length]; });
    if (KEYS.every((k) => PARTNER[k] !== pairs[k])) return pairs;
  }
  throw new Error("draw failed");
}

async function login(body) {
  const key = body.name;
  const pin = String(body.pin || "");
  if (!PEOPLE[key]) return fail("bad_name");
  if (!/^\d{4}$/.test(pin)) return fail("pinfmt");
  const p = await getPerson(key);
  if (!p.pinHash) {
    if (!body.create) return fail("not_joined");
    p.salt = randomBytes(16).toString("hex");
    p.pinHash = hashPin(pin, p.salt);
    p.fails = 0;
    p.wishes = p.wishes || [];
    await putPerson(key, p);
    return json({ token: tokenFor(key, p.pinHash) });
  }
  if (p.lockedUntil && p.lockedUntil > Date.now()) {
    return fail("locked", 429, { minutes: Math.ceil((p.lockedUntil - Date.now()) / 60000) });
  }
  if (!same(hashPin(pin, p.salt), p.pinHash)) {
    p.fails = (p.fails || 0) + 1;
    if (p.fails >= MAX_FAILS) { p.fails = 0; p.lockedUntil = Date.now() + LOCK_MS; }
    await putPerson(key, p);
    return fail("bad_pin", 401);
  }
  if (p.fails || p.lockedUntil) { p.fails = 0; delete p.lockedUntil; await putPerson(key, p); }
  return json({ token: tokenFor(key, p.pinHash) });
}

async function authed(body) {
  const key = body.name;
  if (!PEOPLE[key] || !body.token) return null;
  const p = await getPerson(key);
  if (!p.pinHash || !same(body.token, tokenFor(key, p.pinHash))) return null;
  return p;
}

async function me(body, all) {
  all = all || (await getAll());
  const state = await publicState(all);
  const lists = Object.fromEntries(
    KEYS.map((k) => [k, { wishes: all[k].wishes || [], note: all[k].note || "" }]),
  );
  return json({
    ...strip(state),
    me: body.name,
    lists,
    recipient: state._draw ? state._draw.pairs[body.name] : null,
  });
}

async function admin(body) {
  if (!secret() || !same(body.code || "", secret())) return fail("bad_code", 401);

  if (body.op === "draw") {
    await db().setJSON("draw", { pairs: drawPairs(), at: new Date().toISOString() });
  } else if (body.op === "settings") {
    await db().setJSON("settings", {
      budget: String(body.budget || "").trim().slice(0, 40),
      date: String(body.date || "").trim().slice(0, 40),
    });
  } else if (body.op === "resetPin") {
    if (!PEOPLE[body.name]) return fail("bad_name");
    const p = await getPerson(body.name);
    delete p.pinHash; delete p.salt; delete p.lockedUntil; p.fails = 0;
    await putPerson(body.name, p);
  } else if (body.op === "clearKid") {
    if (!KIDS[body.kid]) return fail("bad_kid");
    await db().delete("kid/" + body.kid);
    await db().delete("audio/" + body.kid);
    await db().delete("bought/" + body.kid);
  } else if (body.op === "kidBought") {
    // Toggle/set a wish item as bought for a kid
    if (!KIDS[body.kid]) return fail("bad_kid");
    const boughtMap = await getBought(body.kid);
    if (body.bought) {
      boughtMap[body.id] = true;
    } else {
      delete boughtMap[body.id];
    }
    await putBought(body.kid, boughtMap);
  } else if (body.op !== "status") {
    return fail("bad_op");
  }

  const all = await getAll();
  return json(strip(await publicState(all, true))); // admin gets full kid data
}

export default async (req) => {
  if (!secret()) return fail("not_configured", 500);
  try {
    // GET returns public state (non-admin)
    if (req.method === "GET") return json(strip(await publicState()));
    if (req.method !== "POST") return fail("method", 405);

    let body;
    try { body = await req.json(); } catch { return fail("bad_json"); }
    if (!body || typeof body !== "object") return fail("bad_json");

    if (body.action === "login") return login(body);
    if (body.action === "admin") return admin(body);

    // Public state — family code gating is client-side only
    if (body.action === "state") {
      return json(strip(await publicState()));
    }

    // Kids actions (gated by family code via x-family header)
    if (body.action === "kid") {
      if (!KIDS[body.kid]) return fail("bad_kid");
      if (!checkFamily(req)) return fail("family", 401);
      const kd = await getKid(body.kid);
      return json({ wishes: kd.wishes || [], wish: kd.wish || "", audio: kd.audio || null });
    }

    if (body.action === "kidSave") {
      if (!KIDS[body.kid]) return fail("bad_kid");
      if (!checkFamily(req)) return fail("family", 401);
      const kd = await getKid(body.kid);
      kd.wishes = cleanKidWishes(body.wishes);
      kd.wish = String(body.wish || "").trim().slice(0, 1500);
      kd.updatedAt = new Date().toISOString();
      await putKid(body.kid, kd);
      return json({ wishes: kd.wishes, wish: kd.wish, audio: kd.audio || null });
    }

    if (body.action === "kidAudioDelete") {
      if (!KIDS[body.kid]) return fail("bad_kid");
      if (!checkFamily(req)) return fail("family", 401);
      const kd = await getKid(body.kid);
      delete kd.audio;
      await putKid(body.kid, kd);
      await db().delete("audio/" + body.kid).catch(() => {});
      return json({ wishes: kd.wishes || [], wish: kd.wish || "", audio: null });
    }

    // Adult authed actions
    const p = await authed(body);
    if (!p) return fail("auth", 401);
    if (body.action === "me") return me(body);
    if (body.action === "save") {
      p.wishes = cleanWishes(body.wishes);
      p.note = String(body.note || "").trim().slice(0, 400);
      p.updatedAt = new Date().toISOString();
      await putPerson(body.name, p);
      return me(body);
    }
    return fail("bad_action");
  } catch (e) {
    console.error(e);
    return fail("server", 500);
  }
};

export const config = { path: "/api" };
