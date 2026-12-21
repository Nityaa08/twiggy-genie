import { cookies } from "next/headers";
import { SESSION_COOKIE, userFromToken } from "@/lib/auth";
import AuthScreen from "@/components/AuthScreen";
import Genie from "@/components/Genie";

export const dynamic = "force-dynamic";

export default async function Page() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const user = await userFromToken(token).catch(() => null);
  return user ? <Genie user={user} /> : <AuthScreen />;
}
