import { issueToken, requireUser } from "@/lib/auth";
import { json, route } from "@/lib/http";

// Issues a fresh bearer token for the signed-in user, for MCP clients (Claude Desktop, Cursor, Inspector).
export const POST = route(async (req) => {
  const user = await requireUser(req);
  return json({ token: await issueToken(user.id) });
});
