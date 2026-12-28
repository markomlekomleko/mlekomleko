import { enforceRateLimit } from "../../../server/rate-limit";
import { recordAnalyticsEvent } from "../../../server/analytics";
import { jsonResponse, readJson, withRoute } from "../../../server/domain";

export function POST(request: Request) {
  return withRoute(async () => jsonResponse(await recordAnalyticsEvent(
    await readJson(request),
    // Generous for people sharing one address, but one client cannot fill the database.
    () => enforceRateLimit(request, "analytics-events", 600, 10 * 60),
  ), 202));
}
