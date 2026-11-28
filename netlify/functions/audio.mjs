import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";

const db = () => getStore({ name: "secret-santa", consistency: "strong" });
const fail = (error, status = 400) =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const familyCode = () => Netlify.env.get("FAMILY_CODE") || "";
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
function checkFamily(req) {
  const fc = familyCode();
  if (!fc) return true;
  return same(req.headers.get("x-family") || "", fc);
}

export default async (req) => {
  try {
    if (!checkFamily(req)) return fail("family", 401);
    const url = new URL(req.url);
    const kid = url.searchParams.get("kid");
    if (!kid || !/^[a-z0-9_-]{1,30}$/.test(kid)) return fail("bad_kid");

    if (req.method === "GET") {
      const blob = await db().get("audio/" + kid, { type: "arrayBuffer" });
      if (!blob) return fail("not_found", 404);
      const meta = await db().get("kid/" + kid, { type: "json" });
      const type = meta?.audio?.type || "audio/webm";
      return new Response(blob, {
        status: 200,
        headers: { "content-type": type, "cache-control": "no-store" },
      });
    }

    if (req.method === "POST") {
      const MAX = 10 * 1024 * 1024; // 10 MB
      const type = req.headers.get("content-type") || "audio/webm";
      const buf = await req.arrayBuffer();
      if (buf.byteLength > MAX) return fail("too_large", 413);
      await db().set("audio/" + kid, buf, { metadata: { type } });
      // Update kid's audio metadata
      const kd = (await db().get("kid/" + kid, { type: "json" })) || { wishes: [], wish: "" };
      kd.audio = { at: new Date().toISOString(), type: type.split(";")[0] };
      await db().setJSON("kid/" + kid, kd);
      return new Response(JSON.stringify({ wishes: kd.wishes || [], wish: kd.wish || "", audio: kd.audio }), {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }

    return fail("method", 405);
  } catch (e) {
    console.error(e);
    return fail("server", 500);
  }
};

export const config = { path: "/api/audio" };
