import { z } from "zod";
import type { ApiKeyFallbackService } from "../../api-key-fallback-service";

const reportSchema = z.discriminatedUnion("use", [
  z.object({ use: z.literal("api_key"), resetsAt: z.number().int().positive().nullable() }),
  z.object({ use: z.literal("subscription") }),
]);

export class ApiKeyFallbackHandler {
  constructor(private readonly service: ApiKeyFallbackService) {}

  async record(request: Request): Promise<Response> {
    const parsed = reportSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ error: "Invalid fallback report" }, { status: 400 });
    }
    this.service.record(parsed.data);
    return Response.json({ ok: true });
  }
}
