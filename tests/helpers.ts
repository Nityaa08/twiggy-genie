import { randomUUID } from "node:crypto";
import { createUser, issueToken, type ProfileInput, type User } from "@/lib/auth";

export async function makeUser(profile: Partial<ProfileInput> = {}): Promise<User & { token: string }> {
  const u = await createUser(`t-${randomUUID()}@test.local`, "password123", {
    city: "Bengaluru",
    diet: "nonveg",
    allergens: [],
    budget: 500,
    ...profile,
  });
  const token = await issueToken(u.id);
  return { ...u, token };
}
