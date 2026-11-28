import { NextRequest } from "next/server";
import { destroySession } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const res = Response.json({ ok: true });
  res.headers.append("Set-Cookie", await destroySession(req));
  return res;
}
