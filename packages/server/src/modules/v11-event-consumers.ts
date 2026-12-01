import { registerRoutes } from "../app.js";
import { eventConsumerRoutes } from "../routes/event-consumers.js";

/**
 * v0.11: event consumers. The Admin operations are always there; delivery runs in the `consumers` process role, and
 * only when an extension registered a consumer (consumers/delivery.ts).
 */
registerRoutes(eventConsumerRoutes);
