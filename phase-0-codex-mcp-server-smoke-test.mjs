import { spawn } from "node:child_process";

const STARTUP_WAIT_MS = Number.parseInt(process.env.CODEX_MCP_SMOKE_STARTUP_WAIT_MS || "2500", 10);
const REPLY_TIMEOUT_MS = Number.parseInt(process.env.CODEX_MCP_SMOKE_REPLY_TIMEOUT_MS || "15000", 10);
const SHUTDOWN_TIMEOUT_MS = Number.parseInt(process.env.CODEX_MCP_SMOKE_SHUTDOWN_TIMEOUT_MS || "3000", 10);
const PROTOCOL_VERSION = process.env.CODEX_MCP_PROTOCOL_VERSION || "2024-11-05";
const SERVER_COMMAND = process.env.CODEX_MCP_SERVER_CMD || "codex";

function parseServerArgs() {
  if (process.env.CODEX_MCP_SERVER_ARGS_JSON) {
    const parsed = JSON.parse(process.env.CODEX_MCP_SERVER_ARGS_JSON);
    return Array.isArray(parsed) ? parsed : [String(parsed)];
  }

  if (process.env.CODEX_MCP_SERVER_ARGS) {
    return process.env.CODEX_MCP_SERVER_ARGS.split(/\s+/).filter(Boolean);
  }

  return ["mcp-server"];
}

const SERVER_ARGS = parseServerArgs();

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function buildJsonLine(message) {
  return `${JSON.stringify(message)}\n`;
}

class JsonlReader {
  constructor(stream) {
    this.buffer = Buffer.alloc(0);
    this.queue = [];
    this.waiters = [];
    this.closed = false;

    stream.on("data", chunk => this.onData(chunk));
    stream.on("close", () => this.onClose());
    stream.on("end", () => this.onClose());
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (true) {
      const newlineIndex = this.buffer.indexOf(0x0a);
      if (newlineIndex === -1) break;

      const payloadText = this.buffer.slice(0, newlineIndex).toString("utf8").trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);

      if (!payloadText) {
        continue;
      }

      let message;
      try {
        message = JSON.parse(payloadText);
      } catch (error) {
        this.fail(new Error(`Invalid JSON from MCP server: ${error.message}\n${payloadText}`));
        return;
      }

      this.push(message);
    }
  }

  onClose() {
    this.closed = true;
    this.flushWaiters(new Error("MCP stream closed before a reply was received"));
  }

  push(message) {
    if (this.waiters.length > 0) {
      for (let index = 0; index < this.waiters.length; index += 1) {
        const waiter = this.waiters[index];
        if (!waiter.predicate(message)) {
          continue;
        }

        this.waiters.splice(index, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
        return;
      }
    }

    this.queue.push(message);
  }

  fail(error) {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  flushWaiters(error) {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  next(timeoutMs, predicate = () => true) {
    const queuedIndex = this.queue.findIndex(predicate);
    if (queuedIndex !== -1) {
      const [message] = this.queue.splice(queuedIndex, 1);
      return Promise.resolve(message);
    }

    if (this.closed) {
      return Promise.reject(new Error("MCP stream already closed"));
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index !== -1) this.waiters.splice(index, 1);
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for MCP reply`));
        }, timeoutMs)
      };

      this.waiters.push(waiter);
    });
  }
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  child.kill();

  const exited = await Promise.race([
    new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal }))),
    sleep(SHUTDOWN_TIMEOUT_MS).then(() => null)
  ]);

  if (exited) {
    return;
  }

  try {
    child.kill("SIGKILL");
  } catch {
    // Ignore cleanup errors; the smoke test has already failed or is exiting.
  }

  await Promise.race([
    new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal }))),
    sleep(1000)
  ]);
}

function validateReply(message) {
  if (!message || typeof message !== "object") {
    throw new Error("MCP reply was not a JSON object");
  }

  if (message.error) {
    throw new Error(`MCP reply was an error: ${JSON.stringify(message.error)}`);
  }

  if (typeof message.id === "undefined") {
    throw new Error(`MCP reply did not include an id: ${JSON.stringify(message)}`);
  }

  if (typeof message.result === "undefined") {
    throw new Error(`MCP reply did not include a result: ${JSON.stringify(message)}`);
  }
}

async function main() {
  const child = spawn(SERVER_COMMAND, SERVER_ARGS, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    shell: process.platform === "win32"
  });

  const stderrChunks = [];
  const exitInfo = new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));

  child.stderr.on("data", chunk => {
    stderrChunks.push(chunk.toString("utf8"));
    if (stderrChunks.length > 20) stderrChunks.shift();
  });

  const childFailure = new Promise((_, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code !== 0) {
        reject(new Error(`codex mcp-server exited early with code=${code} signal=${signal || "null"}`));
      }
    });
  });

  const reader = new JsonlReader(child.stdout);

  try {
    await Promise.race([sleep(STARTUP_WAIT_MS), childFailure]);

    const request = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: {
          name: "outthread-phase-0-smoke-test",
          version: "1.0.0"
        }
      }
    };

    child.stdin.write(buildJsonLine(request));
    child.stdin.end();

    const reply = await reader.next(REPLY_TIMEOUT_MS, message => message && message.id === 1);
    validateReply(reply);

    process.stdout.write(`${JSON.stringify(reply, null, 2)}\n`);
    process.exitCode = 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    if (stderrChunks.length > 0) {
      process.stderr.write(`--- codex stderr ---\n${stderrChunks.join("")}\n`);
    }
    process.exitCode = 1;
  } finally {
    await stopChild(child);
    await exitInfo.catch(() => {});
  }
}

await main();
