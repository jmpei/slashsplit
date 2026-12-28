import { z } from "zod";

export const createHouseholdBody = z.object({
  name: z.string().trim().min(1, "Give the household a name.").max(60, "Keep the name under 60 characters."),
});

export const joinHouseholdBody = z.object({
  inviteCode: z.string().trim().min(1, "Enter an invite code."),
});
