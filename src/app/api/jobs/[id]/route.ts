import { NextRequest } from "next/server";
import { getUser, notFound, unauthorized } from "@/lib/auth";
import { jobs } from "@/lib/vault";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const job = jobs.get((await ctx.params).id);
  if (!job || job.userId !== user.id) return notFound();
  const { userId: _omit, ...rest } = job;
  void _omit;
  return Response.json(rest);
}
