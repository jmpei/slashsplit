// OpenAPI 3.1 specification builder (#8): converts our zod request and response schemas via Zod 4's
// built-in z.toJSONSchema() so route validation and API documentation never drift.
import { z } from "zod";
import { draftEditsBody, expenseBody, MAX_CENTS } from "@/lib/schemas/expenses";
import { createHouseholdBody, joinHouseholdBody } from "@/lib/schemas/households";
import { recordSettlementBody } from "@/lib/schemas/settlements";
import { createTokenBody } from "@/lib/schemas/tokens";
import { scanReceiptJsonBody } from "@/lib/schemas/receipts";

function jsonSchema(schema: z.ZodType) {
  const json = z.toJSONSchema(schema);
  delete json.$schema;
  return json;
}

function jsonResponse(description: string, schema: z.ZodType) {
  return { description, content: { "application/json": { schema: jsonSchema(schema) } } };
}

const errorResponse = (description: string) => jsonResponse(description, z.object({ error: z.string() }));

const householdSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(["OWNER", "MEMBER"]),
});
const createdHouseholdSchema = householdSummarySchema.extend({
  inviteCode: z.string(),
});
const memberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  role: z.enum(["OWNER", "MEMBER"]),
  joinedAt: z.string(),
});
const shareSchema = z.object({
  userId: z.string(),
  amountCents: z.number().int().min(-MAX_CENTS).max(MAX_CENTS),
});
const expenseRecordSchema = expenseBody.extend({
  id: z.string(),
  householdId: z.string(),
  status: z.enum(["DRAFT", "CONFIRMED"]),
  scanError: z.string().nullable().describe("Why the receipt scan failed; set only on such drafts (#9)."),
  shares: z.array(shareSchema),
});
const householdVersionSchema = z.object({ version: z.number().int().nonnegative() });

const balanceSchema = z.object({
  userId: z.string(),
  netCents: z.number().int(),
});
const transferSchema = z.object({
  fromUserId: z.string(),
  toUserId: z.string(),
  amountCents: z.number().int(),
});
const settlementRecordSchema = recordSettlementBody.extend({
  id: z.string(),
  householdId: z.string(),
  paidAt: z.string(),
});

const tokenSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
});
const createdTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  token: z.string().describe("Plaintext token (ss_ + 48 hex). Shown only in this response."),
  createdAt: z.string(),
});

// Request example sent with a personal API token (#13), in Redoc's x-codeSamples shape.
function bearerCurl(method: string, path: string, body: unknown) {
  return [
    {
      lang: "Shell",
      label: "curl",
      source: [
        `curl -X ${method} https://slashsplit.vercel.app${path} \\`,
        `  -H "Authorization: Bearer ss_..." \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -d '${JSON.stringify(body)}'`,
      ].join("\n"),
    },
  ];
}

const idParam = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "Household id.",
};

const eidParam = {
  name: "eid",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "Expense id.",
};

// Token management (#13) takes the browser session only.
const sessionOnly = { security: [{ cookieAuth: [] }] };
const sessionUnauthorized = errorResponse(
  "No live session: not signed in, or the session was signed out, revoked or has expired.",
);
const bearerForbidden = errorResponse(
  "Sent with a Bearer token: API tokens cannot manage tokens.",
);

const authErrors = {
  "401": errorResponse("Not signed in."),
  "403": errorResponse("Caller is not a member of this household."),
};

export function buildOpenApiSpec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "SlashSplit API",
      version: "1.0.0",
      description:
        "Public REST API for SlashSplit households, itemized expenses, net balances, and settlements. Authenticate with a session cookie or a Bearer API token (#13).",
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Personal API token sent in the Authorization header.",
        },
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "better-auth.session_token",
          description:
            "Browser session cookie set by signing in (prefixed `__Secure-` over HTTPS). Token management accepts only this.",
        },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      "/api/v1/households": {
        get: {
          summary: "List the households the caller belongs to",
          responses: {
            "200": jsonResponse("Household list.", z.array(householdSummarySchema)),
            "401": authErrors["401"],
          },
        },
        post: {
          summary: "Create a household and become its owner",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: jsonSchema(createHouseholdBody),
                examples: { household: { summary: "A new household", value: { name: "Maple House" } } },
              },
            },
          },
          "x-codeSamples": bearerCurl("POST", "/api/v1/households", { name: "Maple House" }),
          responses: {
            "201": jsonResponse("Created household with its 8-character invite code.", createdHouseholdSchema),
            "400": errorResponse("Invalid household name."),
            "401": authErrors["401"],
          },
        },
      },
      "/api/v1/tokens": {
        get: {
          summary: "List the caller's personal API tokens (never the token itself)",
          ...sessionOnly,
          responses: {
            "200": jsonResponse("Tokens, newest first.", z.array(tokenSummarySchema)),
            "401": sessionUnauthorized,
            "403": bearerForbidden,
          },
        },
        post: {
          summary: "Create a personal API token; the plaintext is returned once",
          ...sessionOnly,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: jsonSchema(createTokenBody),
                examples: { script: { summary: "A token for a script", value: { name: "Laptop script" } } },
              },
            },
          },
          responses: {
            "201": jsonResponse("Created token, with its plaintext value shown only here.", createdTokenSchema),
            "400": errorResponse("Invalid token name."),
            "401": sessionUnauthorized,
            "403": bearerForbidden,
          },
        },
      },
      "/api/v1/tokens/{id}": {
        delete: {
          summary: "Revoke one of the caller's API tokens",
          ...sessionOnly,
          parameters: [{ ...idParam, description: "Token id." }],
          responses: {
            "204": { description: "Token revoked." },
            "401": sessionUnauthorized,
            "403": bearerForbidden,
            "404": errorResponse("The caller has no token with this id."),
          },
        },
      },
      "/api/v1/households/join": {
        post: {
          summary: "Join a household by invite code",
          requestBody: {
            required: true,
            content: { "application/json": { schema: jsonSchema(joinHouseholdBody) } },
          },
          responses: {
            "200": jsonResponse("Joined household.", householdSummarySchema),
            "401": authErrors["401"],
            "404": errorResponse("No household has that invite code."),
          },
        },
      },
      "/api/v1/households/{id}/members": {
        get: {
          summary: "List members of a household in join order",
          parameters: [idParam],
          responses: {
            "200": jsonResponse("Members in join order.", z.array(memberSchema)),
            ...authErrors,
          },
        },
      },
      "/api/v1/households/{id}/expenses": {
        get: {
          summary: "List confirmed expenses in a household, or its receipt drafts",
          parameters: [
            idParam,
            {
              name: "status",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["CONFIRMED", "DRAFT"], default: "CONFIRMED" },
              description: "CONFIRMED (default) lists expenses; DRAFT lists scanned receipts awaiting confirmation.",
            },
          ],
          responses: {
            "200": jsonResponse("Expenses with items, taxes and computed shares.", z.array(expenseRecordSchema)),
            "400": errorResponse("Unknown status value."),
            ...authErrors,
          },
        },
        post: {
          summary: "Record a new itemized, equal or ratio expense",
          parameters: [idParam],
          requestBody: {
            required: true,
            content: { "application/json": { schema: jsonSchema(expenseBody) } },
          },
          responses: {
            "201": jsonResponse("Created expense with computed member shares.", expenseRecordSchema),
            "400": errorResponse("Validation failed."),
            ...authErrors,
          },
        },
      },
      "/api/v1/households/{id}/expenses/{eid}": {
        get: {
          summary: "Get one expense in a household",
          parameters: [idParam, eidParam],
          responses: {
            "200": jsonResponse("Expense details.", expenseRecordSchema),
            "404": errorResponse("Expense not found."),
            ...authErrors,
          },
        },
        patch: {
          summary: "Update an expense and recompute member shares",
          description:
            "Confirmed expenses only. A DRAFT answers 409 and is left unchanged: send its edits with POST /api/v1/households/{id}/expenses/{eid}/confirm. Concurrent edits apply in turn; the last to commit wins. An expense deleted meanwhile answers 404.",
          parameters: [idParam, eidParam],
          requestBody: {
            required: true,
            content: { "application/json": { schema: jsonSchema(expenseBody) } },
          },
          responses: {
            "200": jsonResponse("Updated expense.", expenseRecordSchema),
            "400": errorResponse("Validation failed."),
            "409": errorResponse("The expense is a draft; edit it through its confirm request."),
            "404": errorResponse("Expense not found."),
            ...authErrors,
          },
        },
        delete: {
          summary: "Delete an expense",
          parameters: [idParam, eidParam],
          responses: {
            "204": { description: "Expense deleted." },
            "404": errorResponse("Expense not found."),
            ...authErrors,
          },
        },
      },
      "/api/v1/households/{id}/expenses/{eid}/confirm": {
        post: {
          summary: "Confirm a DRAFT expense and compute member shares",
          description:
            "Optionally send the reviewed receipt; it replaces the stored items and taxes. Items plus taxes must equal totalCents and there must be at least one item, otherwise the expense stays DRAFT.",
          parameters: [idParam, eidParam],
          requestBody: {
            required: false,
            content: { "application/json": { schema: jsonSchema(draftEditsBody) } },
          },
          responses: {
            "200": jsonResponse("Confirmed expense with its shares.", expenseRecordSchema),
            "400": errorResponse("No items, or items plus taxes do not equal the total; the expense stays DRAFT."),
            "404": errorResponse("Expense not found in this household."),
            "409": errorResponse("The expense is already confirmed."),
            ...authErrors,
          },
        },
      },
      "/api/v1/households/{id}/receipts/scan": {
        post: {
          summary: "Scan a receipt image into a DRAFT itemized expense (the image is not stored)",
          description:
            "Accepts a jpg, png, heic or webp image up to 10 MB; the type is read from the image bytes, not the declared MIME type. Gemini's reply becomes a DRAFT with every member ticked on every item; a reply that fails validation becomes an empty DRAFT with a generic `scanError`. Drafts do not affect balances.",
          parameters: [idParam],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  properties: { file: { type: "string", format: "binary" } },
                  required: ["file"],
                },
              },
              "application/json": { schema: jsonSchema(scanReceiptJsonBody) },
            },
          },
          responses: {
            "201": jsonResponse("Created DRAFT expense (empty with scanError if the scan could not be read).", expenseRecordSchema),
            "400": errorResponse("Missing file, bytes that are not a jpg/png/heic/webp image, or an image larger than 10 MB."),
            "413": errorResponse("Request body too large: refused before it is read (Content-Length) or as soon as it passes the limit."),
            "429": {
              ...errorResponse("The caller has used today's receipt scans (RECEIPT_SCAN_DAILY_LIMIT, default 20 per UTC day), or scanning is turned off (limit 0, no `Retry-After`). A rejected upload does not count."),
              headers: {
                "Retry-After": {
                  description: "Seconds until the next UTC day, when the caller's count starts again.",
                  schema: { type: "integer" },
                },
              },
            },
            ...authErrors,
          },
        },
      },
      "/api/v1/households/{id}/balances": {
        get: {
          summary: "Get net balances (in cents) for each household member",
          parameters: [idParam],
          responses: {
            "200": jsonResponse("Net balances in member join order.", z.array(balanceSchema)),
            ...authErrors,
          },
        },
      },
      "/api/v1/households/{id}/version": {
        get: {
          summary: "Get the household's change counter for real-time polling",
          description:
            "Increases with every expense create, edit, delete or confirm, every recorded settlement, and every new member. Clients without Pusher poll it every 2 seconds and refresh when it changes.",
          parameters: [idParam],
          responses: {
            "200": jsonResponse("Current change counter.", householdVersionSchema),
            "404": errorResponse("Household not found (deleted after the membership check)."),
            ...authErrors,
          },
        },
      },
      "/api/v1/households/{id}/settlement-plan": {
        get: {
          summary: "Get the greedy settlement plan (at most n-1 transfers)",
          parameters: [idParam],
          responses: {
            "200": jsonResponse("Recommended transfers to settle all balances.", z.array(transferSchema)),
            ...authErrors,
          },
        },
      },
      "/api/v1/households/{id}/settlements": {
        post: {
          summary: "Record a completed transfer between two members",
          parameters: [idParam],
          requestBody: {
            required: true,
            content: { "application/json": { schema: jsonSchema(recordSettlementBody) } },
          },
          responses: {
            "201": jsonResponse("Recorded settlement transfer.", settlementRecordSchema),
            "400": errorResponse("Invalid settlement transfer."),
            ...authErrors,
          },
        },
      },
    },
  };
}
