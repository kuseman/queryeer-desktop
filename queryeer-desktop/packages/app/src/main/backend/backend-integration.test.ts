import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  BACKEND_PROTOCOL_VERSION,
  type QueryExecuteParams,
  type QueryCancelParams
} from "@queryeer/api/backend/index.js";
import { BackendGateway } from "./backend-gateway.js";
import { DevBackendTransport } from "./backend-transport-dev.js";

const INTEGRATION_STARTUP_TIMEOUT = 120_000;

let globalGateway: BackendGateway | null = null;

process.on("exit", () => {
  if (globalGateway) {
    try {
      globalGateway.stop();
    } catch {
      // ignore during exit
    }
  }
});

// Core has no engines since 0.28 (they are plugins), so this runs the backend with none: the handshake, health,
// runtime status, cancelling, and accepting a query for an engine it doesn't have. Queries on a real engine are tested
// in the plugins repository.
describe("Backend E2E Integration", () => {
  let gateway: BackendGateway;

  beforeAll(async () => {
    const devState = { dependenciesPrepared: false };
    gateway = new BackendGateway({
      mode: "dev-maven",
      create: (callbacks) => new DevBackendTransport(callbacks, devState)
    });
    globalGateway = gateway;
    await gateway.start();
  }, INTEGRATION_STARTUP_TIMEOUT);

  afterAll(async () => {
    if (gateway) {
      await gateway.stop();
      await new Promise((resolve) => setTimeout(resolve, 500));
      globalGateway = null;
    }
  });

  it("completes handshake and becomes healthy", async () => {
    const status = gateway.getStatus();

    if (status.state !== "healthy") {
      console.log("Backend logs:", status.backendLogs.slice(-10));
      console.log("Status:", JSON.stringify(status, null, 2));
    }

    expect(status.state).toBe("healthy");
    expect(status.serverName).toBe("queryeer-java-backend");
    expect(status.protocolVersion).toBe(BACKEND_PROTOCOL_VERSION);
  });

  it("responds to health.ping", async () => {
    const status = gateway.getStatus();
    expect(status.lastPingAt).toBeDefined();
  });

  it("reports runtime status", async () => {
    const status = gateway.getStatus();
    expect(status.runtimeStatus).toBeDefined();
    expect(status.runtimeStatus?.activatedPluginIds).toBeDefined();
  });

  it("cancels a never-started query", async () => {
    const cancelResult = await gateway.cancelQuery({
      queryExecutionId: "e2e-test-cancel-never-started",
    } satisfies QueryCancelParams);

    expect(cancelResult.accepted).toBe(true);
    expect(cancelResult.queryExecutionId).toBe("e2e-test-cancel-never-started");
  }, 10_000);

  it("accepts query but engine may not exist (backend validates)", async () => {
    const result = await gateway.executeQuery({
      queryExecutionId: "e2e-test-unknown-engine",
      engineId: "unknown-engine",
      fileId: "e2e-file-1",
      text: "SELECT 1"
    } satisfies QueryExecuteParams);
    expect(result.accepted).toBe(true);
  }, 10_000);
});
