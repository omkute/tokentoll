import type { FastifyInstance } from "fastify";
import type { GatewayStore } from "../db/client.js";
import type { TelemetryPipeline } from "../observability/telemetry.js";
import { authenticateSession } from "./auth-helpers.js";

export function registerWsLogRoutes(
  app: FastifyInstance,
  store: GatewayStore,
  telemetry: TelemetryPipeline,
): void {
  app.get("/api/ws/logs", { websocket: true }, (socket, request) => {
    const user = authenticateSession(request, store);
    if (!user) {
      socket.close(4001, "Unauthorized");
      return;
    }

    const unsubscribe = telemetry.subscribe((log) => {
      if (!user.isAdmin && log.userId !== user.id) {
        return;
      }
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ type: "request_log", log }));
      }
    });

    socket.on("close", () => {
      unsubscribe();
    });
  });
}
