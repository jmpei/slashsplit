// POST: join a household with its invite code (#4). Joining twice keeps one membership.
import { joinHouseholdBody } from "@/lib/schemas/households";
import { currentUserId, parseBody, serviceErrorResponse, unauthorized } from "@/server/api";
import { joinHousehold } from "@/server/households";

export async function POST(request: Request) {
  const userId = await currentUserId(request);
  if (!userId) return unauthorized();
  const body = await parseBody(request, joinHouseholdBody);
  if (body instanceof Response) return body;
  try {
    return Response.json(await joinHousehold(userId, body.data.inviteCode));
  } catch (error) {
    return serviceErrorResponse(error);
  }
}
