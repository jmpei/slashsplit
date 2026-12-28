// GET, PATCH, DELETE: one expense inside a household (#6). Members only. PATCH refuses a DRAFT with
// 409: drafts are edited through their confirm request (#10).
import { expenseBody } from "@/lib/schemas/expenses";
import { authorizeMember, parseBody, serviceErrorResponse } from "@/server/api";
import { deleteExpense, getExpense, updateExpense } from "@/server/expenses";

type RouteParams = { params: Promise<{ id: string; eid: string }> };

export async function GET(request: Request, { params }: RouteParams) {
  const { id, eid } = await params;
  const caller = await authorizeMember(request, id);
  if (caller instanceof Response) return caller;
  try {
    return Response.json(await getExpense(id, eid));
  } catch (error) {
    return serviceErrorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: RouteParams) {
  const { id, eid } = await params;
  const caller = await authorizeMember(request, id);
  if (caller instanceof Response) return caller;
  const body = await parseBody(request, expenseBody);
  if (body instanceof Response) return body;
  try {
    return Response.json(await updateExpense(id, eid, body.data));
  } catch (error) {
    return serviceErrorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: RouteParams) {
  const { id, eid } = await params;
  const caller = await authorizeMember(request, id);
  if (caller instanceof Response) return caller;
  try {
    await deleteExpense(id, eid);
    return new Response(null, { status: 204 });
  } catch (error) {
    return serviceErrorResponse(error);
  }
}
