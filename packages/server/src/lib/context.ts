import type { Context } from "hono";
import type { Principal } from "../auth/principal.js";

/** Hono environment: variables set by the request pipeline. */
export type AppEnv = {
  Variables: {
    principal: Principal;
    requestId: string;
    correlationId: string;
    idempotencyKey: string | null;
    dryRun: boolean;
    operationId: string;
    /**
     * Work to run once the request's transaction has committed and its admission slot is free, such as sending an
     * email; its response replaces the handler's. Set by `afterCommit`.
     */
    afterCommit: (() => Promise<Response>) | undefined;
  };
};

export type AppContext = Context<AppEnv>;
